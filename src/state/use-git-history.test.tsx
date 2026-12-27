// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import { mountHook } from "@/test/mount-hook";
import type { BranchList } from "@/types/git";
import { RepositoryOperations } from "./repository-operations";
import { emptySession, type RepoSession, tabFromPath } from "./session";
import { snapshot } from "./snapshot-fixture";
import { useGitHistory } from "./use-git-history";

const tab = tabFromPath("/project");
const sessionsRef = { current: {} as Record<string, RepoSession> };
const session = () => sessionsRef.current[tab.id];
const patchSession = (id: string, patch: Partial<RepoSession>) => {
  sessionsRef.current[id] = { ...sessionsRef.current[id], ...patch };
};
const loaded = (name: string): BranchList => ({
  ...snapshot().branches, remoteLoaded: true,
  remote: [{ name, fullRef: `refs/remotes/${name}`, isHead: false, isRemote: true, upstream: null }],
});
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({
  activeTabIdRef: { current: tab.id }, tabsRef: { current: [tab] },
}) }));
vi.mock("./activity-context", () => ({ useActivityActions: () => ({
  runActivity: (_label: string, _name: string, run: () => Promise<unknown>) => run(),
}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

let unmount: () => Promise<void>;
let operations: RepositoryOperations;
let history: ReturnType<typeof useGitHistory>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  operations = new RepositoryOperations();
  sessionsRef.current = { [tab.id]: { ...emptySession(tab.path), snapshot: snapshot() } };
  vi.spyOn(gitApi, "getBranches").mockResolvedValue(loaded("origin/main"));
  unmount = await mountHook(() => useGitHistory({ sessionsRef, operations, patchSession }), value => { history = value; });
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("shares an outstanding branch read and merges it into newer file status", async () => {
  const first = history.ensureBranches();
  const second = history.ensureBranches();
  const status = { staged: [], unstaged: [] };
  patchSession(tab.id, { snapshot: { ...session().snapshot!, status } });
  await Promise.all([first, second]);
  expect(session().snapshot?.branches).toEqual(loaded("origin/main"));
  expect(session().snapshot?.status).toBe(status);
  await history.ensureBranches();
  expect(gitApi.getBranches).toHaveBeenCalledExactlyOnceWith(tab.path);
});

it("keeps a forced refresh authoritative when an earlier lookup finishes first", async () => {
  const early = deferred<BranchList>();
  const refresh = deferred<BranchList>();
  vi.mocked(gitApi.getBranches).mockReturnValueOnce(early.promise).mockReturnValueOnce(refresh.promise);
  const first = history.ensureBranches();
  const second = history.ensureBranches(true);
  early.resolve(loaded("origin/old"));
  await first;
  expect(session().snapshot?.branches.remote).toEqual([]);
  refresh.resolve(loaded("origin/new"));
  await second;
  expect(session().snapshot?.branches).toEqual(loaded("origin/new"));
});

it("does not let a history preview displace a newer explicit branch refresh", async () => {
  const read = deferred<BranchList>();
  vi.mocked(gitApi.getBranches).mockReturnValueOnce(read.promise);
  const commits = vi.spyOn(gitApi, "getCommits").mockResolvedValue([]);
  const page = history.ensureHistory();
  const refresh = history.ensureBranches(true);
  commits.mock.calls[0][6]!(loaded("origin/preview"));
  await page;
  read.resolve(loaded("origin/new"));
  await refresh;
  expect(session().snapshot?.branches).toEqual(loaded("origin/new"));
  expect(session().commitsLoaded).toBe(true);
});

it("keeps replacement refs intact and suppresses errors after a close and reopen", async () => {
  const first = history.ensureBranches();
  const newer = loaded("origin/other");
  patchSession(tab.id, { snapshot: snapshot({ branches: newer }) });
  await first;
  expect(session().snapshot?.branches).toBe(newer);
  vi.mocked(gitApi.getBranches).mockRejectedValueOnce(new Error("obsolete read"));
  const stale = history.ensureBranches(true);
  operations.close(tab.id);
  sessionsRef.current[tab.id] = { ...emptySession(tab.path), snapshot: snapshot() };
  await Promise.all([stale, history.ensureBranches()]);
  expect(toast.error).not.toHaveBeenCalled();
  expect(session().snapshot?.branches).toEqual(loaded("origin/main"));
});

it("reports a current error once and allows a retry", async () => {
  vi.mocked(gitApi.getBranches).mockRejectedValueOnce(new Error("read failed"));
  await history.ensureBranches();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("read failed");
  await history.ensureBranches();
  expect(session().snapshot?.branches.remoteLoaded).toBe(true);
});

it("accepts branch previews when a cancelled lookup has released the tab", async () => {
  vi.mocked(gitApi.getBranches).mockRejectedValueOnce({ code: "cancelled" });
  await history.ensureBranches();
  expect(toast.error).not.toHaveBeenCalled();
  const commits = vi.spyOn(gitApi, "getCommits").mockResolvedValue([]);
  const page = history.ensureHistory();
  commits.mock.calls[0][6]!(loaded("origin/preview"));
  await page;
  await history.ensureBranches();
  expect(session().snapshot?.branches).toEqual(loaded("origin/preview"));
  expect(gitApi.getBranches).toHaveBeenCalledOnce();
});
