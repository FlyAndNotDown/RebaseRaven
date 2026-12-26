// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useReadRequest } from "./use-read-request";
import type { FileDiff } from "@/types/diff";
import { deferred } from "@/test/deferred";

it("debounces new reads and cancels both pending timers and in-flight requests", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const first = deferred<string>();
  const read = vi.fn<(signal: AbortSignal) => Promise<string>>()
    .mockReturnValueOnce(first.promise).mockResolvedValueOnce("fresh");
  function Preview({ open }: { open: boolean }) {
    const { result, loading } = useReadRequest(open ? read : null, 200);
    return loading ? "loading" : result?.status === "ready" ? result.value : "idle";
  }
  const render = (open: boolean) => act(async () => root.render(<Preview open={open} />));
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await render(true);
    await tick(199);
    await render(false);
    await tick(1);
    expect(read).not.toHaveBeenCalled();
    await render(true);
    await tick(200);
    await render(false);
    expect(read.mock.calls[0][0].aborted).toBe(true);
    await render(true);
    await act(async () => first.resolve("stale"));
    expect(host.textContent).toBe("loading");
    await tick(200);
    expect(host.textContent).toBe("fresh");
    await render(false);
    await render(true);
    expect(host.textContent).toBe("loading");
    await render(false);
    await tick(200);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("does not restore a previous response while reopening the same reader", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const next = deferred<string>();
  const read = vi.fn<(signal: AbortSignal) => Promise<string>>()
    .mockResolvedValueOnce("previous").mockReturnValueOnce(next.promise);
  function Preview({ open }: { open: boolean }) {
    const { result, loading } = useReadRequest(open ? read : null);
    return loading ? "loading" : result?.status === "ready" ? result.value : "idle";
  }
  try {
    await act(async () => root.render(<Preview open />));
    expect(host.textContent).toBe("previous");
    await act(async () => root.render(<Preview open={false} />));
    expect(host.textContent).toBe("idle");
    expect(read.mock.calls[0][0].aborted).toBe(true);
    await act(async () => root.render(<Preview open />));
    expect(host.textContent).toBe("loading");
    expect(read.mock.calls[1][0].aborted).toBe(false);
    await act(async () => next.resolve("current"));
    expect(host.textContent).toBe("current");
  } finally {
    await act(async () => root.unmount());
  }
});

it("leaves loading on failure, retries the current revision and ignores late results", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const diff = { path: "new", oldPath: null, binary: false, truncated: false, lines: [] };
  let resolve!: (diff: FileDiff) => void;
  const pending = new Promise<FileDiff>(finish => { resolve = finish; });
  const load = vi.fn<() => Promise<FileDiff>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(diff);
  function Preview({ read }: { read: () => Promise<FileDiff> }) {
    const { result, loading, retry } = useReadRequest(read);
    return <button onClick={retry}>{loading ? "loading" : result?.status === "ready" ? result.value?.path : "retry"}</button>;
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
