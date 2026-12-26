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
    // Keep complex replacements intact instead of blocking the UI.
    const parts = after.length && diffArrays(before, after, {
      maxEditLength: 128,
      comparator: (a, b) => a.content === b.content && a.crlf !== undefined && b.crlf !== undefined && a.crlf !== b.crlf,
    });
    if (!parts) {
      filtered.push(...before, ...after);
      continue;
    }
    let old = 0, next = 0;
    for (const part of parts) {
      if (part.removed || part.added) {
        filtered.push(...part.value);
        if (part.removed) old += part.count;
        else next += part.count;
        continue;
      }
      for (let j = 0; j < part.count; j++) {
        const left = before[old++];
        const right = after[next++];
        if (right.crlf) toCRLF = true;
        else toLF = true;
        filtered.push({ kind: "context", content: left.content, oldLineno: left.oldLineno, newLineno: right.newLineno });
      }
    }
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
