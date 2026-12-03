import { isChange } from "@/lib/diff-select";
import type { SplitRow } from "@/lib/diff-select";
import type { DiffLine } from "@/types/git";

/** The first line index of each run of added or deleted lines. */
export function changeBlocks(lines: DiffLine[]): number[] {
  const starts: number[] = [];
  lines.forEach((line, index) => {
    if (isChange(line) && !isChange(lines[index - 1])) starts.push(index);
  });
  return starts;
}

/** Maps line indices to rendered row indices; a side-by-side view merges lines into pair rows. */
export function blockRows(blocks: number[], pairs: SplitRow[] | null): number[] {
  if (!pairs) return blocks;
  const rowOfLine = new Map<number, number>();
  pairs.forEach((row, index) => {
    if (row.kind !== "pair") return;
    if (row.left !== null) rowOfLine.set(row.left, index);
    if (row.right !== null) rowOfLine.set(row.right, index);
  });
  return blocks.map((line) => rowOfLine.get(line) ?? 0);
}

/**
 * The block the view is on: the last one whose top has reached the reading line
 * near the top of the viewport. At the very end of the scroll range, the last
 * block that is on screen counts, since the view cannot scroll further.
 */
export function currentBlock(
  tops: number[],
  view: { scrollTop: number; height: number; atEnd: boolean },
  readingLine: number,
  rowHeight: number,
): number {
  let current = -1;
  for (let index = 0; index < tops.length; index += 1) {
    const reached = tops[index] <= view.scrollTop + readingLine + 1;
    const visibleAtEnd = view.atEnd && tops[index] <= view.scrollTop + view.height - rowHeight;
    if (reached || visibleAtEnd) current = index;
    else break;
  }
  return current;
}

/** The block to move to, or null when already at the first or last one. */
export function stepBlock(current: number, delta: number, count: number): number | null {
  const target = delta > 0 ? current + 1 : current <= 0 ? -1 : current - 1;
  return target >= 0 && target < count ? target : null;
}
