// @vitest-environment jsdom
import { deferred } from "@/test/deferred";
import { mountHook } from "@/test/mount-hook";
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
let unmount: () => Promise<void>;
let actions: ReturnType<typeof useGitRevisionDetails>, session: ReturnType<typeof emptySession>;

function useActions() {
  return useGitRevisionDetails({
    activeRepoPath: () => session.path, operations: new RepositoryOperations(),
    sessionsRef: { current: { tab: session } }, patchSession: (_, patch) => Object.assign(session, patch),
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frame(0));
  session = emptySession("/repo");
  unmount = await mountHook(useActions, value => { actions = value; });
});

afterEach(async () => {
  await unmount();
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
  await vi.waitFor(() => expect(diff).toHaveBeenCalledWith("/repo", commit.id, "scene.txt", true, expect.any(AbortSignal)));
  await actions.selectCommitFile(commit.id, "cover.png");
  expect(diff.mock.calls[0][4].aborted).toBe(true);
  finish();
  await pending;
  expect(session.historyDiff).toEqual(emptyBinaryDiff("cover.png", "old.png"));
  expect(session.historySelection?.path).toBe("cover.png");
  expect(details).toHaveBeenCalledTimes(1);
  expect(diff).toHaveBeenCalledTimes(1);
  expect(activity.endActivity).toHaveBeenCalledTimes(2);
});

it("keeps the stash index and skips binary reads while a previous file is loading", async () => {
  const stash = { id: "s1", entryId: "entry-a", index: 3, message: "preview" };
  vi.spyOn(gitApi, "getStashDetails").mockResolvedValue({ ...stash, files });
  let finish!: () => void;
  const diff = vi.spyOn(gitApi, "getStashDiff").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ ...emptyBinaryDiff("scene.txt"), binary: false });
  }));
  const pending = actions.selectStash(stash);
  await vi.waitFor(() => expect(diff).toHaveBeenCalledWith("/repo", stash.id, "scene.txt", true, expect.any(AbortSignal)));
  await actions.selectStashFile(stash.entryId, "cover.png");
  expect(diff.mock.calls[0][4].aborted).toBe(true);
  finish();
  await pending;
  expect(session.stashDiff).toEqual(emptyBinaryDiff("cover.png", "old.png"));
  expect(session.stashSelection).toMatchObject({ id: stash.id, index: 3, path: "cover.png" });
  expect(diff).toHaveBeenCalledTimes(1);
  expect(activity.endActivity).toHaveBeenCalledTimes(1);
});

it("preserves the refreshed index when the stash file list finishes loading", async () => {
  const stash = { id: "s1", entryId: "entry-a", index: 0, message: "original" };
  const read = deferred<{ id: string; message: string; files: typeof files }>();
  vi.spyOn(gitApi, "getStashDetails").mockReturnValue(read.promise);
  const pending = actions.selectStash(stash);
  session.stashSelection = { ...session.stashSelection!, index: 2 };
  read.resolve({ ...stash, files: [files[1]] });
  await pending;
  expect(session.stashSelection).toMatchObject({ entryId: "entry-a", index: 2, path: "cover.png" });
});

it("selects two entries for one commit independently and ignores file clicks from the old one", async () => {
  const original = { id: "s1", entryId: "entry-a", index: 2, message: "original" };
  const copy = { ...original, entryId: "entry-b", index: 0, message: "copy" };
  vi.spyOn(gitApi, "getStashDetails").mockResolvedValue({ ...original, files: [files[1], files[0]] });
  const diff = vi.spyOn(gitApi, "getStashDiff");
  await actions.selectStash(original);
  await actions.selectStash(copy);
  await actions.selectStashFile(original.entryId, "scene.txt");
  expect(session.stashSelection).toMatchObject({ entryId: "entry-b", index: 0, path: "cover.png" });
  expect(diff).not.toHaveBeenCalled();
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
  expect(diff.mock.calls[0][4].aborted).toBe(true);
  finish();
  await pending;
  expect(session.comparison?.head.rev).toBe("head");
  expect(session.historyDiff).toBe(comparison);
});

it("retries commit metadata and then only the failed diff without stealing the current view", async () => {
  const details = vi.spyOn(gitApi, "getCommitDetails").mockRejectedValueOnce(new Error("List failed"))
    .mockResolvedValue({ commit, message: "", files });
  const diff = vi.spyOn(gitApi, "getCommitDiff").mockRejectedValueOnce(new Error("Diff failed"))
    .mockResolvedValue({ ...emptyBinaryDiff("scene.txt"), binary: false });
  await actions.selectCommit(commit.id);
  expect(session.historyDiffError).toBe("List failed");
  await actions.retryRevision("history");
  expect(session.historyDiffError).toBe("Diff failed");
  expect(session.commitDetails?.files).toBe(files);
  session.view = "changes";
  await actions.retryRevision("history");
  expect(session.view).toBe("changes");
  expect(session.historyDiffError).toBeNull();
  expect(session.historyDiff?.path).toBe("scene.txt");
  expect(details).toHaveBeenCalledTimes(2);
  expect(diff).toHaveBeenCalledTimes(2);
});

it("retains both comparison endpoints when reads fail and retries the selected path", async () => {
  const list = vi.spyOn(gitApi, "compareRevisions").mockRejectedValueOnce(new Error("List failed")).mockResolvedValue(files);
  const diff = vi.spyOn(gitApi, "compareFileDiff").mockRejectedValueOnce(new Error("Diff failed"))
    .mockResolvedValue({ ...emptyBinaryDiff("scene.txt"), binary: false });
  await actions.loadComparison({ rev: "base", label: "base" }, { rev: "head", label: "head" });
  expect(session.historyDiffError).toBe("List failed");
  await actions.retryRevision("history");
  expect(session.historyDiffError).toBe("Diff failed");
  await actions.retryRevision("history");
  expect(list).toHaveBeenCalledTimes(2);
  expect(diff).toHaveBeenLastCalledWith("/repo", "base", "head", "scene.txt", true, null, expect.any(AbortSignal));
  expect(session.historyDiffError).toBeNull();
});

it("passes both paths of a renamed text file to the comparison", async () => {
  const rename = { path: "after.txt", oldPath: "before.txt", binary: false, kind: "renamed" };
  vi.spyOn(gitApi, "compareRevisions").mockResolvedValue([rename]);
  const preview = { ...emptyBinaryDiff(rename.path, rename.oldPath), binary: false };
  const diff = vi.spyOn(gitApi, "compareFileDiff").mockResolvedValue(preview);
  await actions.loadComparison({ rev: "base", label: "base" }, { rev: "head", label: "head" });
  expect(diff).toHaveBeenCalledExactlyOnceWith("/repo", "base", "head", rename.path, true, rename.oldPath, expect.any(AbortSignal));
  expect(session.historyDiff).toEqual(preview);
});

it("retains the stash after a failed diff and retries only the selected file", async () => {
  const stash = { id: "s1", entryId: "entry-a", index: 1, message: "preview" };
  const list = vi.spyOn(gitApi, "getStashDetails").mockResolvedValue({ ...stash, files });
  vi.spyOn(gitApi, "getStashDiff").mockRejectedValueOnce(new Error("Diff failed"))
    .mockResolvedValue({ ...emptyBinaryDiff("scene.txt"), binary: false });
  await actions.selectStash(stash);
  expect(session.stashDiffError).toBe("Diff failed");
  await actions.retryRevision("stash");
  expect(list).toHaveBeenCalledOnce();
  expect(session.stashDiffError).toBeNull();
  expect(session.stashDiff?.path).toBe("scene.txt");
});
