// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyBinaryDiff, gitApi } from "@/lib/git";
import { RepositoryOperations } from "./repository-operations";
import { emptySession } from "./session";
import { useGitRevisionDetails } from "./use-git-revision-details";

const activity = { beginActivity: vi.fn(() => "read"), patchActivity: vi.fn(), endActivity: vi.fn() };
vi.mock("./activity-context", () => ({ useActivityActions: () => activity }));
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({
  activeTabIdRef: { current: "tab" }, tabsRef: { current: [{id:"tab",kind:"repo",vcs:"git",path:"/repo"}] }, prefsRef: { current: { diffIgnoreWhitespace: true } },
}) }));

const commit = { id: "a1", shortId: "a1", summary: "", body: "", authorName: "", authorEmail: "",
  timestamp: 0, parents: [], refs: [], onCurrentBranch: true, onTrackingBranch: false };
const files = [
  { path: "scene.txt", oldPath: null, binary: false, kind: "modified" },
  { path: "cover.png", oldPath: "old.png", binary: true, kind: "renamed" },
];
let root: Root, actions: ReturnType<typeof useGitRevisionDetails>, session: ReturnType<typeof emptySession>;

function Probe() {
  const value = useGitRevisionDetails({
    activeRepoPath: () => session.path, operations: new RepositoryOperations(),
    sessionsRef: { current: { tab: session } }, patchSession: (_, patch) => Object.assign(session, patch),
  });
  useLayoutEffect(() => { actions = value; });
  return null;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frame(0));
  session = emptySession("/repo");
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reuses the commit file list and ignores an older text diff after a binary selection", async () => {
  const details = vi.spyOn(gitApi, "getCommitDetails").mockResolvedValue({ commit, message: "", files });
  let finish!: () => void;
  const diff = vi.spyOn(gitApi, "getCommitDiff").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ ...emptyBinaryDiff("scene.txt"), binary: false });
  }));
  const pending = actions.selectCommit(commit.id);
  await vi.waitFor(() => expect(diff).toHaveBeenCalledWith("/repo", commit.id, "scene.txt", true));
  await actions.selectCommitFile(commit.id, "cover.png");
  finish();
  await pending;
  expect(session.historyDiff).toEqual(emptyBinaryDiff("cover.png", "old.png"));
  expect(session.historySelection?.path).toBe("cover.png");
  expect(details).toHaveBeenCalledTimes(1);
  expect(diff).toHaveBeenCalledTimes(1);
  expect(activity.endActivity).toHaveBeenCalledTimes(2);
});

it("keeps the stash index and skips binary reads while a previous file is loading", async () => {
  const stash = { id: "s1", index: 3, message: "preview" };
  vi.spyOn(gitApi, "getStashDetails").mockResolvedValue({ ...stash, files });
  let finish!: () => void;
  const diff = vi.spyOn(gitApi, "getStashDiff").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ ...emptyBinaryDiff("scene.txt"), binary: false });
  }));
  const pending = actions.selectStash(stash);
  await vi.waitFor(() => expect(diff).toHaveBeenCalledWith("/repo", stash.id, "scene.txt", true));
  await actions.selectStashFile(stash.id, "cover.png");
  finish();
  await pending;
  expect(session.stashDiff).toEqual(emptyBinaryDiff("cover.png", "old.png"));
  expect(session.stashSelection).toMatchObject({ id: stash.id, index: 3, path: "cover.png" });
  expect(diff).toHaveBeenCalledTimes(1);
  expect(activity.endActivity).toHaveBeenCalledTimes(1);
});

it("rejects a late commit diff after comparing two branches at the same path", async () => {
  vi.spyOn(gitApi, "getCommitDetails").mockResolvedValue({ commit, message: "", files });
  let finish!: () => void;
  const diff = vi.spyOn(gitApi, "getCommitDiff").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ ...emptyBinaryDiff("scene.txt"), binary: false });
  }));
  vi.spyOn(gitApi, "compareRevisions").mockResolvedValue(files);
  const comparison = { ...emptyBinaryDiff("scene.txt"), binary: false, truncated: true };
  vi.spyOn(gitApi, "compareFileDiff").mockResolvedValue(comparison);
  const pending = actions.selectCommit(commit.id);
  await vi.waitFor(() => expect(diff).toHaveBeenCalledOnce());
  await actions.loadComparison({ rev: "base", label: "base" }, { rev: "head", label: "head" });
  finish();
  await pending;
  expect(session.comparison?.head.rev).toBe("head");
  expect(session.historyDiff).toBe(comparison);
});
