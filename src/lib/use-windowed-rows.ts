import { type RefCallback, useCallback, useLayoutEffect, useMemo, useState } from "react";

export interface WindowedRows {
  viewportRef: RefCallback<HTMLDivElement>;
  viewport: HTMLDivElement | null;
  start: number;
  end: number;
  before: number;
  after: number;
  offsetAt: (index: number) => number;
}

/**
 * Renders only the rows near the viewport. Pass a row count and a fixed height,
 * or an array of per-row heights when rows wrap. Pass `viewportRef` to the
 * scrolling element, render `items.slice(start, end)`, and pad with `before`
 * and `after` pixels so the scroll height stays the same.
 * For a list within a shared scroll container, pass that container separately
 * and attach the ref to the list's own wrapper.
 */
export function useWindowedRows(
  countOrHeights: number | number[],
  rowHeightOrOverscan = 20,
  overscan = 16,
  fallbackHeight = 1200,
  scrollContainer?: HTMLDivElement | null,
): WindowedRows {
  const variable = Array.isArray(countOrHeights);
  const heights = variable ? countOrHeights : null;
  const count = variable ? countOrHeights.length : countOrHeights;
  const rowHeight = variable ? 1 : rowHeightOrOverscan;
  const extra = variable ? rowHeightOrOverscan : overscan;
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState({ top: 0, height: 0, ready: false });
  const prefix = useMemo(() => prefixSums(heights), [heights]);
  const embedded = scrollContainer !== undefined;
  const viewport = embedded ? scrollContainer : node;

  // Moving the spacers already preserves the requested offset. If the browser
  // anchors a recycled row it can shift the viewport a second time. For an
  // embedded list only opt its own rows out, leaving the shared scroller alone.
  const viewportRef = useCallback<RefCallback<HTMLDivElement>>(element => {
    setNode(element);
    if (!element) return;
    const previous = element.style.overflowAnchor;
    element.style.overflowAnchor = "none";
    return () => {
      element.style.overflowAnchor = previous;
      setNode(null);
    };
  }, []);

  const measure = useCallback(() => {
    if (!node || !viewport) return;
    const height = viewport.clientHeight;
    let top = viewport.scrollTop;
    if (embedded) {
      top = viewport.getBoundingClientRect().top + viewport.clientTop - node.getBoundingClientRect().top;
      // Keep offscreen groups at a stable boundary while other groups scroll.
      if (!variable) top = Math.min((count + extra) * rowHeight,
        Math.max(-(height || fallbackHeight) - extra * rowHeight, top));
    }
    // Fixed rows already rendered in the overscan can absorb small scrolls.
    // Keep at least half of the buffer for the next frame.
    const slack = variable || embedded ? 0 : Math.floor(extra / 2) * rowHeight;
    setView(current => current.ready && current.height === height && Math.abs(current.top - top) <= slack
      ? current : { top, height, ready: true });
  }, [node, viewport, embedded, variable, extra, rowHeight, count, fallbackHeight]);

  useLayoutEffect(() => {
    if (!node || !viewport) return;
    if (embedded) return observeGroup(viewport, measure);
    viewport.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => {
      viewport.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [embedded, measure, node, viewport]);

  useLayoutEffect(() => {
    if (!embedded || !node || !viewport) return;
    const group = containers.get(viewport);
    group?.schedule();
  });

  // Before the first measurement, render roughly one screen instead of nothing.
  const height = view.height || fallbackHeight;
  if (prefix) {
    const startIndex = lastAtOrBefore(prefix, view.top);
    const endIndex = firstAtOrAfter(prefix, view.top + height);
    const start = Math.max(0, startIndex - extra);
    const end = Math.min(count, endIndex + extra);
    return {
      viewportRef,
      viewport,
      start,
      end,
      before: prefix[start] ?? 0,
      after: (prefix[count] ?? 0) - (prefix[end] ?? 0),
      offsetAt: index => prefix[index],
    };
  }

  const start = Math.min(count, Math.max(0, Math.floor(view.top / rowHeight) - extra));
  const end = embedded && !view.ready ? 0 : Math.min(count, Math.max(0, Math.ceil((view.top + height) / rowHeight) + extra));
  return {
    viewportRef,
    viewport,
    start,
    end,
    before: start * rowHeight,
    after: (count - end) * rowHeight,
    offsetAt: index => index * rowHeight,
  };
}

// All groups in the same scroll area share the listener and resize observer.
const containers = new WeakMap<HTMLElement, { listeners: Set<() => void>; schedule: () => void; disconnect: () => void }>();

function observeGroup(viewport: HTMLElement, measure: () => void) {
  let group = containers.get(viewport);
  if (!group) {
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach(listener => listener());
    const observer = new ResizeObserver(notify);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    viewport.addEventListener("scroll", notify, { passive: true });
    let frame: number | undefined;
    group = { listeners, schedule() {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        notify();
      });
    }, disconnect() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", notify);
      observer.disconnect();
    } };
    containers.set(viewport, group);
  }
  group.listeners.add(measure);
  measure();
  return () => {
    group.listeners.delete(measure);
    if (!group.listeners.size) {
      group.disconnect();
      containers.delete(viewport);
    }
  };
}

function prefixSums(heights: number[] | null) {
  if (!heights) return null;
  const sums = new Array<number>(heights.length + 1);
  sums[0] = 0;
  for (let index = 0; index < heights.length; index += 1) {
    sums[index + 1] = sums[index] + heights[index];
  }
  return sums;
}

/** Last index whose prefix is <= target. Prefix[0] is 0. */
function lastAtOrBefore(prefix: number[], target: number) {
  let lo = 0;
  let hi = prefix.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefix[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/** First index whose prefix is >= target. */
function firstAtOrAfter(prefix: number[], target: number) {
  let lo = 0;
  let hi = prefix.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefix[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
