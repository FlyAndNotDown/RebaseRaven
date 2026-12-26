import { diffArrays } from "diff";
import type { DiffLine, FileDiff } from "@/types/diff";
import { isChange } from "./diff-select";

export function changeStarts(lines: DiffLine[]) {
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (isChange(lines[i]) && !isChange(lines[i - 1])) starts.push(i);
  }
  return starts;
}

function converted(left: DiffLine, right: DiffLine) {
  return left.content === right.content && left.crlf !== undefined && right.crlf !== undefined && left.crlf !== right.crlf;
}

function* conversions(before: DiffLine[], after: DiffLine[]): Generator<[number, number]> {
  if (!after.length) return;
  const parts = diffArrays(before, after, { maxEditLength: 128, comparator: converted });
  if (parts) {
    let old = 0, next = 0;
    for (const part of parts) {
      if (part.removed) old += part.count;
      else if (part.added) next += part.count;
      else for (let j = 0; j < part.count; j++) yield [old++, next++];
    }
    return;
  }

  // Above the edit budget, align exact matches in linear time. Only unique
  // lines may shift the alignment. Leave ambiguous replacements as edits.
  const unique = new Map<string, number>();
  after.forEach(({ content }, i) => unique.set(content, unique.has(content) ? -1 : i));
  let next = 0, offset = 0;
  for (let old = 0; old < before.length && next < after.length; old++) {
    const left = before[old];
    const aligned = old + offset;
    const right = aligned < after.length && converted(left, after[aligned])
      ? aligned : unique.get(left.content) ?? -1;
    if (right < next || !converted(left, after[right])) continue;
    yield [old, right];
    next = right + 1;
    offset = right - old;
  }
}

// Compare only adjacent delete/add runs within a hunk. Never infer a conversion
// from a missing final newline, an incomplete patch, or different indentation.
export function lineEndingPreview(diff: FileDiff) {
  const { lines } = diff;
  if (diff.binary || diff.truncated || !lines.some(line => line.crlf) ||
      !lines.some(line => line.crlf === false)) return null;

  const filtered: DiffLine[] = [];
  let toLF = false;
  let toCRLF = false;
  for (let i = 0; i < lines.length;) {
    if (lines[i].kind !== "delete") {
      filtered.push(lines[i++]);
      continue;
    }
    const start = i;
    while (lines[i]?.kind === "delete") i++;
    const middle = i;
    while (lines[i]?.kind === "add") i++;
    const before = lines.slice(start, middle);
    const after = lines.slice(middle, i);
    let old = 0, next = 0;
    for (const [leftIndex, rightIndex] of conversions(before, after)) {
      while (old < leftIndex) filtered.push(before[old++]);
      while (next < rightIndex) filtered.push(after[next++]);
      const left = before[old++];
      const right = after[next++];
      if (right.crlf) toCRLF = true;
      else toLF = true;
      filtered.push({ kind: "context", content: left.content, oldLineno: left.oldLineno, newLineno: right.newLineno });
    }
    while (old < before.length) filtered.push(before[old++]);
    while (next < after.length) filtered.push(after[next++]);
  }
  if (!toLF && !toCRLF) return null;
  const direction = toLF && toCRLF ? "CRLF ↔ LF" : toLF ? "CRLF → LF" : "LF → CRLF";
  // Remove entire hunks that only contained a conversion.
  const visible: DiffLine[] = [];
  for (let start = 0; start < filtered.length;) {
    let end = start + 1;
    while (end < filtered.length && filtered[end].kind !== "hunk") end++;
    const hunk = filtered.slice(start, end);
    if (hunk.some(isChange)) visible.push(...hunk);
    start = end;
  }
  return { direction, diff: { ...diff, fingerprint: undefined, lines: visible } };
}
