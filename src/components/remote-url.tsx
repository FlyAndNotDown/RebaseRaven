import { useState } from "react";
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
  const next = url.trim();
  const { busy, failed, setFailed, save, run, dismiss } = useDialogSave(
    () => onOpenChange(false), open ? repoPath : null,
  );

  function setUrl(value: string) {
    setDraft(value);
    setProbe(null);
    setFailed(false);
  }

  function test() {
    if (!repoPath || !next) return;
    return run(async signal => {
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

  function close() {
    if (testing) onOpenChange(false);
    else dismiss();
  }

  return { url, setUrl, next, busy, failed, save, testing, test, probe, dismiss: close };
}
