// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { mountHook } from "@/test/mount-hook";
import type { FileHistoryPage } from "@/types/git";
import { useGitFileHistory } from "./use-git-file-history";

const actions = { beginActivity: vi.fn(() => "history"), endActivity: vi.fn() };
vi.mock("./activity-context", () => ({ useActivityActions: () => actions }));

const commit = { id: "pin", shortId: "pin", summary: "", body: "", authorName: "", authorEmail: "",
  timestamp: 0, parents: [], refs: [], onCurrentBranch: true, onTrackingBranch: false };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
});

afterEach(() => vi.restoreAllMocks());

it("keeps the blame path scoped to the pinned commit before and after the log arrives", async () => {
  let finish!: (page: FileHistoryPage) => void;
  const page = vi.fn(() => new Promise<FileHistoryPage>(resolve => { finish = resolve; }));
  const close = vi.fn(async () => {});
  vi.spyOn(gitApi, "openFileHistory").mockResolvedValue({ page, close });
  const details = vi.spyOn(gitApi, "getCommitDetails");
  let state!: ReturnType<typeof useGitFileHistory>;
  const unmount = await mountHook(
    () => useGitFileHistory("/repo", "current.txt", { commitId: "pin", path: "original.txt" }),
    value => { state = value; },
  );
  try {
    expect(state.loading).toBe(true);
    expect(state.diffPath).toBe("original.txt");
    await act(async () => finish({ commits: [{ ...commit, id: "recent" }], pinned: commit }));
    expect(details).not.toHaveBeenCalled();
    expect(state.commits.map(row => row.id)).toEqual(["pin", "recent"]);
    expect(state.diffPath).toBe("original.txt");
    await act(async () => state.setSelectedId("recent"));
    expect(state.diffPath).toBe("current.txt");
    await act(async () => state.setSelectedId("pin"));
    expect(state.diffPath).toBe("original.txt");
  } finally {
    await unmount();
  }
  expect(close).toHaveBeenCalledOnce();
});

it("releases a history reader that opens after the pane closes", async () => {
  const page = vi.fn();
  const close = vi.fn(async () => {});
  let finish!: () => void;
  vi.spyOn(gitApi, "openFileHistory").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ page, close });
  }));
  const unmount = await mountHook(() => useGitFileHistory("/repo", "note.txt", null), () => {});
  await unmount();
  await act(async () => finish());
  expect(page).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(actions.endActivity).toHaveBeenCalledExactlyOnceWith("history");
});

it("reuses a walk across retries, counts only log rows and restores a pinned historical path", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const close = vi.fn(async () => {});
  const page = vi.fn().mockImplementationOnce(async (limit: number) => ({
    commits: Array.from({ length: limit }, (_, i) => ({ ...commit, id: String(i) })),
    pinned: commit,
  })).mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce({ commits: [{ ...commit, path: "old" }], pinned: null });
  const open = vi.spyOn(gitApi, "openFileHistory").mockResolvedValue({ page, close });
  function Pane() {
    const { commits, next, error, diffPath } = useGitFileHistory("/repo", "new", { commitId: "pin", path: "from-blame" });
    return <button onClick={next}>{error ?? diffPath}:{commits.length}</button>;
  }
  try {
    await act(async () => root.render(<StrictMode><Pane /></StrictMode>));
    const limit = page.mock.calls[0][0];
    expect(page).toHaveBeenCalledExactlyOnceWith(limit, 0, "pin");
    expect(host.textContent).toBe("from-blame:" + (limit + 1));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toBe("busy:" + (limit + 1));
    await act(async () => host.querySelector("button")!.click());
    expect(page).toHaveBeenLastCalledWith(limit, limit, null);
    expect(open).toHaveBeenCalledOnce();
    expect(host.textContent).toBe("old:" + (limit + 1));
  } finally {
    await act(async () => root.unmount());
  }
  expect(close).toHaveBeenCalledOnce();
});
