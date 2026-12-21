import { useLayoutEffect, useRef, useState } from "react";

// Browser hit testing accounts for tabs, wide glyphs and soft wrapping.
// WebKit exposes the older Range API instead of caretPositionFromPoint.
function offsetAt(node: HTMLElement, x: number, y: number) {
  const doc = node.ownerDocument;
  const caret = doc.caretPositionFromPoint?.(x, y);
  const range = caret ? undefined : doc.caretRangeFromPoint?.(x, y);
  const target = caret?.offsetNode ?? range?.startContainer;
  if (!target || !node.contains(target)) return null;
  const prefix = doc.createRange();
  prefix.selectNodeContents(node);
  prefix.setEnd(target, caret?.offset ?? range!.startOffset);
  return prefix.toString().length;
}

/** Track only lines with dense search results. Leave the source text intact for selection. */
export function useVisibleText(viewport: HTMLElement | null, wrap: boolean, length: number) {
  const ref = useRef<HTMLSpanElement>(null);
  const [window, setWindow] = useState({ start: 0, end: 256 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !viewport) return;
    const measure = () => {
      const box = node.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      const top = Math.max(view.top, box.top), bottom = Math.min(view.bottom, box.bottom);
      const left = Math.max(view.left, box.left), right = Math.min(view.right, box.right);
      if (top >= bottom || left >= right) return;
      const fraction = (x: number, y: number) => wrap
        ? (y - box.top) / box.height
        : (x - box.left) / box.width;
      const first = offsetAt(node, left + 1, top + 1) ?? Math.floor(length * fraction(left, top));
      const last = offsetAt(node, right - 1, bottom - 1) ?? Math.ceil(length * fraction(right, bottom));
      const start = Math.max(0, Math.min(first, last) - 64);
      const end = Math.max(first, last) + 64;
      setWindow(old => old.start === start && old.end === end ? old : { start, end });
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    observer.observe(node);
    viewport.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.removeEventListener("scroll", schedule);
    };
  }, [viewport, wrap, length]);
  return { ref, ...window };
}
