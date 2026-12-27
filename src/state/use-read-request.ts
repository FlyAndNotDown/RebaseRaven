import { useEffect, useState } from "react";

type Load<T> = (signal: AbortSignal) => Promise<T>;
type Result<T> =
  | { status: "ready"; value: T }
  | { status: "error"; error: unknown };

/** Memoize load with every input that identifies the result. A delay debounces reads, never invalidation. */
export function useReadRequest<T>(load: Load<T> | null, delay = 0) {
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
    if (delay <= 0) {
      void read();
      return () => controller.abort();
    }
    const timer = window.setTimeout(() => void read(), delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, delay, load]);

  const result = completed?.load === load && completed.attempt === attempt ? completed.result : null;
  return {
    result,
    loading: load !== null && result === null,
    retry: () => setAttempt(value => value + 1),
  };
}
