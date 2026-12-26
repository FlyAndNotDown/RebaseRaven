// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { P4Submitted } from "./p4-submitted";
import { P4DirectoryHistory } from "./p4-directory-history";
import { fillText } from "@/test/input";
import { TooltipProvider } from "@/components/ui/tooltip";

const model = vi.hoisted(() => ({ useP4Pick: vi.fn((): object => ({})) }));
vi.mock("@/state/p4-context", () => model);
vi.mock("./p4-diff", () => ({ P4Diff: () => null }));
vi.mock("@/components/author-avatar", () => ({ AuthorAvatar: () => null }));
vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => null,
}));

it("windows submitted rows and selects the right change after a deep scroll", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  const root = createRoot(host);
  const submitted = Array.from({ length: 1000 }, (_, i) => ({
    id: String(1000 - i), time: 1, description: `Update ${i}`, files: [],
    user: "pat", client: "work", status: "submitted", shelved: false,
  }));
  const selectSubmitted = vi.fn();
  const loadSubmitted = vi.fn();
  vi.useFakeTimers();
  try {
    await act(async () => root.render(<TooltipProvider><P4Submitted history={{
      submitted, selectedSubmitted: "1000", submittedDetail: null, submittedHasMore: true,
      submittedLoading: false, submittedDescribing: false, submittedUser: "", submittedClient: "", selectSubmitted,
      loadSubmitted, searchSubmitted: vi.fn(), setSubmittedFilter: vi.fn(),
    }} /></TooltipProvider>));
    expect(host.textContent).not.toContain("Load more");
    const first = host.querySelector('[title="Update 0"]')!;
    const viewport = first.closest(".overflow-auto")!;
    expect(host.querySelectorAll("[title^='Update ']").length).toBeLessThan(80);
    await act(async () => {
      viewport.scrollTop = 900 * 28;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(host.contains(first)).toBe(false);
    await act(async () => host.querySelector('[title="Update 900"]')!.closest("button")!.click());
    expect(selectSubmitted).toHaveBeenCalledWith("100");

    Object.defineProperties(viewport, { scrollHeight: { value: 28000 }, clientHeight: { value: 400 } });
    const scroll = (remaining: number) => act(() => {
      viewport.scrollTop = 27600 - remaining;
      viewport.dispatchEvent(new Event("scroll"));
    });
    scroll(160);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(loadSubmitted).not.toHaveBeenCalled();
    scroll(0);
    scroll(40);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(loadSubmitted).not.toHaveBeenCalled();
    scroll(0.5);
    scroll(0);
    expect(loadSubmitted).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(loadSubmitted).toHaveBeenCalledExactlyOnceWith(true);
    scroll(0);
  } finally {
    await act(async () => root.unmount());
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(loadSubmitted).toHaveBeenCalledTimes(1);
  }
});

it("offers a retry for the selected change when describe fails", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const rootNode = document.createElement("div");
  const root = createRoot(rootNode);
  const selectSubmitted = vi.fn();
  model.useP4Pick.mockReturnValue({
    submitted: [], selectedSubmitted: "42", submittedDetail: null, submittedError: "Offline",
    submittedLoading: false, submittedDescribing: false, submittedUser: "", submittedClient: "", selectSubmitted, loadSubmitted: vi.fn(),
  });
  try {
    await act(async () => root.render(<TooltipProvider><P4Submitted /></TooltipProvider>));
    const alert = rootNode.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Offline");
    await act(async () => alert.querySelector("button")!.click());
    expect(selectSubmitted).toHaveBeenCalledWith("42");
  } finally {
    await act(async () => root.unmount());
    model.useP4Pick.mockReset();
    vi.unstubAllGlobals();
  }
});

it("retries the current folder search and clears its failure when the query is removed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const empty = { changes: [], hasMore: false, scannedThrough: null };
  const pathHistory = vi.fn().mockResolvedValueOnce(empty)
    .mockRejectedValueOnce(new Error("Search failed")).mockResolvedValueOnce(empty)
    .mockRejectedValueOnce(new Error("Other failure"));
  model.useP4Pick.mockReturnValue({
    connection: { port: "example.invalid", client: "work", user: "alice" }, pathHistory,
  });
  const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
  try {
    await act(async () => root.render(<TooltipProvider><P4DirectoryHistory path="//depot/docs" /></TooltipProvider>));
    const input = host.querySelector<HTMLInputElement>('input[placeholder="Filter changelists"]')!;
    await fillText(input, "settings");
    await advance();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Search failed");
    await act(async () => alert!.querySelector("button")!.click());
    await advance();
    expect(pathHistory.mock.calls.map(([path, request]) => [path, request.query])).toEqual([
      ["//depot/docs", ""], ["//depot/docs", "settings"], ["//depot/docs", "settings"],
    ]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await fillText(input, "other");
    await advance();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Other failure");
    await fillText(input, "");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(pathHistory).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    model.useP4Pick.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("distinguishes a failed revision read from an empty diff and retries that revision", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  const root = createRoot(host);
  const file = { depotPath: "//depot/sample.txt", action: "edit", rev: "2", binary: false, detail: "", status: "" };
  const change = { id: "42", user: "alice", client: "test", description: "Change", files: [file], time: 1 };
  const revisionDiff = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(null);
  model.useP4Pick.mockReturnValue({
    submitted: [change], selectedSubmitted: "42", submittedDetail: change, submittedLoading: false, submittedDescribing: false,
    submittedUser: "", submittedClient: "", loadSubmitted: vi.fn(), selectSubmitted: vi.fn(), revisionDiff,
  });
  try {
    await act(async () => root.render(<TooltipProvider><P4Submitted /></TooltipProvider>));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Offline");
    await act(async () => alert!.parentElement!.querySelector("button")!.click());
    expect(revisionDiff.mock.calls).toEqual([
      [file.depotPath, "2", expect.objectContaining({ aborted: true })],
      [file.depotPath, "2", expect.objectContaining({ aborted: false })],
    ]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    model.useP4Pick.mockReset();
    vi.unstubAllGlobals();
  }
});
