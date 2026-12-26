import { structuredPatch } from "diff";
import type { FileDiff } from "@/types/diff";

export type P4Comparison = { kind: "diff"; diff: FileDiff } | { kind: "text"; path: string; before: string; after: string };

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
  const patch = structuredPatch("before", "after", result.before, result.after, "", "", options);
  if (!patch) throw new Error("The text comparison is too complex to preview.");
  const lines: FileDiff["lines"] = [];
  let truncated = false;
  outer: for (const hunk of patch.hunks) {
    lines.push({ kind: "hunk", content: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, oldLineno: null, newLineno: null });
    let oldLine = hunk.oldStart, newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (lines.length >= 4000) { truncated = true; break outer; }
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
