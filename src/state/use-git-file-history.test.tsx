// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { useGitFileHistory } from "./use-git-file-history";

const actions = { beginActivity: vi.fn(() => "history"), endActivity: vi.fn() };
vi.mock("./activity-context", () => ({ useActivityActions: () => actions }));

it("reuses a walk across retries, counts only log rows and restores a pinned historical path", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const commit = { id: "pin", shortId: "pin", summary: "", body: "", authorName: "", authorEmail: "",
    timestamp: 0, parents: [], refs: [], onCurrentBranch: true, onTrackingBranch: false };
  vi.spyOn(gitApi, "getCommitDetails").mockResolvedValue({ commit, message: "", files: [] });
  const close = vi.fn(async () => {});
  const page = vi.fn().mockImplementationOnce(async (limit: number) =>
    Array.from({ length: limit }, (_, i) => ({ ...commit, id: String(i) })))
    .mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce([{ ...commit, path: "old" }]);
  const open = vi.spyOn(gitApi, "openFileHistory").mockResolvedValue({ page, close });
  function Pane() {
    const { commits, next, error } = useGitFileHistory("/repo", "new", "pin");
    return <button onClick={next}>{error ?? commits[0]?.path}:{commits.length}</button>;
  }
  try {
    await act(async () => root.render(<StrictMode><Pane /></StrictMode>));
    const limit = page.mock.calls[0][0];
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toBe("busy:" + (limit + 1));
    await act(async () => host.querySelector("button")!.click());
    expect(page).toHaveBeenLastCalledWith(limit, limit);
    expect(open).toHaveBeenCalledOnce();
    expect(host.textContent).toBe("old:" + (limit + 1));
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
  expect(close).toHaveBeenCalledOnce();
});
