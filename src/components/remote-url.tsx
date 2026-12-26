import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { errorMessage, gitApi } from "@/lib/git";
import { useDialogSave } from "./use-dialog-save";

type Probe = { heads: number } | { error: string } | null;

export function RemoteProbeFeedback({ probe }: { probe: Probe }) {
  const { t } = useTranslation();
  if (!probe) return null;
  return "error" in probe
    ? <p role="alert" className="text-xs text-destructive">{probe.error}</p>
    : <p role="status" className="text-xs text-muted-foreground">{t("git.remote.reachable", { count: probe.heads })}</p>;
}

/** Test and save share a synchronous lock, but closing only cancels the read. */
export function useRemoteUrl(
  repoPath: string, initialUrl: string, onOpenChange: (open: boolean) => void, open = true,
) {
  const [url, setDraft] = useState(initialUrl);
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<Probe>(null);
  const lifetime = useRef<AbortController | null>(null);
  const next = url.trim();
  const { mutation, busy, failed, setFailed, save } = useDialogSave(() => onOpenChange(false));

  useLayoutEffect(() => {
    if (!open) return;
    const owner = new AbortController();
    lifetime.current = owner;
    return () => owner.abort();
  }, [open, repoPath]);

  function setUrl(value: string) {
    setDraft(value);
    setProbe(null);
    setFailed(false);
  }

  function test() {
    const signal = lifetime.current?.signal;
    if (!repoPath || !next || !signal || signal.aborted) return;
    return mutation.run(async () => {
      setTesting(true);
      setProbe(null);
      try {
        const result = await gitApi.probeRemoteUrl(repoPath, next, signal);
        if (!signal.aborted) setProbe(result);
      } catch (error) {
        if (!signal.aborted) setProbe({ error: errorMessage(error) });
      } finally {
        setTesting(false);
      }
    });
  }

  return { url, setUrl, next, busy, failed, save, testing, test, probe, canDismiss: () => !mutation.busy || testing };
}
