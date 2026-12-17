// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDiffRequest } from "./use-diff-request";
import type { FileDiff } from "@/types/diff";

it("leaves loading on failure, retries the current revision and ignores late results", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const diff = { path: "new", oldPath: null, binary: false, truncated: false, lines: [] };
  let resolve!: (diff: FileDiff) => void;
  const pending = new Promise<FileDiff>(finish => { resolve = finish; });
  const load = vi.fn<() => Promise<FileDiff>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(diff);
  function Preview({ read }: { read: () => Promise<FileDiff> }) {
    const { result, loading, retry } = useDiffRequest(read);
    return <button onClick={retry}>{loading ? "loading" : result?.status === "ready" ? result.diff?.path : "retry"}</button>;
  }
  try {
    await act(async () => root.render(<Preview read={() => pending} />));
    expect(host.textContent).toBe("loading");
    await act(async () => root.render(<Preview read={load} />));
    expect(host.textContent).toBe("retry");
    await act(async () => host.querySelector("button")!.click());
    await act(async () => resolve({ ...diff, path: "old" }));
    expect(host.textContent).toBe("new");
  } finally {
    await act(async () => root.unmount());
  }
});
