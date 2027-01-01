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
  for (const target of [control("Unstaged"), control("src"), control("Stage all"), control("Stage")]) {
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

it("uses contiguous paths for duplicate names across unstaged and staged lists", async () => {
  model.snapshot.status.staged.push({ ...edited, path: "docs/note.ts", staged: true });
  await render();
  expect(control("src/note.ts").textContent).toBe("src/note.ts");
  expect(control("docs/note.ts").textContent).toBe("docs/note.ts");
});

it("shows the staged scope and lists the affected paths before a discard", async () => {
  model.snapshot.status.staged.push({ ...edited, staged: true });
  await render();
  expect(host.textContent).toContain("3 changed files · 1 partially staged");
  expect(control("Commit 2 files").type).toBe("submit");
  await act(async () => control("Expand commit message").click());
  expect(control("Collapse commit message").getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  await act(async () => control("Discard all").click());
  expect([...dialog().querySelectorAll("bdi")].map(path => path.textContent)).toEqual(["src/note.ts", "src/new.ts"]);
  expect(dialog().textContent).not.toMatch(/Includes staged changes|Delete untracked file/);
  expect(model.discard).not.toHaveBeenCalled();
});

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
  expect(model.stashSave).toHaveBeenCalledExactlyOnceWith("Save", true, {
    branch: "main", headId: "a1", files: [{ unstaged: added, staged: null }],
  });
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

it.each(["tab", "repository", "branch", "tip", "removed", "staged", "kind", "rename"])(
  "withdraws a discard when the reviewed %s changes",
  async change => {
    await render();
    await act(async () => control("Discard all").click());
    expect(dialog().textContent).toContain("2 files");
    const next = structuredClone(model.snapshot);
    switch (change) {
      case "tab": model.activeTabId = "other"; break;
      case "repository": next.repo.path = "another"; break;
      case "branch": next.repo.currentBranch = "other"; break;
      case "tip": next.repo.headId = "new"; break;
      case "removed": next.status.unstaged.pop(); break;
      case "staged": next.status.staged.push({ ...edited, staged: true }); break;
      case "kind": next.status.unstaged[1].kind = "modified"; break;
      case "rename": next.status.unstaged[0].oldPath = "old"; break;
    }
    model.snapshot = next;
    await render();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(model.discard).not.toHaveBeenCalled();
  },
);

it("keeps unaffected files selected across refresh and ignores new files during discard", async () => {
  await render();
  expect(await pressKey(list(), "Delete")).toBe(true);
  expect(dialog().textContent).toContain("note.ts");
  model.snapshot = structuredClone(model.snapshot);
  model.snapshot.status.unstaged.unshift({ ...edited, path: "later" });
  model.snapshot.status.staged.push({ ...added, staged: true });
  await render();
  await click("Discard");
  expect(model.discard).toHaveBeenCalledExactlyOnceWith({
    branch: "main", headId: "a1", files: [{ unstaged: edited, staged: null }],
  });
});

it("keeps a stash draft across equivalent refreshes and closes it if a selected file is staged", async () => {
  await render();
  await fileAction("Stash changes…");
  await fillText(dialog().querySelector("input")!, "Draft");
  model.snapshot = structuredClone(model.snapshot);
  await render();
  expect(dialog().querySelector("input")!.value).toBe("Draft");
  model.snapshot = structuredClone(model.snapshot);
  model.snapshot.status.staged.push({ ...added, staged: true });
  await render();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(model.stashSave).not.toHaveBeenCalled();
});
