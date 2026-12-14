import { structuredPatch } from "diff";
import { defaultDiffOptions } from "@/lib/prefs";
import type { DiffOptions, FileDiff } from "@/types/diff";

export type P4Comparison = { kind: "diff"; diff: FileDiff } | { kind: "text"; path: string; before: string; after: string };

/** Workspace comparisons also work when the base revision used an older depot name. */
export function p4ComparisonDiff(result: P4Comparison, options: DiffOptions = defaultDiffOptions): FileDiff {
  if (result.kind === "diff") return result.diff;
  const strip = (line: string) => options.whitespace === "eol" ? line.replace(/\r+(\n?)$/, "$1") : line.replace(/[\t\v\f\r ]/g, "");
  const patchOptions = { context: options.fullContext ? 1e9 : 3, timeout: 500,
    comparator: options.whitespace === "none" ? undefined : (a: string, b: string) => strip(a) === strip(b),
  };
  const patch = structuredPatch("before", "after", result.before, result.after, "", "", patchOptions);
  if (!patch) throw new Error("The text comparison is too complex to preview.");
  const lines: FileDiff["lines"] = [];
  let truncated = false;
  outer: for (const hunk of patch.hunks) {
    lines.push({ kind: "hunk", content: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, oldLineno: null, newLineno: null });
    let oldLine = hunk.oldStart, newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (lines.length >= 4000) { truncated = true; break outer; }
      if (line.startsWith("\\")) { lines.push({ kind: "meta", content: line, oldLineno: null, newLineno: null }); continue; }
      const mark = line[0], kind = mark === "+" ? "add" : mark === "-" ? "delete" : "context";
      lines.push({ kind, content: line.slice(1), oldLineno: kind === "add" ? null : oldLine++, newLineno: kind === "delete" ? null : newLine++ });
    }
  }
  return { path: result.path, oldPath: null, binary: false, truncated, lines };
}
