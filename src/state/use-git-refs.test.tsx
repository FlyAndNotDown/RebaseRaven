// @vitest-environment jsdom
import { mountHook } from "@/test/mount-hook";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import type { BranchList } from "@/types/git";
import type { GitMutation } from "./git-mutations";
import { RepositoryOperations } from "./repository-operations";
import { emptySession, type RepoSession } from "./session";
import { snapshot } from "./snapshot-fixture";
import { useGitHistory } from "./use-git-history";
import { useGitRefs } from "./use-git-refs";

const tab = { id: "tab", kind: "repo", vcs: "git", path: "/project" };
const saveHistory = vi.fn();
const loadComparison = vi.fn(async () => {});
const runMutation = vi.fn<GitMutation>();
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({
  activeTabIdRef: { current: tab.id }, tabsRef: { current: [tab] }, saveHistory,
}) }));
vi.mock("./activity-context", () => ({ useActivityActions: () => ({
  runActivity: (_label: string, _detail: string, run: (id: string) => Promise<unknown>) => run("activity"),
}) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const branches: BranchList = {
  current: "main", isDetached: false, remoteLoaded: true,
  local: [{ name: "topic", fullRef: "refs/heads/topic", isHead: false, isRemote: false, upstream: null }],
  remote: [{ name: "origin/main", fullRef: "refs/remotes/origin/main", isHead: false, isRemote: true, upstream: null }],
  tags: [{ name: "v1" }],
};
const sessionForTab = (): RepoSession => ({
  ...emptySession(tab.path, ["topic", "origin/main", "v1"], ["remote:origin", "remote:origin/team", "remote:fork"]),
  snapshot: snapshot({ branches }), view: "history", commitsLoaded: true,
});
let unmount: () => Promise<void>;
let operations: RepositoryOperations, actions: ReturnType<typeof useGitRefs>;
const sessionsRef = { current: { tab: sessionForTab() } };
const patchSession = vi.fn((_id: string, patch: Partial<RepoSession>) => {
  sessionsRef.current.tab = { ...sessionsRef.current.tab, ...patch };
});

function useActions() {
  const access = { sessionsRef, operations, patchSession };
  const history = useGitHistory(access);
  return useGitRefs({ ...access, history, runMutation, loadComparison });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  sessionsRef.current.tab = sessionForTab();
  operations = new RepositoryOperations();
  vi.mocked(invoke).mockResolvedValue(snapshot({ branches }));
  runMutation.mockImplementation(async (_label, action) => {
    const ownsSession = operations.owner(tab.id);
    const result = await action(tab.path, "activity");
    if (ownsSession() && "branches" in result) patchSession(tab.id, { snapshot: result });
    return true;
  });
  vi.spyOn(gitApi, "getCommits").mockResolvedValue([]);
  vi.spyOn(gitApi, "getBranches").mockResolvedValue(branches);
  unmount = await mountHook(useActions, value => { actions = value; });
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const changes = {
  addRemote: () => actions.addRemote("backup", "https://git.example.invalid/project.git"),
  create: () => actions.createBranch("new", true),
  rename: () => actions.renameBranch("topic", "renamed"),
  upstream: () => actions.setBranchUpstream("topic", "origin/main"),
  tag: () => actions.deleteTag("v1"),
  renameRemote: () => actions.renameRemote("origin", "upstream"),
  deleteRemote: () => actions.deleteRemote("origin"),
};

it.each(Object.entries(changes))("discards %s follow-up work after a close and reopen", async (_, change) => {
  const pending = change();
  operations.close(tab.id);
  operations.owner(tab.id);
  sessionsRef.current.tab = sessionForTab();
  await pending;
  expect(patchSession).not.toHaveBeenCalled();
  expect(saveHistory).not.toHaveBeenCalled();
  expect(gitApi.getCommits).not.toHaveBeenCalled();
  expect(gitApi.getBranches).not.toHaveBeenCalled();
});

it("renames a remote in the comparison, filters and expanded folders with one history read", async () => {
  const base = { rev: "refs/remotes/origin/main", label: "origin/main" };
  const head = { rev: "refs/heads/topic", label: "topic" };
  const session = sessionsRef.current.tab;
  session.comparison = { base, head, files: [], path: null };
  const renamed = { ...branches.remote[0], name: "upstream/main", fullRef: "refs/remotes/upstream/main" };
  vi.spyOn(gitApi, "renameRemote").mockResolvedValue(snapshot({ branches: { ...branches, remote: [renamed] } }));
  expect(await changes.renameRemote()).toBe(true);
  expect(loadComparison).toHaveBeenCalledExactlyOnceWith(
    { rev: "refs/remotes/upstream/main", label: "upstream/main" }, head, tab.id,
  );
  expect(sessionsRef.current.tab.historyRevs).toEqual(["refs/heads/topic", "refs/remotes/upstream/main", "refs/tags/v1"]);
  expect(sessionsRef.current.tab.historyExpanded).toEqual(["remote:upstream", "remote:upstream/team", "remote:fork"]);
  expect(gitApi.getBranches).not.toHaveBeenCalled();
  expect(gitApi.getCommits).toHaveBeenCalledOnce();
});

it("preserves comparison and watched refs that a custom fetch mapping left in place", async () => {
  const base = { rev: "refs/remotes/origin/main", label: "origin/main" };
  const head = { rev: "refs/heads/topic", label: "topic" };
  const session = sessionsRef.current.tab;
  session.comparison = { base, head, files: [], path: null };
  session.historyRevs = [base.rev];
  await changes.renameRemote();
  expect(sessionsRef.current.tab.historyRevs).toEqual([base.rev]);
  expect(loadComparison).not.toHaveBeenCalled();
  expect(gitApi.getCommits).toHaveBeenCalledOnce();
});

it("updates the remote comparison label when the local branch has the same short name", async () => {
  const local = { ...branches.local[0], name: "origin/main", fullRef: "refs/heads/origin/main" };
  const remote = { ...branches.remote[0], name: "upstream/main", fullRef: "refs/remotes/upstream/main" };
  const session = sessionsRef.current.tab;
  session.snapshot = snapshot({ branches: { ...branches, local: [local] } });
  const head = { rev: local.fullRef, label: local.name };
  session.comparison = { base: { rev: "refs/remotes/origin/main", label: local.name }, head, files: [], path: null };
  vi.spyOn(gitApi, "renameRemote").mockResolvedValue(snapshot({ branches: { ...branches, local: [local], remote: [remote] } }));
  await changes.renameRemote();
  expect(loadComparison).toHaveBeenCalledExactlyOnceWith({ rev: remote.fullRef, label: remote.name }, head, tab.id);
});

it.each([
  ["branch", () => actions.checkoutBranch("refs/heads/topic")],
  ["detached commit", () => actions.checkoutDetached("abc123")],
  ["new branch", changes.create],
] as const)("revokes the old change preview after checking out a %s", async (_, checkout) => {
  const current = operations.latestRead(tab.id, "change");
  const session = sessionsRef.current.tab;
  session.changeSelection = { type: "change", path: "note", staged: false };
  session.changeDiffError = "Previous read failed";
  await checkout();
  expect(current.aborted).toBe(true);
  expect(sessionsRef.current.tab.changeSelection).toBeNull();
  expect(sessionsRef.current.tab.changeDiffError).toBeNull();
});

it("preserves the selection when creating a branch without switching or when checkout fails", async () => {
  const current = operations.latestRead(tab.id, "change");
  const session = sessionsRef.current.tab;
  const selection = { type: "change" as const, path: "note", staged: false };
  session.changeSelection = selection;
  expect(await actions.createBranch("new", false)).toBe(true);
  runMutation.mockResolvedValueOnce(false);
  await actions.checkoutBranch("refs/heads/topic");
  expect(sessionsRef.current.tab.changeSelection).toBe(selection);
  expect(current.aborted).toBe(false);
  expect(gitApi.getCommits).toHaveBeenCalledOnce();
});

it("renames and removes selected refs without clearing unrelated filters", async () => {
  await changes.rename();
  expect(sessionsRef.current.tab.historyRevs).toEqual(["refs/heads/renamed", "refs/remotes/origin/main", "refs/tags/v1"]);
  await changes.tag();
  expect(sessionsRef.current.tab.historyRevs).toEqual(["refs/heads/renamed", "refs/remotes/origin/main"]);
  vi.spyOn(gitApi, "deleteRemote").mockResolvedValue(snapshot({ branches: { ...branches, remote: [] } }));
  await changes.deleteRemote();
  expect(sessionsRef.current.tab.historyRevs).toEqual(["refs/heads/renamed"]);
  expect(sessionsRef.current.tab.historyExpanded).toEqual(["remote:fork"]);
  expect(gitApi.getCommits).toHaveBeenCalledTimes(3);
});

it("keeps nested remotes and shared tracking refs that Git retained after removal", async () => {
  const tracking = (name: string) => ({ ...branches.remote[0], name, fullRef: "refs/remotes/" + name });
  const kept = [tracking("origin/core/main"), tracking("origin/shared")];
  const nested = { name: "origin/core", url: ".", pushUrl: null };
  const session = sessionsRef.current.tab;
  session.snapshot = snapshot({
    branches: { ...branches, remote: [...branches.remote, ...kept] },
    remotes: [nested, { ...nested, name: "origin" }],
  });
  session.historyExpanded = ["remote:origin", "remote:origin/review", "remote:origin/core", "remote:origin/core/topic"];
  session.historyRevs = ["origin/main", "origin/core/main", "refs/remotes/origin/shared", "refs/heads/origin/local"];
  const result = snapshot({ branches: { ...branches, remote: kept }, remotes: [nested] });
  vi.spyOn(gitApi, "deleteRemote").mockResolvedValue(result);
  await changes.deleteRemote();
  expect(sessionsRef.current.tab.historyRevs).toEqual([...kept.map(item => item.fullRef), "refs/heads/origin/local"]);
  expect(sessionsRef.current.tab.historyExpanded).toEqual(["remote:origin/core", "remote:origin/core/topic"]);
  expect(sessionsRef.current.tab.snapshot).toBe(result);
  expect(gitApi.getBranches).not.toHaveBeenCalled();
  expect(gitApi.getCommits).toHaveBeenCalledOnce();
});

it("reloads unfiltered history when a removed remote may have contributed commits", async () => {
  sessionsRef.current.tab.historyRevs = [];
  vi.spyOn(gitApi, "deleteRemote").mockResolvedValue(snapshot({ branches: { ...branches, remote: [] } }));
  await changes.deleteRemote();
  expect(gitApi.getCommits).toHaveBeenCalledOnce();
  expect(sessionsRef.current.tab.snapshot?.branches.remote).toEqual([]);
  expect(gitApi.getBranches).not.toHaveBeenCalled();
});

it("does not delete against a changed repository or force an unmerged local branch", async () => {
  const remove = vi.spyOn(gitApi, "deleteBranch").mockRejectedValue(new Error("not fully merged"));
  const ref = "refs/heads/topic";
  expect(await actions.deleteBranch(ref, false, { tabId: tab.id, repoPath: "/another" })).toBe(false);
  expect(remove).not.toHaveBeenCalled();
  expect(await actions.deleteBranch(ref)).toBe("unmerged");
  expect(remove).toHaveBeenCalledExactlyOnceWith(tab.path, ref, "activity", false);
  expect(patchSession).not.toHaveBeenCalled();
});

it("keeps history intact on cancellation and reloads it after remote branch deletion", async () => {
  const remove = vi.spyOn(gitApi, "deleteBranch").mockRejectedValueOnce(new Error("Cancelled"))
    .mockResolvedValueOnce(snapshot({ branches: { ...branches, remote: [] } }));
  const ref = "refs/remotes/origin/main";
  expect(await actions.deleteBranch(ref)).toBe(false);
  expect(toast.info).toHaveBeenCalledOnce();
  expect(patchSession).not.toHaveBeenCalled();
  expect(await actions.deleteBranch(ref)).toBe(true);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(sessionsRef.current.tab.historyRevs).toEqual(["refs/heads/topic", "refs/tags/v1"]);
  expect(gitApi.getBranches).toHaveBeenCalledOnce();
  expect(gitApi.getCommits).toHaveBeenCalledOnce();
});

it("stops the branch queue if the session closes during the remote list refresh", async () => {
  vi.spyOn(gitApi, "deleteBranch").mockResolvedValue(snapshot({ branches }));
  vi.mocked(gitApi.getBranches).mockImplementationOnce(async () => {
    operations.close(tab.id);
    operations.owner(tab.id);
    sessionsRef.current.tab = sessionForTab();
    return { ...branches, remote: [] };
  });
  expect(await actions.deleteBranch("refs/remotes/origin/main")).toBe(false);
  expect(gitApi.getBranches).toHaveBeenCalledOnce();
  expect(sessionsRef.current.tab.snapshot?.branches.remote).toEqual(branches.remote);
  expect(toast.success).not.toHaveBeenCalled();
});

it("passes the start point and an explicit upstream removal to Git", async () => {
  await actions.createBranch("release", false, "refs/tags/v1");
  await actions.setBranchUpstream("topic", null);
  expect(invoke).toHaveBeenCalledWith("create_branch", {
    repoPath: tab.path, name: "release", switch: false, start: "refs/tags/v1",
  });
  expect(invoke).toHaveBeenCalledWith("set_branch_upstream", {
    repoPath: tab.path, name: "topic", upstream: null,
  });
});

it("never pushes a tag deletion after local failure and sends each selected remote only once", async () => {
  const remove = vi.spyOn(gitApi, "deleteRemoteTag").mockResolvedValue(snapshot({ branches }));
  runMutation.mockResolvedValueOnce(false);
  expect(await actions.deleteTag("v1", ["origin"])).toBe(false);
  expect(remove).not.toHaveBeenCalled();
  expect(await actions.deleteTag("v1", ["origin", "origin"])).toBe(true);
  expect(remove).toHaveBeenCalledExactlyOnceWith(tab.path, "origin", "v1", "activity");
  expect(runMutation.mock.calls.at(-1)?.[3]).toEqual({ tabId: tab.id, cancellable: true });
});

it("fetches only the added remote and keeps the follow-up cancellable", async () => {
  expect(await actions.addRemote("fork", "https://example.com/project.git")).toBe(true);
  expect(invoke).toHaveBeenNthCalledWith(1, "add_remote", {
    repoPath: tab.path, name: "fork", url: "https://example.com/project.git",
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "fetch_remote", {
    repoPath: tab.path, remote: "fork", all: false, prune: false, activityId: "activity",
  });
  expect(runMutation.mock.calls[1][3]).toEqual({ cancellable: true, tabId: tab.id });
  expect(gitApi.getBranches).toHaveBeenCalledOnce();
  expect(sessionsRef.current.tab.historyExpanded).toEqual([
    "remote:origin", "remote:origin/team", "remote:fork", "section:remotes",
  ]);
});

it("expands the added remote without losing selections made during a fetch", async () => {
  const fetched = deferred<boolean>();
  const started = deferred<void>();
  runMutation.mockResolvedValueOnce(true).mockImplementationOnce(() => {
    started.resolve();
    return fetched.promise;
  });
  const pending = changes.addRemote();
  await started.promise;
  sessionsRef.current.tab.historyExpanded = ["local:review", "section:tags"];
  fetched.resolve(false);
  expect(await pending).toBe(true);
  const expanded = ["local:review", "section:tags", "section:remotes", "remote:backup"];
  expect(sessionsRef.current.tab.historyExpanded).toEqual(expanded);
  expect(saveHistory).toHaveBeenCalledExactlyOnceWith(tab.path, "expanded", expanded);
});

it("never expands an added remote in a session reopened during the branch refresh", async () => {
  const listed = deferred<BranchList>();
  const started = deferred<void>();
  vi.mocked(gitApi.getBranches).mockImplementationOnce(() => {
    started.resolve();
    return listed.promise;
  });
  const pending = changes.addRemote();
  await started.promise;
  operations.close(tab.id);
  operations.owner(tab.id);
  sessionsRef.current.tab = sessionForTab();
  listed.resolve(branches);
  expect(await pending).toBe(true);
  expect(sessionsRef.current.tab.historyExpanded).toEqual(sessionForTab().historyExpanded);
  expect(saveHistory).not.toHaveBeenCalled();
});
