// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommitFileList } from "./commit-file-list";

it("keeps large comparisons bounded and selects the final path after scrolling", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const files = Array.from({ length: 10000 }, (_, index) => ({
    path: `src/file-${index}.ts`, oldPath: null, kind: "added", binary: false,
  }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const select = vi.fn();
  try {
    await act(async () => root.render(<CommitFileList files={files} onSelect={select} />));
    const viewport = host.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    expect(host.querySelectorAll("li").length).toBeLessThan(100);
    expect(host.textContent).toContain(files[0].path);
    Object.defineProperty(viewport, "clientHeight", { value: 240 });
    await act(async () => {
      viewport.scrollTop = files.length * 24 - 240;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(host.textContent).not.toContain(files[0].path);
    const last = host.querySelector<HTMLButtonElement>('li[aria-posinset="10000"] button')!;
    await act(async () => last.click());
    expect(select).toHaveBeenCalledWith(files[9999].path);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
