import { useEffect, useEffectEvent, useRef } from "react";

// Appending while the thumb is moving changes its position under the pointer.
// Wait for the end of the gesture and tolerate fractional CSS pixels at the edge.
export function useHistoryPaging(
  viewport: HTMLElement | null,
  page: object | null,
  enabled: boolean,
  loadMore: () => void,
) {
  const requested = useRef(new WeakSet<object>());
  const fillAttempts = useRef(0);
  const load = useEffectEvent(loadMore);
  useEffect(() => {
    if (!viewport || !page) {
      fillAttempts.current = 0;
      return;
    }
    if (!enabled) return;
    let timer: number | undefined;
    const atEnd = () => viewport.clientHeight > 0 &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!atEnd()) return;
      timer = window.setTimeout(() => {
        if (!atEnd()) return;
        if (viewport.scrollHeight <= viewport.clientHeight) fillAttempts.current++;
        requested.current.add(page);
        load();
      }, 100);
    };
    function scroll() {
      fillAttempts.current = 0;
      schedule();
    }
    function wheel(event: WheelEvent) {
      // There may be no scroll event for a sparse search or a failed read.
      if (event.deltaY > 0 && atEnd()) scroll();
      else if (event.deltaY < 0) window.clearTimeout(timer);
    }
    // Bound automatic scans when a sparse filter keeps advancing its
    // cursor without filling the viewport. A further scroll can resume it.
    const fill = () => {
      if (viewport.scrollHeight > viewport.clientHeight || !atEnd() || requested.current.has(page)) return;
      if (fillAttempts.current < 4) schedule();
    };
    fill();
    const observer = new ResizeObserver(fill);
    observer.observe(viewport);
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("scroll", scroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("scroll", scroll);
    };
  }, [viewport, page, enabled]);
}
