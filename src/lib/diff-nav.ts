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

/** The last block whose top has reached the reading line near the top of the viewport. */
export function blockAtScroll(tops: number[], scrollTop: number, readingLine: number): number {
  let current = -1;
  for (let index = 0; index < tops.length && tops[index] <= scrollTop + readingLine + 1; index += 1) current = index;
  return current;
}

/** Where to scroll so a block sits at the reading line; the end of the scroll range may cut it short. */
export function jumpTop(blockTop: number, readingLine: number, maxScroll: number): number {
  return Math.max(0, Math.min(blockTop - readingLine, maxScroll));
}

/** The block to move to, or null when already at the first or last one. */
export function stepBlock(current: number, delta: number, count: number): number | null {
  const target = delta > 0 ? current + 1 : current <= 0 ? -1 : current - 1;
  return target >= 0 && target < count ? target : null;
}
