// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import type { FileSearch } from "@/types/git";
import { useGitFileSearch } from "./use-git-file-search";

function page(path: string, truncated = false): FileSearch {
  return { cursor: path, resumed: false, hits: [{ path, dir: false, kind: "regular" }], truncated };
}

function Search({ term }: { term: string }) {
  const search = useGitFileSearch("/repository", term);
  return <button title={search.error} onClick={search.next}>{search.result?.hits.map(hit => hit.path).join(",")}</button>;
}

it("reuses the listing across terms, drops late rows and reopens it after external changes", async () => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  let finish!: (result: FileSearch) => void;
  const read = vi.fn<Awaited<ReturnType<typeof gitApi.openFileSearch>>["page"]>()
    .mockImplementationOnce(() => new Promise<FileSearch>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(page("first", true))
    .mockResolvedValueOnce(page("second"))
    .mockResolvedValueOnce(page("new-file"));
  const close = vi.fn(async () => {});
  const open = vi.spyOn(gitApi, "openFileSearch").mockResolvedValue({ page: read, close });
  const settle = () => act(async () => vi.advanceTimersByTimeAsync(201));
  try {
    await act(async () => root.render(<Search term="old" />));
    await settle();
    await act(async () => root.render(<Search term="new" />));
    await settle();
    await act(async () => finish(page("stale")));
    expect(container.textContent).toBe("first");
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toBe("first,second");
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(container.textContent).toBe("first,second");
    await settle();
    expect(container.textContent).toBe("new-file");
    expect(close).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
  expect(close).toHaveBeenCalledTimes(2);
});

it("keeps previous hits on failure and resumes with a new index without duplicate rows", async () => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const close = vi.fn(async () => {});
  const read = vi.fn().mockResolvedValueOnce(page("a", true)).mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({ ...page("b"), resumed: true });
  const open = vi.spyOn(gitApi, "openFileSearch").mockResolvedValue({ page: read, close });
  try {
    await act(async () => root.render(<Search term="test" />));
    await act(async () => vi.advanceTimersByTimeAsync(201));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toBe("a");
    expect(close).toHaveBeenCalledOnce();
    expect(host.querySelector("button")!.title).toBe("Unavailable");
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toBe("a,b");
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith("test", 1, { count: 1, cursor: "a", refreshOnly: false });
    expect(host.querySelector("button")!.title).toBe("");
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("does not present a failed index as an empty result and retries on focus", async () => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  vi.spyOn(gitApi, "openFileSearch").mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ page: async () => page("recovered"), close: async () => {} });
  function Probe() {
    const query = useGitFileSearch("/repo", "file");
    return <span>{query.searching ? "busy" : query.result ? query.result.hits.length : "failed"}</span>;
  }
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => vi.advanceTimersByTimeAsync(201));
    expect(host.textContent).toBe("failed");
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => vi.advanceTimersByTimeAsync(201));
    expect(host.textContent).toBe("1");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("revalidates 10,000 retained hits on focus and retries a failed page in one request", async () => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  let model!: ReturnType<typeof useGitFileSearch>;
  function Probe() {
    const value = useGitFileSearch("/repo", "path");
    useLayoutEffect(() => { model = value; });
    return null;
  }
  let offset = 0;
  const read = vi.fn(async (): Promise<FileSearch> => {
    const hits = Array.from({ length: 200 }, () => ({ path: String(++offset), kind: "regular" as const, dir: false }));
    return { hits, cursor: String(offset), truncated: true, resumed: false };
  });
  vi.spyOn(gitApi, "openFileSearch").mockResolvedValue({ page: read, close: async () => {} });
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => vi.advanceTimersByTimeAsync(201));
    for (let i = 1; i < 50; i++) await act(async () => model.next!());
    const retained = model.result!;
    expect(retained.hits).toHaveLength(10_000);
    read.mockResolvedValueOnce({ ...retained, hits: [], resumed: true })
      .mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce({ ...page("10001"), resumed: true });
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(model.result).toBe(retained);
    expect(model.next).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(201));
    expect(read).toHaveBeenLastCalledWith("path", 2, { cursor: "10000", count: 10000, refreshOnly: true });
    expect(model.result).toBe(retained);
    await act(async () => model.next!());
    expect(model.error).toBe("Unavailable");
    await act(async () => model.next!());
    expect(read).toHaveBeenCalledTimes(53);
    expect(read).toHaveBeenLastCalledWith("path", 2, { cursor: "10000", count: 10000, refreshOnly: false });
    expect(model.result?.hits).toHaveLength(10001);
    expect(model.result?.hits.at(-1)?.path).toBe("10001");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
