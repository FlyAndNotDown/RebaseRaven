import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { ChangeBadge } from "@/components/p4/change-badge";
import { P4FilePicker } from "@/components/p4/p4-file-picker";
import type { P4File, P4SubmitSelection } from "@/types/p4";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "react-i18next";

export type ChangeDialogRequest = { id: string; description: string; mode: "edit" | "submit" | "submitShelf" };

export function P4ChangeDialog({
  request,
  onManageShelf,
  busy,
  onConfirm,
  onClose,
  onCloseAutoFocus,
  renderPreview,
  ...change
}: {
  request: ChangeDialogRequest;
  openedCount: number;
  renderPreview?: (path: string) => ReactNode;
  source?: { files: P4File[]; stream: boolean } | null;
  loadFailure?: ReactNode;
  openedStream?: boolean;
  shelved?: boolean;
  conflict?: boolean;
  onManageShelf?: () => void;
  available: boolean;
  busy: boolean;
  onConfirm: (description: string, selection?: P4SubmitSelection) => Promise<boolean>;
  onClose: () => void;
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const [description, setDescription] = useState(request.description);
  // A pending refresh can remove the submitted change before the request finishes.
  const [inFlight, setInFlight] = useState<typeof change | null>(null);
  const working = inFlight !== null;
  const { openedCount, openedStream, shelved, conflict, available, source, loadFailure } = inFlight ?? change;
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const submitting = request.mode !== "edit";
  const submittingShelf = request.mode === "submitShelf";
  const blocked = busy || working;
  // Freeze the reviewed files when the list first loads. Refreshes must never add files to a submit.
  const [review, setReview] = useState(source);
  const [previewPath, setPreviewPath] = useState<string>();
  const [picked, setPicked] = useState(() => new Set(source?.files.map(file => file.depotPath)));
  if (!review && source) {
    setReview(source);
    setPicked(new Set(source.files.map(file => file.depotPath)));
  }
  const partialShelf = submittingShelf && review && picked.size > 0 && picked.size < review.files.length;
  const ready = review === undefined || (review && (picked.size > 0 || (!review.files.length && review.stream)));
  const hasOpened = openedCount > 0 || openedStream;
  const compatible = submittingShelf ? shelved && !hasOpened : hasOpened && !shelved;
  const canConfirm = available && ready && (!submitting || compatible) && !!description.trim();

  async function confirm() {
    if (blocked || running.current || !canConfirm) return;
    running.current = true;
    setInFlight(change);
    setFailed(false);
    try {
      const accepted = review
        ? await onConfirm(description, {
          files: review.files.filter(file => picked.has(file.depotPath))
            .map(({ depotPath, action, rev, digest, fileSize }) => ({ depotPath, action, rev, digest, fileSize })),
          total: review.files.length, stream: review.stream,
        })
        : await onConfirm(description);
      if (accepted) onClose();
      else setFailed(true);
    } finally {
      running.current = false;
      setInFlight(null);
    }
  }

  const badge = <ChangeBadge id={request.id} opened={hasOpened} shelved={shelved} conflict={conflict} />;
  function descriptionHint() {
    if (!submitting) return request.id === "default" ? "p4.changeDialog.defaultDescription" : "p4.changeDialog.editDescription";
    if (!submittingShelf) return openedStream ? "p4.streamWork.submitHint" : "p4.changeDialog.submitDescription";
    if (partialShelf) return "p4.changeDialog.partialShelf";
    return review?.stream ? "p4.changeDialog.shelfStream" : "p4.changeDialog.submitShelfDescription";
  }

  const previewFile = renderPreview && review?.files.length
    ? previewPath ?? review.files[0].depotPath
    : undefined;

  return (
    <Dialog open onOpenChange={(open) => !open && !running.current && onClose()}>
      <DialogContent className={previewFile ? "max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-5xl" : "max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg"} showCloseButton={!working} onCloseAutoFocus={onCloseAutoFocus}>
        <form className="grid min-w-0 grid-cols-1 gap-4" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-7">
              {t(submittingShelf ? "p4.submitShelf" : submitting ? "p4.changeDialog.submitTitle" : "p4.changeDialog.editTitle")}
              {review !== undefined && badge}
            </DialogTitle>
            <DialogDescription aria-live="polite">{t(descriptionHint())}</DialogDescription>
          </DialogHeader>
          {review === undefined && <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {badge}
            <span>{t("p4.changeDialog.openedFiles", { count: openedCount })}{openedStream ? ` · ${t("p4.streamWork.title")}` : ""}</span>
          </div>}
          <div className="grid gap-2">
            <label htmlFor={descriptionId} className="text-sm font-medium">{t("p4.description")}</label>
            <Textarea
              id={descriptionId}
              autoFocus
              className={review !== undefined ? "min-h-24 max-h-48" : "min-h-32 max-h-64"}
              value={description}
              disabled={blocked}
              onChange={(event) => { setDescription(event.target.value); setFailed(false); }}
            />
          </div>
          {review === null && available && (loadFailure ?? <p role="status" className="text-sm text-muted-foreground">{t("p4.loading")}</p>)}
          {review && review.files.length > 0 && (
            <div className={previewFile ? "grid min-w-0 gap-3 sm:grid-cols-[18rem_minmax(0,1fr)]" : undefined}>
              <P4FilePicker files={review.files} picked={picked} disabled={blocked}
                previewPath={previewFile} onPreview={renderPreview ? setPreviewPath : undefined}
                onChange={paths => { setPicked(paths); setFailed(false); }} />
              {previewFile && <div className="relative h-[40vh] min-w-0 overflow-hidden rounded-md border">
                {renderPreview?.(previewFile)}
              </div>}
            </div>
          )}
          {submitting && !submittingShelf && shelved ? <div className="grid gap-2"><p role="alert" className="text-xs text-muted-foreground">{t("p4.changeDialog.shelvedSubmit")}</p>{onManageShelf ? <Button variant="outline" size="sm" className="justify-self-start" disabled={blocked} onClick={onManageShelf}>{t("p4.deleteShelf")}</Button> : null}</div> : null}
          {submittingShelf && hasOpened ? <p role="alert" className="text-xs text-muted-foreground">{t("p4.changeDialog.submitShelfOpened")}</p> : null}
          {!available ? <p role="alert" className="text-sm text-destructive">{t("p4.changeDialog.unavailable")}</p> : null}
          {failed && available ? <p role="alert" className="text-sm text-destructive">{t("p4.changeDialog.failed")}</p> : null}
          <DialogFooter>
            <Button variant="outline" disabled={working} onClick={onClose}>{t("p4.cancel")}</Button>
            <Button type="submit" disabled={blocked || !canConfirm}>
              {working ? <Loader2Icon className="animate-spin" /> : null}
              {t(working ? submitting ? "p4.submitting" : "p4.savingChangelist" : submittingShelf ? "p4.submitShelf" : submitting ? "p4.submitChangelist" : "p4.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
