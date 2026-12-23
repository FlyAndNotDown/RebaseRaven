// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { RepositoryOperations } from "./repository-operations";
import { emptySession } from "./session";
import { snapshot } from "./snapshot-fixture";
import { useGitRefresh } from "./use-git-refresh";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./activity-context", () => ({ useActivityActions: () => ({}) }));
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({ prefsRef: { current: {} } }) }));
afterEach(() => { vi.restoreAllMocks(); });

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
    expect(diff).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
    apply("repo", session.path, snapshot({ repo: { ...base.repo, headId: "b2" } }), source);
    expect(session.changeSelection).toBeNull();
    expect(refetch).toHaveBeenCalledExactlyOnceWith("repo");
  } finally {
    await act(async () => root.unmount());
  }
});
