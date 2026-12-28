// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useHistoryPaging } from "./use-history-paging";

it("bounds sparse automatic scans and resumes on a downward wheel gesture", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  stubResizeObserver();
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const viewport = document.createElement("div");
  Object.defineProperties(viewport, { scrollHeight: { value: 400 }, clientHeight: { value: 400 } });
  const load = vi.fn();
  function List({ page }: { page: object | null }) {
    useHistoryPaging(viewport, page, true, load);
    return null;
  }
  async function render(page: object | null) {
    await act(() => root.render(<List page={page} />));
    await vi.advanceTimersByTimeAsync(200);
  }
  try {
    const first = {};
    await render(first);
    await render(first);
    expect(load).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) await render({});
    expect(load).toHaveBeenCalledTimes(4);
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    await vi.advanceTimersByTimeAsync(200);
    expect(load).toHaveBeenCalledTimes(5);
    await render(null);
    await render({});
    expect(load).toHaveBeenCalledTimes(6);
  } finally {
    await act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
