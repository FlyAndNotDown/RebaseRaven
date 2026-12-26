import { useState } from "react";
import { createExclusiveAction } from "@/lib/async-scope";

export function useDialogSave(onDone: () => void) {
  const [mutation] = useState(createExclusiveAction);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  function save(action: () => Promise<boolean>) {
    void mutation.run(async () => {
      setBusy(true);
      setFailed(false);
      try {
        if (await action()) onDone();
        else setFailed(true);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    });
  }
  return { mutation, busy, failed, setFailed, save };
}
