import { useEffect, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { FileStatusIcon } from "@/components/p4/file-status-icon";
import { P4Diff } from "@/components/p4/p4-diff";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import { depotBase, p4ActionStatus, p4Api } from "@/lib/p4";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { diffOptions } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { useWorkspaceSelect } from "@/state/workspace-context";
import { useP4Pick } from "@/state/p4-context";
import type { P4OpenedDiff } from "@/types/p4";

export type SubmitFile = { path: string; action: string };

/** Lists the files about to be submitted, with the difference of the one being looked at. */
export function P4SubmitFilesDialog({
  files,
  busy,
  onConfirm,
  onClose,
}: {
  files: SubmitFile[];
  busy: boolean;
  onConfirm: (description: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { connection } = useP4Pick(["connection"]);
  const prefs = useWorkspaceSelect((state) => state.prefs);
  const options = diffOptions(prefs);
  const [description, setDescription] = useState("");
  const [working, setWorking] = useState(false);
  const [previewPath, setPreviewPath] = useState(files[0]?.path ?? "");
  const [result, setResult] = useState<{ key: string; diff: P4OpenedDiff | null; error: string | null } | null>(null);
  const running = useRef(false);
  const blocked = busy || working;

  // The answer only counts for the file and options it was asked for.
  const key = `${previewPath}
${options.whitespace}
${options.fullContext}`;
  useEffect(() => {
    if (!connection || !previewPath) return;
    let current = true;
    p4Api.openedDiff(connection, previewPath, options)
      .then((diff) => { if (current) setResult({ key, diff, error: null }); })
      .catch((caught) => { if (current) setResult({ key, diff: null, error: p4DisplayError(caught) }); });
    return () => { current = false; };
  }, [connection, previewPath, options, key]);
  const answer = result?.key === key ? result : null;
  const loading = answer === null;
  const diff = answer?.diff ?? null;
  const error = answer?.error ?? null;

  async function confirm() {
    if (blocked || running.current || !description.trim()) return;
    running.current = true;
    setWorking(true);
    try {
      if (await onConfirm(description.trim())) onClose();
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !blocked) onClose(); }}>
      <DialogContent className="flex h-[80vh] max-h-[44rem] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{t("p4.submitSelectedFiles")}</DialogTitle>
          <DialogDescription>{t("p4.submitsTheseFilesInANewChangelist")}</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-[18rem_minmax(0,1fr)]">
          <div className="flex min-h-0 flex-col gap-2">
            <Textarea
              value={description}
              disabled={blocked}
              autoFocus
              placeholder={t("p4.description")}
              onChange={(event) => setDescription(event.target.value)}
            />
            <div className="text-xs text-muted-foreground">{t("p4.filesToSubmit", { count: files.length })}</div>
            <ul className="min-h-0 flex-1 overflow-y-auto rounded-md border p-1" aria-label={t("p4.filesToSubmit", { count: files.length })}>
              {files.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    title={file.path}
                    aria-current={file.path === previewPath}
                    className={cn("flex h-7 w-full items-center gap-2 rounded px-2 text-left text-xs hover:bg-muted/70", file.path === previewPath && "bg-muted")}
                    onClick={() => setPreviewPath(file.path)}
                  >
                    <FileStatusIcon status={p4ActionStatus(file.action)} />
                    <span className="min-w-0 flex-1 truncate font-mono">{depotBase(file.path)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="relative min-h-0 overflow-hidden rounded-md border">
            {error ? (
              <p role="alert" className="p-3 text-sm text-destructive">{t("p4.couldNotLoadTheDiff")} {error}</p>
            ) : (
              <P4Diff
                diff={diff}
                loading={loading}
                fileSource={{ kind: "opened", path: previewPath }}
                empty={t("p4.noDifferencesInThisFile")}
              />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={blocked} onClick={onClose}>{t("p4.cancel")}</Button>
          <Button type="button" disabled={blocked || !description.trim()} onClick={() => void confirm()}>
            {blocked ? <Loader2Icon className="animate-spin" /> : null}
            {blocked ? t("p4.submitting") : t("p4.submitChangelist")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
