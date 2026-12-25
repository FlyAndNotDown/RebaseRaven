import { useEffect, useState } from "react";
import type { FileDiff } from "@/types/diff";

type Load = (signal: AbortSignal) => Promise<FileDiff | null>;
type Result =
  | { status: "ready"; diff: FileDiff | null }
  | { status: "error"; error: unknown };

/** Memoize load with all inputs that identify a revision and its display options. */
export function useDiffRequest(load: Load | null) {
  const [attempt, setAttempt] = useState(0);
  const [completed, setCompleted] = useState<{ load: Load; attempt: number; result: Result } | null>(null);
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    function finish(result: Result) {
      if (!controller.signal.aborted && load) setCompleted({ load, attempt, result });
    }
    void load(controller.signal).then(
      diff => finish({ status: "ready", diff }),
      error => finish({ status: "error", error }),
    );
    return () => controller.abort();
  }, [attempt, load]);

  const result = completed?.load === load && completed.attempt === attempt ? completed.result : null;
  return {
    result,
    loading: load !== null && result === null,
    retry: () => setAttempt(value => value + 1),
  };
}
