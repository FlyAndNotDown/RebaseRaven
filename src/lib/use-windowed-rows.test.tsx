// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWindowedRows } from "./use-windowed-rows";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
});

afterEach(() => vi.unstubAllGlobals());

it("leaves a shared scroll container alone and cleans up each embedded list independently", async () => {
  const viewport = document.createElement("div");
  viewport.style.overflowAnchor = "auto";
  const root = createRoot(viewport);
  const cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", () => 7);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  function Group() {
    const rows = useWindowedRows(1000, 24, 8, 640, viewport);
    return <div ref={rows.viewportRef} />;
  }
  try {
    await act(() => root.render(<><Group /><Group /></>));
    const [first, second] = Array.from(viewport.children) as HTMLDivElement[];
    expect(viewport.style.overflowAnchor).toBe("auto");
    expect(first.style.overflowAnchor).toBe("none");
    expect(second.style.overflowAnchor).toBe("none");
    await act(() => root.render(<><Group /></>));
    expect(first.style.overflowAnchor).toBe("none");
    expect(second.style.overflowAnchor).toBe("");
    expect(cancel).not.toHaveBeenCalled();
    await act(() => root.render(null));
    expect(cancel).toHaveBeenCalledWith(7);
    expect(first.style.overflowAnchor).toBe("");
    expect(viewport.style.overflowAnchor).toBe("auto");
  } finally {
    await act(() => root.unmount());
  }
});

it("preserves jumps across recycled rows and restores the old viewport on detach", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  function List({ name }: { name: string }) {
    const { viewportRef, start, end, before, after } = useWindowedRows(100_000, 20, 12, 640);
    return <div key={name} ref={viewportRef} style={{ overflowAnchor: "auto" }}>
      {JSON.stringify({ start, end, before, after })}
    </div>;
  }
  try {
    await act(() => root.render(<List name="initial" />));
    const viewport = host.firstElementChild as HTMLDivElement;
    expect(viewport.style.overflowAnchor).toBe("none");
    Object.defineProperty(viewport, "clientHeight", { value: 560 });
    for (const line of [100, 150, 56_789, 99_972, 0]) {
      await act(() => {
        viewport.scrollTop = line * 20;
        viewport.dispatchEvent(new Event("scroll"));
      });
      const start = Math.max(0, line - 12);
      const end = Math.min(100_000, line + 28 + 12);
      expect(JSON.parse(viewport.textContent!)).toEqual({
        start, end, before: start * 20, after: (100_000 - end) * 20,
      });
    }
    await act(() => root.render(<List name="replacement" />));
    expect(viewport.style.overflowAnchor).toBe("auto");
    expect((host.firstElementChild as HTMLDivElement).style.overflowAnchor).toBe("none");
  } finally {
    await act(() => root.unmount());
  }
});
