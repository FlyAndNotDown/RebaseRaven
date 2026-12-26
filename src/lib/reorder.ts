export type Placement = "before" | "after";

/** Move an item relative to a target in the original list, preserving identity for no-op drops. */
export function moveRelative<T>(items: T[], from: number, target: number, place: Placement): T[] {
  if (from === target || from < 0 || target < 0 || from >= items.length || target >= items.length) return items;
  let insert = target;
  if (from < target) insert -= 1;
  if (place === "after") insert += 1;
  if (insert === from) return items;
  const next = items.slice();
  next.splice(from, 1);
  next.splice(insert, 0, items[from]);
  return next;
}
