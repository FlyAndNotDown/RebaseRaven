// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { click, dialog } from "@/test/dialog";
import { deferred } from "@/test/deferred";
import { fillText } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "./ui/tooltip";
import { StashFiles } from "./stash-files";
import { StashComposer, StashPane } from "./stash-pane";

const original = { index: 1, id: "shared", entryId: "first", message: "Original" };
const copy = { ...original, entryId: "second", message: "Copy", index: 0 };
const model = {
  activeTabId: "project", stashSave: vi.fn(),
  stashes: [copy, original], stashSelection: original,
  stashDetails: { id: original.id, message: "Commit message", files: [] },
  selectStash: vi.fn(), stashApply: vi.fn(), stashPop: vi.fn(), stashDrop: vi.fn(),
};
vi.mock("@/state/git-context", () => ({ useGitPick: () => model }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  vi.clearAllMocks();
  model.stashes = [copy, original];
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
  await act(async () => root.render(<TooltipProvider><StashPane /><StashFiles /></TooltipProvider>));
}

it("saves one stash at a time and keeps a newer draft or a rejected message", async () => {
  const pending = deferred<boolean>();
  model.stashSave.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => root.render(<StashComposer />));
  const draft = host.querySelector("textarea")!;
  const submit = () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await fillText(draft, "  in progress  ");
  await act(async () => { submit(); submit(); });
  expect(model.stashSave).toHaveBeenCalledExactlyOnceWith("in progress", true);
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  await fillText(draft, "new draft");
  await act(async () => pending.resolve(true));
  expect(draft.value).toBe("new draft");
  await act(async () => host.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  await act(async () => { submit(); });
  expect(model.stashSave).toHaveBeenLastCalledWith("new draft", false);
  expect(draft.value).toBe("new draft");
  await act(async () => { submit(); });
  expect(draft.value).toBe("");
});
function row(message: string) {
  return [...host.querySelectorAll("button")].find(item => item.textContent.startsWith(message))!;
}
async function action(message: string, label: string) {
  await act(async () => {
    row(message).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
  });
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)!;
  await act(async () => item.click());
}

it("sends the selected list entry to apply, pop and drop even when the commit is shared", async () => {
  await render();
  await act(async () => row("Original").click());
  expect(model.selectStash).toHaveBeenCalledExactlyOnceWith(original);
  await action("Copy", "Apply");
  await action("Copy", "Pop");
  expect(model.stashApply).toHaveBeenCalledExactlyOnceWith(copy.entryId);
  expect(model.stashPop).toHaveBeenCalledExactlyOnceWith(copy.entryId);
  await action("Original", "Drop");
  expect(dialog().textContent).toContain("stash@{1}");
  await click("Drop");
  expect(model.stashDrop).toHaveBeenCalledExactlyOnceWith(original.entryId);
});

it("uses the selected entry's message and target in the file header", async () => {
  await render();
  const header = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  expect(header("Apply").parentElement?.textContent).toContain("Original");
  await act(async () => header("Apply").click());
  await act(async () => header("Pop").click());
  expect(model.stashApply).toHaveBeenCalledExactlyOnceWith(original.entryId);
  expect(model.stashPop).toHaveBeenCalledExactlyOnceWith(original.entryId);
});

it.each(["removed", "moved"])("withdraws drop confirmation when the listed entry is %s", async state => {
  await render();
  await action("Original", "Drop");
  expect(dialog().textContent).toContain("stash@{1}");
  model.stashes = state === "removed" ? [copy] : [{ ...original, index: 0 }];
  await render();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(model.stashDrop).not.toHaveBeenCalled();
});
