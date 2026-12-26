// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { snapshot } from "@/state/snapshot-fixture";
import { deferred } from "@/test/deferred";
import { click, dialog } from "@/test/dialog";
import { fillText, pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "./ui/tooltip";
import { ChangesPane } from "./changes-pane";

const edited = { path: "src/note.ts", oldPath: null, staged: false, kind: "modified" };
const added = { ...edited, path: "src/new.ts", kind: "untracked" };
const staged = { ...edited, path: "target", oldPath: "source", staged: true, kind: "renamed" };
const model = {
  activeTabId: "project", prefs: { changesTree: false }, snapshot: snapshot(),
  commitDraft: { text: "Ready", nonce: 1 },
  changeSelection: { path: edited.path, staged: false },
  stage: vi.fn(), unstage: vi.fn(), discard: vi.fn(), selectChange: vi.fn(),
  commit: vi.fn(), commitAndPush: vi.fn(), operationContinue: vi.fn(), stashSave: vi.fn(),
};
vi.mock("@/state/git-context", () => ({ useGitPick: () => model }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  vi.clearAllMocks();
  model.activeTabId = "project";
  model.prefs = { changesTree: false };
  model.snapshot = snapshot({ status: { staged: [staged], unstaged: [edited, added] } });
  model.changeSelection = { path: edited.path, staged: false };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<TooltipProvider><ChangesPane /></TooltipProvider>));
  const viewport = host.querySelector('[data-slot="scroll-area-viewport"]')!;
  Object.defineProperty(viewport, "clientHeight", { value: 400, configurable: true });
}

function control(name: string) {
  const item = [...host.querySelectorAll("button")].find(button =>
    button.textContent.includes(name) || button.getAttribute("aria-label") === name);
  if (!item) throw new Error(`Missing control: ${name}`);
  return item;
}

const list = () => host.querySelector('[role="listbox"]')!;

it("leaves section, folder and action button key presses to the focused control", async () => {
  model.prefs.changesTree = true;
  await render();
  for (const target of [control("Changes"), control("src"), control("Stage all"), control("Stage")]) {
    expect(await pressKey(target, "Enter")).toBe(false);
    expect(await pressKey(target, " ")).toBe(false);
    expect(await pressKey(target, "Delete")).toBe(false);
  }
  expect(model.stage).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("stages from the list or a file row only after composition ends", async () => {
  await render();
  expect(await pressKey(list(), "Enter", { isComposing: true })).toBe(false);
  expect(await pressKey(control("note.ts"), " ", { keyCode: 229 })).toBe(false);
  expect(model.stage).not.toHaveBeenCalled();
  expect(await pressKey(control("note.ts"), "Enter")).toBe(true);
  expect(model.stage).toHaveBeenCalledExactlyOnceWith([edited.path]);
  expect(await pressKey(list(), " ")).toBe(true);
  expect(model.stage).toHaveBeenCalledTimes(2);
});

it("uses only the visible section for ranges and unstages both ends of a rename", async () => {
  await render();
  await pressKey(list(), "ArrowDown", { shiftKey: true });
  expect(model.selectChange).toHaveBeenLastCalledWith(added.path, false);
  await pressKey(list(), "Enter");
  expect(model.stage).toHaveBeenCalledExactlyOnceWith([edited.path, added.path]);
  model.changeSelection = { path: staged.path, staged: true };
  await render();
  await pressKey(list(), "Enter");
  expect(model.unstage).toHaveBeenCalledExactlyOnceWith([staged.path, staged.oldPath]);
});

function submitTwice(container: Element) {
  const form = container.querySelector("form")!;
  return act(async () => {
    for (let i = 0; i < 2; i++) form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it.each(["commit", "operationContinue"] as const)("serializes %s even before disabled controls render", async action => {
  const pending = deferred<boolean>();
  model[action].mockReturnValueOnce(pending.promise);
  if (action === "operationContinue") {
    model.snapshot.repo.operation = { kind: "merge", message: "Merge", headName: null, onto: null, step: null, total: null };
  }
  await render();
  await submitTwice(host);
  expect(model[action]).toHaveBeenCalledTimes(1);
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(true);
  await act(async () => pending.resolve(false));
  expect(submit.disabled).toBe(false);
  await act(async () => submit.click());
  expect(model[action]).toHaveBeenCalledTimes(2);
});

async function fileAction(action: string, file = "new.ts") {
  await act(async () => {
    control(file).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
  });
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === action);
  if (!item) throw new Error(`Missing menu action: ${action}`);
  await act(async () => item.click());
}

it("only submits the selected files once and allows a failed stash to be retried", async () => {
  const pending = deferred<boolean>();
  model.stashSave.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(true);
  await render();
  await fileAction("Stash changes…");
  await fillText(dialog().querySelector("input")!, "  Save  ");
  await submitTwice(dialog());
  expect(model.stashSave).toHaveBeenCalledExactlyOnceWith("Save", true, [added.path]);
  await act(async () => pending.resolve(false));
  expect(dialog().querySelector("input")!.value).toBe("  Save  ");
  await click("Stash");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("keeps a reopened stash draft when the previous request succeeds", async () => {
  const pending = deferred<boolean>();
  model.stashSave.mockReturnValueOnce(pending.promise);
  await render();
  await fileAction("Stash changes…");
  await click("Stash");
  await click("Cancel");
  await fileAction("Stash changes…", "note.ts");
  await fillText(dialog().querySelector("input")!, "Another file");
  await act(async () => pending.resolve(true));
  expect(dialog().querySelector("input")!.value).toBe("Another file");
  expect(dialog().querySelector("h2")?.textContent).toBe("Stash 1 file");
});
