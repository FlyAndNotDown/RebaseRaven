import { useEffect, useState } from "react";

type Load<T> = (signal: AbortSignal) => Promise<T>;
type Result<T> =
  | { status: "ready"; value: T }
  | { status: "error"; error: unknown };

/** Memoize load with all inputs that identify a revision and its display options. */
export function useReadRequest<T>(load: Load<T> | null) {
  const [attempt, setAttempt] = useState(0);
  const [completed, setCompleted] = useState<{ load: Load<T>; attempt: number; result: Result<T> } | null>(null);
  // Closing a reader releases its payload even if the same callback is used again.
  if (completed && (completed.load !== load || completed.attempt !== attempt)) setCompleted(null);
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    const read = async () => {
      let result: Result<T>;
      try {
        result = { status: "ready", value: await load(controller.signal) };
      } catch (error) {
        result = { status: "error", error };
      }
      if (!controller.signal.aborted) setCompleted({ load, attempt, result });
    };
    void read();
    return () => controller.abort();
  }, [attempt, load]);

  const result = completed?.load === load && completed.attempt === attempt ? completed.result : null;
  return {
    result,
    loading: load !== null && result === null,
    retry: () => setAttempt(value => value + 1),
  };
}
