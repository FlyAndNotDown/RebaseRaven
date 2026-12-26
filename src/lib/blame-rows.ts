import { formatAbsoluteTime, formatBlameWhen } from "@/lib/format";
import type { BlameHunk } from "@/types/git";

/** Recent commits stay solid. Years-old lines fade back. */
function blameHeat(timestamp: number): number {
  const days = Math.max(0, (Date.now() - timestamp * 1000) / 86_400_000);
  if (days <= 14) return 1;
  if (days <= 90) return 0.78;
  if (days <= 365) return 0.55;
  if (days <= 365 * 4) return 0.4;
  return 0.32;
}

export interface BlameRow {
  text: string;
  hunk: BlameHunk | null;
  label: boolean;
  dirty: boolean;
  /** Absolute first line of the run, also when it starts above the viewport. */
  block: number;
  heat: number;
  tip: string | undefined;
  when: string | null;
}

function firstHunkAfter(hunks: BlameHunk[], line: number) {
  let low = 0;
  let high = hunks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const hunk = hunks[mid];
    if (hunk.start + hunk.count <= line) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The native parser merges adjacent lines from the same commit. Gaps are
 * uncommitted runs only after a successful blame, including an empty one. */
export function blameRows(
  lines: string[],
  hunks: BlameHunk[] | null,
  loading: boolean,
  start: number,
  end: number,
): BlameRow[] {
  const rows: BlameRow[] = [];
  let cursor = hunks ? firstHunkAfter(hunks, start) : 0;
  const previous = hunks?.[cursor - 1];
  let gapStart = previous ? previous.start + previous.count : 0;
  for (let index = start; index < end;) {
    const next = hunks?.[cursor];
    const hunk = next && next.start <= index ? next : null;
    const block = hunk?.start ?? gapStart;
    const until = hunk ? hunk.start + hunk.count : next?.start ?? end;
    const dirty = !loading && hunks !== null && !hunk;
    const heat = hunk ? blameHeat(hunk.time) : 0;
    const when = hunk ? formatBlameWhen(hunk.time) : null;
    const tip = hunk ? `${hunk.author}\n${formatAbsoluteTime(hunk.time)}\n${hunk.commitId.slice(0, 7)}` : undefined;
    while (index < until && index < end) {
      const label = index === block && (hunk !== null || dirty);
      rows.push({ text: lines[index], hunk, label, dirty, block, heat, tip, when });
      index++;
    }
    if (hunk) {
      gapStart = until;
      cursor++;
    }
  }
  return rows;
}
