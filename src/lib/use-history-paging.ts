import { useEffect, useEffectEvent, useRef } from "react";

// Appending while the thumb is moving changes its position under the pointer.
// Wait for the end of the gesture and tolerate fractional CSS pixels at the edge.
export function useHistoryPaging(
  viewport: HTMLElement | null,
  page: object | null,
  enabled: boolean,
  loadMore: () => void,
) {
  const requested = useRef<object | null>(null);
  const load = useEffectEvent(loadMore);
  useEffect(() => {
    if (!viewport || !enabled || !page) return;
    let timer: number | undefined;
    const atEnd = () => viewport.clientHeight > 0 &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;
    function scroll() {
      window.clearTimeout(timer);
      if (atEnd()) timer = window.setTimeout(() => {
        if (!atEnd()) return;
        requested.current = page;
        load();
      }, 100);
    }
    // A short page cannot generate a scroll event. Only fill once per
    // response so failed reads cannot trigger a retry loop.
    const fill = () => {
      if (page !== requested.current && viewport.scrollHeight <= viewport.clientHeight) scroll();
    };
    fill();
    const observer = new ResizeObserver(fill);
    observer.observe(viewport);
    viewport.addEventListener("scroll", scroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      viewport.removeEventListener("scroll", scroll);
    };
  }, [viewport, page, enabled]);
}
