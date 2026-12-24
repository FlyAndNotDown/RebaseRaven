// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { P4Submitted } from "./p4-submitted";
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
  try {
    await act(async () => root.render(<TooltipProvider><P4Submitted history={{
      submitted, selectedSubmitted: "1000", submittedDetail: null, submittedHasMore: false,
      submittedLoading: false, submittedUser: "", submittedClient: "", selectSubmitted,
      loadSubmitted: vi.fn(), searchSubmitted: vi.fn(), setSubmittedFilter: vi.fn(),
    }} /></TooltipProvider>));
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
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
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
    submittedLoading: false, submittedUser: "", submittedClient: "", selectSubmitted, loadSubmitted: vi.fn(),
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

it("distinguishes a failed revision read from an empty diff and retries that revision", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  const root = createRoot(host);
  const file = { depotPath: "//depot/sample.txt", action: "edit", rev: "2", binary: false, detail: "", status: "" };
  const change = { id: "42", user: "alice", client: "test", description: "Change", files: [file], time: 1 };
  const revisionDiff = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(null);
  model.useP4Pick.mockReturnValue({
    submitted: [change], selectedSubmitted: "42", submittedDetail: change, submittedLoading: false,
    submittedUser: "", submittedClient: "", loadSubmitted: vi.fn(), selectSubmitted: vi.fn(), revisionDiff,
  });
  try {
    await act(async () => root.render(<TooltipProvider><P4Submitted /></TooltipProvider>));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Offline");
    await act(async () => alert!.parentElement!.querySelector("button")!.click());
    expect(revisionDiff.mock.calls).toEqual([[file.depotPath, "2"], [file.depotPath, "2"]]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    model.useP4Pick.mockReset();
    vi.unstubAllGlobals();
  }
});
