import type { DiffLine } from "@/types/diff";
import type { LineRef } from "@/types/git";

export function isChange(line: DiffLine | undefined) {
  return line?.kind === "add" || line?.kind === "delete";
}

/** Exclusive ends of adjacent removals and additions. Either side may be empty. */
export function changeRun(lines: readonly Pick<DiffLine, "kind">[], start: number) {
  let deleteEnd = start;
  while (deleteEnd < lines.length && lines[deleteEnd].kind === "delete") deleteEnd++;
  let addEnd = deleteEnd;
  while (addEnd < lines.length && lines[addEnd].kind === "add") addEnd++;
  return { deleteEnd, addEnd };
}

/** The changed line indices under each hunk header, keyed by the header's index. */
export function hunkChanges(lines: DiffLine[]): Map<number, number[]> {
  const hunks = new Map<number, number[]>();
  let current: number[] | null = null;
  lines.forEach((line, index) => {
    if (line.kind === "hunk") {
      current = [];
      hunks.set(index, current);
    } else if (current && isChange(line)) {
      current.push(index);
    }
  });
  return hunks;
}

/** Changed line indices from `from` to `to` inclusive, in either direction. */
export function changeRange(lines: DiffLine[], from: number, to: number): number[] {
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const picked: number[] = [];
  for (let index = start; index <= end; index += 1) {
    if (isChange(lines[index])) picked.push(index);
  }
  return picked;
}

export type SplitRow =
  | { kind: "hunk"; index: number }
  | { kind: "pair"; left: number | null; right: number | null };

/**
 * Rows for a side-by-side view: context on both sides, and each run of
 * removals paired line by line with the additions that follow it.
 */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.kind === "hunk") {
      rows.push({ kind: "hunk", index });
      index += 1;
      continue;
    }
    if (!isChange(line)) {
      rows.push({ kind: "pair", left: index, right: index });
      index += 1;
      continue;
    }
    const { deleteEnd, addEnd } = changeRun(lines, index);
    for (let left = index, right = deleteEnd; left < deleteEnd || right < addEnd; left++, right++) {
      rows.push({ kind: "pair", left: left < deleteEnd ? left : null, right: right < addEnd ? right : null });
    }
    index = addEnd;
  }
  return rows;
}

export function lineRefs(lines: DiffLine[], indices: Iterable<number>): LineRef[] {
  const refs: LineRef[] = [];
  for (const index of [...indices].sort((left, right) => left - right)) {
    const line = lines[index];
    if (line?.kind === "add" && line.newLineno != null) refs.push({ old: null, new: line.newLineno });
    if (line?.kind === "delete" && line.oldLineno != null) refs.push({ old: line.oldLineno, new: null });
  }
  return refs;
}
