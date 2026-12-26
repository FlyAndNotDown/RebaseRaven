import { diffArrays } from "diff";
import type { DiffLine, FileDiff } from "@/types/diff";
import { changeRun, isChange } from "./diff-select";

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
  function pushConversion(left: DiffLine, right: DiffLine) {
    if (right.crlf) toCRLF = true;
    else toLF = true;
    filtered.push({ kind: "context", content: left.content, oldLineno: left.oldLineno, newLineno: right.newLineno });
  }
  for (let i = 0; i < lines.length;) {
    if (lines[i].kind !== "delete") {
      filtered.push(lines[i++]);
      continue;
    }
    const { deleteEnd, addEnd } = changeRun(lines, i);
    // A deletion alone or a single replacement needs no sequence alignment.
    if (deleteEnd === addEnd || addEnd === i + 2) {
      if (deleteEnd < addEnd && converted(lines[i], lines[deleteEnd])) {
        pushConversion(lines[i], lines[deleteEnd]);
        i = addEnd;
      } else {
        while (i < addEnd) filtered.push(lines[i++]);
      }
      continue;
    }
    const before = lines.slice(i, deleteEnd);
    const after = lines.slice(deleteEnd, addEnd);
    i = addEnd;
    if (before.length === after.length && before.every((left, index) => converted(left, after[index]))) {
      for (let j = 0; j < before.length; j++) pushConversion(before[j], after[j]);
      continue;
    }
    let old = 0, next = 0;
    for (const [leftIndex, rightIndex] of conversions(before, after)) {
      while (old < leftIndex) filtered.push(before[old++]);
      while (next < rightIndex) filtered.push(after[next++]);
      pushConversion(before[old++], after[next++]);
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
