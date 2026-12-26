import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Placement } from "./reorder";
import { trackPointer } from "./track-pointer";

type Axis = "horizontal" | "vertical";

function dropTarget(list: HTMLElement, attribute: string, axis: Axis, position: number) {
  let last: string | null = null;
  for (const node of list.querySelectorAll(`[${attribute}]`)) {
    const id = node.getAttribute(attribute);
    if (!id) continue;
    const rect = node.getBoundingClientRect();
    const midpoint = axis === "horizontal" ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
    if (position < midpoint) return { id, place: "before" } as const;
    last = id;
  }
  return last ? { id: last, place: "after" } as const : null;
}

export function useReorderDrag<Id extends string>({
  axis,
  attribute,
  onMove,
  onEnd,
}: {
  axis: Axis;
  attribute: `data-${string}`;
  onMove: (from: Id, to: Id, place: Placement) => void;
  onEnd?: (cancelled: boolean) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const stop = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState<Id | null>(null);
  const callbacks = useRef({ onMove, onEnd });
  useLayoutEffect(() => {
    callbacks.current = { onMove, onEnd };
  });
  useLayoutEffect(() => () => stop.current?.(), []);

  function beginDrag(id: Id, event: PointerEvent) {
    if (event.button !== 0 || stop.current) return false;
    const coord = axis === "horizontal" ? "clientX" : "clientY";
    const start = event[coord];
    let active = false;
    stop.current = trackPointer(event.pointerId, (move) => {
      const list = listRef.current;
      if (!list) return;
      const position = move[coord];
      if (!active) {
        if (Math.abs(position - start) < 6) return;
        active = true;
        setDragging(id);
      }
      const target = dropTarget(list, attribute, axis, position);
      if (target && target.id !== id) callbacks.current.onMove(id, target.id as Id, target.place);
    }, (release) => {
      stop.current = null;
      if (!active) return;
      setDragging(null);
      callbacks.current.onEnd?.(release === null);
    });
    return true;
  }

  return { listRef, dragging, beginDrag };
}
