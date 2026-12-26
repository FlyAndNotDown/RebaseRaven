import { structuredPatch } from "diff";
import type { FileDiff } from "@/types/diff";

export type P4Comparison = { kind: "diff"; diff: FileDiff } | { kind: "text"; path: string; before: string; after: string };

const MAX_DIFF_LINES = 4000;

function uniformLineCount(text: string, crlf: boolean) {
  let count = 0;
  for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", end + 1)) {
    if ((text[end - 1] === "\r") !== crlf) return 0;
    count++;
  }
  return count;
}

function* markedLines(text: string, mark: "-" | "+") {
  let start = 0;
  for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", start)) {
    yield mark + text.slice(start, end);
    start = end + 1;
  }
}

// The diff library includes the terminator in each token. With opposite
// uniform endings no two lines can match, so the exact patch is one replacement.
function conversionPatch(before: string, after: string) {
  if (!before.endsWith("\n") || !after.endsWith("\n")) return;
  const crlf = before.endsWith("\r\n");
  if (crlf === after.endsWith("\r\n")) return;
  const oldLines = uniformLineCount(before, crlf);
  const newLines = uniformLineCount(after, !crlf);
  if (!oldLines || !newLines) return;
  function* lines() {
    yield* markedLines(before, "-");
    yield* markedLines(after, "+");
  }
  return { hunks: [{ oldStart: 1, oldLines, newStart: 1, newLines, lines: lines() }] };
}

/** Workspace comparisons also work when the base revision used an older depot name. */
export function p4ComparisonDiff(result: P4Comparison, ignoreWhitespace = false): FileDiff {
  if (result.kind === "diff") return result.diff;
  // Myers revisits lines many times. Keep the cache local to this comparison.
  const normalized = new Map<string, string>();
  function clean(line: string) {
    let value = normalized.get(line);
    if (value === undefined) {
      value = line.replace(/[\t\v\f\r ]/g, "");
      normalized.set(line, value);
    }
    return value;
  }
  const options = { context: 3, timeout: 500,
    comparator: ignoreWhitespace ? (a: string, b: string) => a === b || clean(a) === clean(b) : undefined,
  };
  const patch = (ignoreWhitespace ? undefined : conversionPatch(result.before, result.after)) ??
    structuredPatch("before", "after", result.before, result.after, "", "", options);
  if (!patch) throw new Error("The text comparison is too complex to preview.");
  const lines: FileDiff["lines"] = [];
  let truncated = false;
  outer: for (const hunk of patch.hunks) {
    // Keep enough room for a header and at least one line from that hunk.
    if (lines.length + 2 > MAX_DIFF_LINES) { truncated = true; break; }
    lines.push({ kind: "hunk", content: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, oldLineno: null, newLineno: null });
    let oldLine = hunk.oldStart, newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (lines.length >= MAX_DIFF_LINES) { truncated = true; break outer; }
      if (line.startsWith("\\")) {
        delete lines[lines.length - 1].crlf;
        lines.push({ kind: "meta", content: line, oldLineno: null, newLineno: null });
        continue;
      }
      const mark = line[0], kind = mark === "+" ? "add" : mark === "-" ? "delete" : "context";
      const crlf = line.endsWith("\r");
      const ending = kind === "context" || ignoreWhitespace ? {} : { crlf };
      lines.push({ kind, ...ending, content: line.slice(1, crlf && !ignoreWhitespace ? -1 : undefined), oldLineno: kind === "add" ? null : oldLine++, newLineno: kind === "delete" ? null : newLine++ });
    }
  }
  return { path: result.path, oldPath: null, binary: false, truncated, lines };
}
