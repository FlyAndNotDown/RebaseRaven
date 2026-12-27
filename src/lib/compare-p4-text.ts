import { p4ComparisonDiff, type P4Comparison } from "./p4-comparison";
import { runWorkerTask } from "./worker-task";

export interface ComparisonJob {
  source: Extract<P4Comparison, { kind: "text" }>;
  ignoreWhitespace: boolean;
}

export async function compareP4Text(source: P4Comparison, ignoreWhitespace: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (source.kind === "diff") return source.diff;
  if (source.before.length + source.after.length < 2048) return p4ComparisonDiff(source, ignoreWhitespace);
  return runWorkerTask(
    () => new Worker(new URL("./p4-comparison-worker.ts", import.meta.url), { type: "module" }),
    { source, ignoreWhitespace },
    job => p4ComparisonDiff(job.source, job.ignoreWhitespace),
    signal,
  );
}
