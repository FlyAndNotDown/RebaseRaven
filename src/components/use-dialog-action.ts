import { useLayoutEffect, useRef, useState } from "react";

/** Reject repeat clicks synchronously and ignore results after a dialog or context change. */
export function useDialogAction<K extends string>(key: unknown, disabled: boolean) {
  const [busy, setBusy] = useState<K | null>(null);
  const running = useRef<K | null>(null);
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [key]);
  const blocked = disabled || busy !== null;

  async function run<T>(
    kind: K,
    task: (isCurrent: () => boolean) => Promise<T>,
    done: (value: T) => void,
    fail: (error: unknown) => void,
  ) {
    if (blocked || running.current !== null) return;
    const owner = generation.current;
    const isCurrent = () => owner === generation.current;
    running.current = kind;
    setBusy(kind);
    try {
      // Multi-step actions can check ownership before starting the next step.
      const result = await task(isCurrent);
      if (isCurrent()) done(result);
    } catch (error) {
      if (isCurrent()) fail(error);
    } finally {
      running.current = null;
      setBusy(null);
    }
  }

  return { busy, blocked, run, isRunning: (kind: K) => running.current === kind };
}
