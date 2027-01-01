// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { emptySession } from "@/state/session";
import { snapshot } from "@/state/snapshot-fixture";
import { stubResizeObserver } from "@/test/resize-observer";
import type { FileDiff } from "@/types/diff";
import { DiffViewer, type DiffSource } from "./diff-viewer";
import { TooltipProvider } from "./ui/tooltip";

const actions = vi.hoisted(() => ({
  setView: vi.fn(), retryRevision: vi.fn(), selectChange: vi.fn(), closeFile: vi.fn(), applyLines: vi.fn(), toolbar: vi.fn(),
}));
function session() {
  return { ...emptySession("/sample"), ...actions, snapshot: snapshot(), prefs: { diffIgnoreWhitespace: false } };
}
let state: ReturnType<typeof session>;
vi.mock("@/state/git-context", () => ({
  useGitPick: (keys: (keyof typeof state)[]) => Object.fromEntries(keys.map(key => [key, state[key]])),
  useGitSelect: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("@/state/workspace-context", () => ({ useWorkspaceSelect: () => false }));
vi.mock("./diff-toolbar", () => ({ DiffToolbar: (props: unknown) => { actions.toolbar(props); return null; } }));
vi.mock("./conflict-editor", () => ({ ConflictEditor: ({ path }: { path: string }) => <div>Resolve {path}</div> }));
vi.mock("./image-diff", () => ({
  ImageDiff: ({ source }: { source: { kind: string } }) => <div>Image {source.kind}</div>,
  isImagePath: (path: string) => path.endsWith(".png"),
}));

let root: Root, host: HTMLDivElement;
const file = "sample.txt";
const comparison = { base: { rev: "base", label: "Base" }, head: { rev: "head", label: "Head" }, files: [], path: file };
const stash = { type: "stash" as const, id: "stash", index: 0, entryId: "entry" };
const diff: FileDiff = {
  path: file, binary: false, oldPath: null, truncated: false, fingerprint: "reviewed",
  lines: [
    { kind: "hunk", content: "@@ -0,0 +1 @@", oldLineno: null, newLineno: null },
    { kind: "add", content: "text", oldLineno: null, newLineno: 1 },
  ],
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  state = session();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = (source: DiffSource) =>
  act(async () => root.render(<TooltipProvider><DiffViewer source={source} /></TooltipProvider>));
const button = (label: string) => [...host.querySelectorAll("button")].find(node =>
  node.textContent?.trim() === label || node.getAttribute("aria-label") === label);
const click = (label: string) => act(async () => button(label)!.click());

it.each(["changes", "history", "compare", "stash"] as const)("offers retry for a blank %s failure", async mode => {
  const source = mode === "compare" ? "history" : mode;
  state.changeSelection = { type: "change", path: file, staged: true };
  state.stashSelection = stash;
  state.historySelection = { type: "commit", id: "revision" };
  if (mode === "compare") state.comparison = { ...comparison, files: null, path: null };
  state.changeDiffError = state.historyDiffError = state.stashDiffError = "";
  await render(source);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load the preview");
  await click("Retry");
  if (source === "changes") expect(actions.selectChange).toHaveBeenCalledExactlyOnceWith(file, true);
  else expect(actions.retryRevision).toHaveBeenCalledExactlyOnceWith(source);
});

it("offers history on a clean worktree and waits for a commit before suggesting a file", async () => {
  state.snapshot.repo.headId = "tip";
  await render("changes");
  expect(host.textContent).toContain("Working tree is clean");
  await click("View history");
  expect(actions.setView).toHaveBeenCalledWith("history");
  await render("history");
  expect(host.textContent).toBe("");
});

it("shows the current stash only after the matching details arrive", async () => {
  await render("stash");
  expect(host.textContent).toBe("");
  state.stashSelection = stash;
  state.stashDetails = { id: "previous", files: [], message: "" };
  await render("stash");
  expect(host.textContent).not.toContain("No changes in this stash");
  state.stashDetails = { id: stash.id, files: [], message: "" };
  await render("stash");
  expect(host.textContent).toContain("No changes in this stash");
  state.stashSelection = { ...stash, path: file };
  state.stashDiff = diff;
  await render("stash");
  expect(actions.toolbar).toHaveBeenLastCalledWith(expect.objectContaining({
    source: expect.objectContaining({ source: { kind: "stash", oid: stash.id, path: file } }),
  }));
  expect(button("Stage hunk")).toBeUndefined();
  await click("Close");
  expect(actions.closeFile).toHaveBeenCalledExactlyOnceWith("stash");
});

it("keeps both rename paths and revisions when switching from a commit to a comparison", async () => {
  const path = "new.png", oldPath = "old.png";
  state.historySelection = { type: "commit", id: "revision", path };
  state.historyDiff = { ...diff, lines: [], binary: true, path, oldPath };
  await render("history");
  expect(host.textContent).toContain("Image commit");
  expect(actions.toolbar.mock.lastCall![0].source.source).toEqual({ kind: "commit", oid: "revision", path, oldPath });
  state.comparison = { ...comparison, path };
  await render("history");
  expect(host.textContent).toContain("Image compare");
  expect(actions.toolbar.mock.lastCall![0].source.source).toEqual({ kind: "compare", base: "base", head: "head", path, oldPath });
  state.comparison = { ...comparison, path: null };
  await render("history");
  expect(host.textContent).toContain("No differences");
});

it("identifies a copy separately from a rename when comparing revisions", async () => {
  const oldPath = "original.txt";
  state.comparison = { ...comparison, files: [{ path: file, oldPath, kind: "copied", binary: false }] };
  state.historyDiff = { ...diff, oldPath };
  await render("history");
  expect(host.querySelector('[role="img"][aria-label="Copied"]')).not.toBeNull();
  expect(host.textContent).toContain("copied from original.txt");
});

it("binds hunk actions to the reviewed side and suppresses them for whitespace and conflict views", async () => {
  const changed = { staged: false, path: file, oldPath: null, kind: "modified" as const };
  state.changeSelection = { type: "change", path: file, staged: false };
  state.snapshot.status.unstaged = [changed];
  state.changeDiff = diff;
  actions.applyLines.mockResolvedValue(true);
  await render("changes");
  expect(host.querySelector('[role="img"][aria-label="Modified"]')).not.toBeNull();
  expect(button("Discard hunk")).toBeDefined();
  await click("Stage hunk");
  expect(actions.applyLines).toHaveBeenCalledWith(file, false, "stage", [{ old: null, new: 1 }], "reviewed");
  state.prefs.diffIgnoreWhitespace = true;
  await render("changes");
  expect(button("Stage hunk")).toBeUndefined();
  state.snapshot.status.unstaged = [{ ...changed, kind: "conflicted" }];
  state.changeDiffError = "Previous failure";
  await render("changes");
  expect(host.textContent).toContain("Resolve sample.txt");
  expect(host.querySelector('[role="img"][aria-label="Merge conflict"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
