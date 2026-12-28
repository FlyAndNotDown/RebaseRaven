// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { gitApi } from "@/lib/git";
import { mountHook } from "@/test/mount-hook";
import type { GitMutation } from "./git-mutations";
import { RepositoryOperations } from "./repository-operations";
import { emptySession, type RepoSession } from "./session";
import { snapshot } from "./snapshot-fixture";
import { useGitRemotes } from "./use-git-remotes";

const tab = { id: "project", kind: "repo", path: "/project", vcs: "git" };
const markFetched = vi.fn();
vi.mock("./use-git-auto-fetch", () => ({ useGitAutoFetch: () => markFetched }));
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({
  activeTabIdRef: { current: tab.id }, tabsRef: { current: [tab] }, prefsRef: { current: { fetchPrune: true } },
}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const sessionsRef = { current: {} as Record<string, RepoSession> };
const ensureBranches = vi.fn(async () => {});
const invalidateHistory = vi.fn();
const refreshAfterReplay = vi.fn(async () => {});
const setPublishPrompt = vi.fn();
const runMutation = vi.fn<GitMutation>();
const freshSession = (): RepoSession => ({
  ...emptySession(tab.path), view: "history",
  snapshot: snapshot({ remotes: [{ name: "origin", url: "https://example.invalid/repo", pushUrl: null }] }),
});
let operations: RepositoryOperations;
let actions: ReturnType<typeof useGitRemotes>;
let unmount: () => Promise<void>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  sessionsRef.current[tab.id] = freshSession();
  operations = new RepositoryOperations();
  runMutation.mockImplementation(async (_label, action) => {
    await action(tab.path, "activity");
    return true;
  });
  vi.spyOn(gitApi, "fetchRemote").mockResolvedValue(snapshot());
  vi.spyOn(gitApi, "pullRemote").mockResolvedValue(snapshot());
  vi.spyOn(gitApi, "pushRemote").mockResolvedValue(snapshot());
  unmount = await mountHook(() => useGitRemotes({
    operations, sessionsRef, activeRepoPath: () => tab.path, patchSession: vi.fn(),
    ensureBranches, invalidateHistory, refreshAfterReplay, setPublishPrompt, runMutation,
  }), value => { actions = value; });
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reopen() {
  operations.close(tab.id);
  operations.owner(tab.id);
  sessionsRef.current[tab.id] = freshSession();
}

it.each(["fetch", "pull"])("skips follow-up reads when %s completes after a reopen", async kind => {
  if (kind === "pull") runMutation.mockResolvedValueOnce(false);
  const pending = kind === "fetch" ? actions.fetchAllRemotes() : actions.pullRemote();
  reopen();
  await pending;
  expect(ensureBranches).not.toHaveBeenCalled();
  expect(invalidateHistory).not.toHaveBeenCalled();
  expect(refreshAfterReplay).not.toHaveBeenCalled();
});

it.each([true, false])("checks session ownership again after loading branches (pull success %s)", async ok => {
  runMutation.mockResolvedValueOnce(ok);
  ensureBranches.mockImplementationOnce(async () => { reopen(); });
  await actions.pullRemote();
  expect(ensureBranches).toHaveBeenCalledExactlyOnceWith(true, tab.id);
  expect(invalidateHistory).not.toHaveBeenCalled();
  expect(refreshAfterReplay).not.toHaveBeenCalled();
});

it.each([false, true])("passes the pruning preference and refreshes visible history (all %s)", async all => {
  if (all) await actions.fetchAllRemotes();
  else await actions.fetchRemote(" fork ");
  expect(gitApi.fetchRemote).toHaveBeenCalledExactlyOnceWith(
    tab.path, "activity", all ? undefined : "fork", all, { prune: true },
  );
  expect(markFetched).toHaveBeenCalledExactlyOnceWith(tab.path);
  expect(ensureBranches).toHaveBeenCalledExactlyOnceWith(true, tab.id);
  expect(invalidateHistory).toHaveBeenCalledExactlyOnceWith(tab.id, true);
});

it("refreshes possible pull conflicts without recording a successful fetch", async () => {
  runMutation.mockResolvedValueOnce(false);
  await actions.pullRemote();
  expect(refreshAfterReplay).toHaveBeenCalledExactlyOnceWith(tab.id);
  expect(markFetched).not.toHaveBeenCalled();
  expect(invalidateHistory).not.toHaveBeenCalled();
});

it("avoids a repository read when pulling without a remote", async () => {
  sessionsRef.current[tab.id].snapshot!.remotes = [];
  await actions.pullRemote();
  expect(toast.error).toHaveBeenCalledOnce();
  expect(runMutation).not.toHaveBeenCalled();
  expect(ensureBranches).not.toHaveBeenCalled();
});

it("pulls with rebase and leaves hidden history to reload on demand", async () => {
  sessionsRef.current[tab.id].view = "changes";
  await actions.pullRemote(undefined, true);
  expect(gitApi.pullRemote).toHaveBeenCalledExactlyOnceWith(tab.path, "activity", "origin", true);
  expect(invalidateHistory).toHaveBeenCalledExactlyOnceWith(tab.id, false);
});

it.each(["detached", "changed", "no remote"])("blocks a push when the branch is %s", async state => {
  const current = sessionsRef.current[tab.id].snapshot!;
  if (state === "detached") current.repo.isDetached = true;
  if (state === "no remote") current.remotes = [];
  expect(await actions.pushRemote({ expectedBranch: state === "changed" ? "older" : "main" })).toBe(false);
  expect(toast.error).toHaveBeenCalledOnce();
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("never forces the initial publication of a branch", async () => {
  sessionsRef.current[tab.id].snapshot!.repo.upstream = null;
  expect(await actions.pushRemote({ force: true })).toBe(false);
  expect(setPublishPrompt).toHaveBeenCalledWith(expect.objectContaining({ tabId: tab.id, branch: "main" }));
  expect(await actions.pushRemote({ force: true, setUpstream: true })).toBe(true);
  expect(gitApi.pushRemote).toHaveBeenCalledExactlyOnceWith(tab.path, "activity", {
    remote: "origin", force: false, setUpstream: true, expectedBranch: "main",
  });
});

it("passes an explicit remote and expected branch when forcing a tracked push", async () => {
  expect(await actions.pushRemote({ remote: " fork ", force: true, expectedBranch: "main" })).toBe(true);
  expect(gitApi.pushRemote).toHaveBeenCalledExactlyOnceWith(tab.path, "activity", {
    remote: "fork", force: true, setUpstream: false, expectedBranch: "main",
  });
});
