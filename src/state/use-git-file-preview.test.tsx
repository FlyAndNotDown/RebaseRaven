// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { useGitFilePreview } from "./use-git-file-preview";
import type { BlameHunk } from "@/types/git";

const actions = { beginActivity: vi.fn(() => "read"), endActivity: vi.fn() };
vi.mock("./activity-context", () => ({ useActivityActions: () => actions }));
let changed: (paths: string[] | null) => void;
vi.mock("./use-repo-changed", () => ({ useRepoChanged: (_path: string, fn: typeof changed) => { changed = fn; } }));

function Preview() {
  const { preview } = useGitFilePreview("/repo", "file");
  return <div>{preview.status === "ready" ? preview.file.text + (preview.hunks?.[0]?.author ?? "") : preview.status}</div>;
}

it("coalesces saves, rejects late blame and skips binary previews", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const read = vi.spyOn(gitApi, "readFile").mockResolvedValueOnce({ binary: false, text: "old" })
    .mockResolvedValueOnce({ binary: false, text: "new" }).mockResolvedValue({ binary: true, text: "" });
  let finish!: (value: BlameHunk[]) => void;
  const blame = vi.spyOn(gitApi, "fileBlame").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue([]);
  try {
    await act(async () => root.render(<Preview />));
    expect(host.textContent).toBe("old");
    await act(async () => {
      changed(["/repo/file"]); changed(null); changed(["/repo/file"]);
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => finish([{ author: "Stale", start: 0, count: 1, commitId: "abc", time: 1 }]));
    expect(host.textContent).toBe("new");
    await act(async () => { changed(null); await vi.advanceTimersByTimeAsync(150); });
    expect(read).toHaveBeenCalledTimes(3);
    expect(blame).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
