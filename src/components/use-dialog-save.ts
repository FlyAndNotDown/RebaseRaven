import { useLayoutEffect, useRef, useState } from "react";
import { createExclusiveAction } from "@/lib/async-scope";

/** Closing a form cancels reads. Writes finish in their original repository,
 * but only the initiating form can be dismissed or show their errors. */
export function useDialogSave(onDone: () => void, owner: unknown) {
  const lifetime = useRef<AbortController | null>(null);
  const [mutation] = useState(createExclusiveAction);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    if (owner === null) return;
    const active = new AbortController();
    lifetime.current = active;
    return () => active.abort();
  }, [owner]);

  function run(action: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (signal && !signal.aborted) return mutation.run(() => action(signal));
  }

  function dismiss() {
    if (!mutation.busy) onDone();
  }

  function save(action: () => Promise<boolean>) {
    void run(async signal => {
      setBusy(true);
      setFailed(false);
      try {
        const ok = await action();
        if (signal.aborted) return;
        if (ok) onDone();
        else setFailed(true);
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        setBusy(false);
      }
    });
  }
  return { mutation, busy, failed, setFailed, save, dismiss, run };
}
