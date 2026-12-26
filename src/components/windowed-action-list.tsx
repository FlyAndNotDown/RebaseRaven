import type { ReactNode } from "react";
import { useWindowedRows } from "@/lib/use-windowed-rows";

/** Keep the first and last actions mounted so Tab can enter from either direction. */
export function WindowedActionList<T>({ items, renderItem, rowHeight, fallbackHeight, className, children }: {
  items: readonly T[];
  renderItem: (item: T) => ReactNode;
  rowHeight: number;
  fallbackHeight: number;
  className: string;
  children?: ReactNode;
}) {
  const { viewportRef, start, end } = useWindowedRows(items.length, rowHeight, 6, fallbackHeight);
  const last = items.length - 1;
  const from = Math.max(1, Math.min(start, last));
  const to = Math.max(from, Math.min(end, last));

  return <div ref={viewportRef} className={className}>
    {items.length > 0 && renderItem(items[0])}
    {from > 1 && <div aria-hidden className="transition-none" style={{ height: (from - 1) * rowHeight }} />}
    {items.slice(from, to).map(renderItem)}
    {last > to && <div aria-hidden className="transition-none" style={{ height: (last - to) * rowHeight }} />}
    {last > 0 && renderItem(items[last])}
    {children}
  </div>;
}
