import { useEffect, useState } from "react";
import { createLatestRequest } from "@/lib/async-scope";
import { errorMessage } from "@/lib/native-error";

type Load<T> = () => Promise<T>;

/** Memoize the loader with every input that identifies the native preview. */
export function useGitPreview<T>(load: Load<T> | null, delay = 0) {
  const [request] = useState(createLatestRequest);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: Load<T>; attempt: number; value: T | null; error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!load) return;
    const inspect = () => request.run(
      load,
      value => setResult({ load, attempt, value, error: null }),
      caught => setResult({ load, attempt, value: null, error: errorMessage(caught) }),
    );
    if (!delay) return inspect();
    let cancel: (() => void) | undefined;
    const timer = window.setTimeout(() => { cancel = inspect(); }, delay);
    return () => { window.clearTimeout(timer); cancel?.(); };
  }, [attempt, delay, load, request]);

  // A -> B -> A must wait for a fresh review, including during the debounce.
  const current = result?.load === load && result.attempt === attempt ? result : null;
  return {
    value: current?.value ?? null,
    error: current?.error ?? null,
    loading: load !== null && current === null,
    reload: () => setAttempt(previous => previous + 1),
  };
}
