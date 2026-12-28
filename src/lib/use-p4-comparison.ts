import { useEffect, useMemo, useState } from "react";
import { compareP4Text, type ComparisonJob } from "./compare-p4-text";
import { p4DisplayError } from "./p4-operation-preview";
import type { FileDiff } from "@/types/diff";
import type { TextPair } from "./diff-tools";

interface Preview {
  job: ComparisonJob;
  diff: FileDiff | null;
  error: string | null;
}

export function useP4Comparison(source: TextPair | undefined, ignoreWhitespace: boolean) {
  const { path, before, after } = source ?? {};
  const job = useMemo<ComparisonJob | null>(() =>
    path === undefined || before === undefined || after === undefined ? null :
      { source: { kind: "text", path, before, after }, ignoreWhitespace },
  [path, before, after, ignoreWhitespace]);
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    void compareP4Text(job.source, job.ignoreWhitespace, signal).then(
      diff => { if (!signal.aborted) setPreview({ job, diff, error: null }); },
      error => { if (!signal.aborted) setPreview({ job, diff: null, error: p4DisplayError(error) }); },
    );
    return () => controller.abort();
  }, [job]);
  const current = preview?.job === job ? preview : null;
  return { diff: current?.diff, error: current?.error, loading: !!job && !current };
}
