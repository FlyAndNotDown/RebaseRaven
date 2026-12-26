// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { RepositoryOperations } from "./repository-operations";
import { emptySession } from "./session";
import { snapshot } from "./snapshot-fixture";
import { useGitRefresh } from "./use-git-refresh";

const tab = { id: "repo", kind: "repo", vcs: "git", path: "/repo" };
let changed: (event: { payload: { path: string; paths: string[]; overflow: boolean } }) => void;
vi.mock("@tauri-apps/api/event", () => ({ listen: async (_: string, handler: typeof changed) => {
  changed = handler;
  return () => {};
} }));
vi.mock("./activity-context", () => ({ useActivityActions: () => ({
  runActivity: (_label: string, _detail: string, run: () => Promise<unknown>) => run(),
}) }));
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({
  prefsRef: { current: {} }, tabsRef: { current: [tab] }, activeTabIdRef: { current: tab.id },
}) }));
afterEach(() => { vi.restoreAllMocks(); });

it("preserves newlines in watched paths and ignores events after cleanup", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const sync = vi.spyOn(gitApi, "syncWatches").mockResolvedValue(undefined);
  const full = vi.spyOn(gitApi, "refreshWorkspace").mockResolvedValue(snapshot());
  const path = "/work/one\ntwo";
  const sessions = {
    repo: { ...emptySession(tab.path), snapshot: snapshot() },
    other: { ...emptySession(path), snapshot: snapshot() },
  };
  function Probe() {
    useGitRefresh({
      operations: new RepositoryOperations(), sessions, sessionsRef: { current: sessions },
      patchSession: vi.fn(), invalidateHistory: vi.fn(), refetchStaleHistory: vi.fn(),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => root.unmount());
  changed({ payload: { path: tab.path, paths: [], overflow: true } });
  expect(sync).toHaveBeenCalledExactlyOnceWith([tab.path, path]);
  expect(full).not.toHaveBeenCalled();
});

it("keeps unrelated diffs, follows staging changes and invalidates history only when HEAD moves", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(gitApi, "syncWatches").mockResolvedValue(undefined);
  const diff = vi.spyOn(gitApi, "getWorkdirDiff").mockImplementation(() => new Promise(() => {}));
  const file = { path: "scene.txt", staged: false, oldPath: null, kind: "modified" as const };
  const base = snapshot({ status: { staged: [], unstaged: [file] } });
  const session = emptySession(base.repo.path);
  session.snapshot = base;
  session.changeSelection = { type: "change", path: file.path, staged: false };
  const sessions = { repo: session };
  const refetch = vi.fn();
  let apply!: ReturnType<typeof useGitRefresh>["applySnapshot"];
  function Probe() {
    const { applySnapshot } = useGitRefresh({
      operations: new RepositoryOperations(), sessions, sessionsRef: { current: sessions },
      patchSession: (_, patch) => Object.assign(session, patch),
      invalidateHistory: vi.fn(), refetchStaleHistory: refetch,
    });
    useLayoutEffect(() => { apply = applySnapshot; });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  try {
    const source = { kind: "mutation" as const, paths: ["other.txt"] };
    apply("repo", session.path, base.status, source);
    expect(diff).not.toHaveBeenCalled();
    apply("repo", session.path, { staged: [{ ...file, staged: true }], unstaged: [] }, source);
    expect(session.changeSelection?.staged).toBe(true);
    await Promise.resolve();
    expect(diff).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
    apply("repo", session.path, snapshot({ repo: { ...base.repo, headId: "b2" } }), source);
    expect(session.changeSelection).toBeNull();
    expect(refetch).toHaveBeenCalledExactlyOnceWith("repo");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a manual HEAD update and folds later file events into one status read", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(gitApi, "syncWatches").mockResolvedValue(undefined);
  const session = emptySession(tab.path);
  const base = snapshot();
  session.snapshot = base;
  const sessions = { repo: session };
  let finish!: () => void;
  const full = vi.spyOn(gitApi, "refreshWorkspace").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ ...base, repo: { ...base.repo, headId: "b2" } });
  }));
  const status = vi.spyOn(gitApi, "refreshStatus").mockResolvedValue({
    staged: [], unstaged: [{ path: "edited", staged: false, kind: "modified", oldPath: null }],
  });
  let refresh!: () => Promise<void>;
  function Probe() {
    const actions = useGitRefresh({
      operations: new RepositoryOperations(), sessions, sessionsRef: { current: sessions },
      patchSession: (_, patch) => Object.assign(session, patch),
      invalidateHistory: vi.fn(), refetchStaleHistory: vi.fn(),
    });
    useLayoutEffect(() => { refresh = actions.refreshRepository; });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  try {
    const pending = refresh();
    await vi.waitFor(() => expect(full).toHaveBeenCalledOnce());
    for (let i = 0; i < 4; i++) changed({ payload: { path: tab.path, paths: ["/repo/edited"], overflow: false } });
    finish();
    await pending;
    expect(session.snapshot.repo.headId).toBe("b2");
    expect(status).toHaveBeenCalledOnce();
    expect(session.snapshot.status.unstaged[0]?.path).toBe("edited");
  } finally {
    await act(async () => root.unmount());
  }
});
