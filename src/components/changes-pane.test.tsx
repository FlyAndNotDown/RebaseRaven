// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { snapshot } from "@/state/snapshot-fixture";
import { pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "./ui/tooltip";
import { ChangesPane } from "./changes-pane";

const edited = { path: "src/note.ts", oldPath: null, staged: false, kind: "modified" };
const added = { ...edited, path: "src/new.ts", kind: "untracked" };
const staged = { ...edited, path: "target", oldPath: "source", staged: true, kind: "renamed" };
const model = {
  activeTabId: "project", prefs: { changesTree: false }, snapshot: snapshot(),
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
