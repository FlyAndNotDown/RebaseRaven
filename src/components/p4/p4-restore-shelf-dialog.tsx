import { useDialogAction } from "../use-dialog-action";
import { useEffect, useMemo, useState } from "react";
import { ArchiveRestoreIcon, ArrowRightIcon, ChevronRightIcon, LoaderCircleIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { P4ChangeSelect, useP4ChangeTarget } from "@/components/p4/p4-change-select";
import { P4FilePicker } from "@/components/p4/p4-file-picker";
import { PathLabel } from "@/components/path-label";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useP4Pick } from "@/state/p4-context";
import type { P4Changelist, P4UnshelvePreview, P4UnshelveRequest } from "@/types/p4";

interface RestoreDestination {
  initialTarget?: string;
  initialFiles?: string[];
  onClose: () => void;
}

// Only show a source root when all selected paths share the target depot's
// stream depth. Perforce determines the actual destinations during preview.
function sourceStream(files: ReadonlySet<string>, target?: string | null) {
  const first = files.values().next().value;
  if (!target || !first) return null;
  const parts = target.split("/");
  if (!first.startsWith(`//${parts[2]}/`)) return null;
  const source = first.split("/", parts.length).join("/");
  if (source === target) return null;
  const prefix = source + "/";
  for (const file of files) if (!file.startsWith(prefix)) return null;
  return source;
}

export function PendingRestoreShelfDialog({ id, cached, ...destination }: RestoreDestination & { id: string; cached?: P4Changelist }) {
  const { t } = useTranslation();
  const { shelfDetail } = useP4Pick(["shelfDetail"]);
  const [detail, setDetail] = useState(cached);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (detail) return;
    let active = true;
    void shelfDetail(id).then(value => { if (active) setDetail(value); })
      .catch((caught: unknown) => { if (active) setError(p4DisplayError(caught)); });
    return () => { active = false; };
  }, [id, detail, shelfDetail, attempt]);
  if (detail) return <RestoreShelfDialog detail={detail} {...destination} />;
  return <Dialog open onOpenChange={open => { if (!open) destination.onClose(); }}><DialogContent>
    <DialogHeader><DialogTitle>{t("p4.shelves.restoreTitle", {id})}</DialogTitle>
      <DialogDescription>{t("p4.shelves.hint")}</DialogDescription></DialogHeader>
    {error ? <><p role="alert" className="text-xs text-destructive">{error}</p>
      <DialogFooter><Button variant="outline" onClick={() => { setError(""); setAttempt(value => value + 1); }}>{t("common.retry")}</Button></DialogFooter></>
      : <p role="status" className="text-sm text-muted-foreground">{t("p4.loading")}</p>}
  </DialogContent></Dialog>;
}

export function RestoreShelfDialog({ detail, initialTarget, initialFiles, onClose }: RestoreDestination & { detail: P4Changelist }) {
  const { t } = useTranslation();
  const { connection, previewUnshelve, restoreShelf, busy: workspaceBusy } = useP4Pick(["connection", "previewUnshelve", "restoreShelf", "busy"]);
  const allFiles = useMemo(() => new Set(detail.files.map(file => file.depotPath)), [detail.files]);
  const [selection, setSelection] = useState(() => initialFiles
    ? new Set(initialFiles.filter(path => allFiles.has(path)))
    : allFiles);
  const { changeId: target, setChangeId: setTarget, availableChange } = useP4ChangeTarget(initialTarget);
  const [stream, setStream] = useState("");
  const { busy, blocked, run } = useDialogAction<"preview" | "restore">(JSON.stringify([connection, detail.id]), workspaceBusy);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<P4UnshelvePreview | null>(null);
  const override = stream.trim();
  const picked = override ? allFiles : selection;
  const source = useMemo(() => override ? null : sourceStream(picked, connection?.stream),
    [override, picked, connection?.stream]);
  function edit(update: () => void) { setPreview(null); setError(null); update(); }

  const canSubmit = !blocked && availableChange && picked.size > 0;
  function submit(action: "preview" | "restore") {
    if (!canSubmit) return;
    setError(null);
    const request: P4UnshelveRequest = { changeId: detail.id, target, files: [...picked], stream: override };
    const fail = (caught: unknown) => setError(p4DisplayError(caught));
    return action === "preview"
      ? run(action, () => previewUnshelve(request), setPreview, fail)
      : run(action, () => restoreShelf(request, preview ?? undefined), onClose, fail);
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl" showCloseButton={!busy}>
    <DialogHeader><DialogTitle>{t("p4.shelves.restoreTitle", { id: detail.id })}</DialogTitle><DialogDescription>{t("p4.shelves.hint")}</DialogDescription></DialogHeader>
    <div className="grid min-h-0 min-w-0 auto-rows-max grid-cols-1 gap-3 overflow-y-auto">
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="grid min-w-0 gap-1.5">
          <span className="text-xs font-medium">{t(source ? "p4.shelves.autoMapping" : connection?.stream ? "p4.streams.target" : "p4.workspace")}</span>
          <div className="flex min-h-8 min-w-0 items-center gap-2 text-xs">
            {source && <>
              <span className="sr-only">{t("p4.streams.source")}</span>
              <PathLabel path={source} className="text-muted-foreground" />
              <ArrowRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="sr-only">{t("p4.streams.target")}</span>
            </>}
            <PathLabel path={connection?.stream || connection?.client || ""} />
          </div>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <span className="text-xs font-medium">{t("p4.changelist")}</span>
          <P4ChangeSelect value={target} onChange={value => edit(() => setTarget(value))} disabled={blocked} />
        </div>
      </div>
      {!availableChange && <p role="alert" className="text-xs text-destructive">{t("p4-operations.changeUnavailable")}</p>}
      <P4FilePicker files={detail.files} picked={picked} disabled={blocked || !!override} sourceRoot={source}
        onChange={paths => edit(() => setSelection(paths))} />
      <details className="group min-w-0 text-xs">
        <summary className="flex w-fit max-w-full cursor-pointer items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon className="size-3 shrink-0 group-open:rotate-90" />
          <span className="shrink-0">{t("p4.shelves.mapping")}</span>
          {override && <PathLabel path={override} />}
        </summary>
        <Label htmlFor="shelf-stream-mapping" className="my-2 text-xs">{t("p4.shelves.mappingHint")}</Label>
        <Input id="shelf-stream-mapping" placeholder="//depot/child" value={stream} disabled={blocked}
          onChange={event => edit(() => setStream(event.target.value))} className="h-8 font-mono text-xs" />
      </details>
      {preview && availableChange && !error && (
        <details className="group min-w-0 rounded-md border bg-muted/20 text-xs">
          <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
            <span role="status">
              {t("p4.shelves.matched", { count: picked.size })}
              {preview.needsResolve && <> · {t("p4.shelves.resolveHint")}</>}
            </span>
            <span className="ml-auto shrink-0 text-muted-foreground">{t("p4.shelves.output")}</span>
            <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground group-open:rotate-90" />
          </summary>
          <pre className="max-h-[20vh] overflow-auto whitespace-pre-wrap break-words border-t p-2 font-mono text-[11px] [overflow-wrap:anywhere]">{preview.output}</pre>
        </details>
      )}
    </div>
    {error ? <p role="alert" className="max-h-24 overflow-auto whitespace-pre-wrap text-xs text-destructive">{error}</p> : null}
    <DialogFooter>
      <Button variant="ghost" className="sm:mr-auto" disabled={!canSubmit} onClick={() => void submit("preview")}>
        {busy === "preview" && <LoaderCircleIcon className="animate-spin" />}{t("p4-operations.preview")}
      </Button>
      <Button variant="outline" disabled={Boolean(busy)} onClick={onClose}>{t("common.cancel")}</Button>
      <Button disabled={!canSubmit} onClick={() => void submit("restore")}>
        {busy === "restore" ? <LoaderCircleIcon className="animate-spin" /> : <ArchiveRestoreIcon />}{t("p4.shelves.restore", { count: picked.size })}
      </Button>
    </DialogFooter>
  </DialogContent></Dialog>;
}
