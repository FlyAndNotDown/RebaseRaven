import { useLayoutEffect, useRef, useState } from "react";
import { useDialogAction } from "../use-dialog-action";
import { open } from "@tauri-apps/plugin-dialog";
import { BrushCleaningIcon, FolderIcon, ListChecksIcon, LoaderCircleIcon, PlusIcon, ScanSearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { P4ChangeSelect, useP4ChangeTarget } from "@/components/p4/p4-change-select";
import { useTranslation } from "@/i18n";
import { sameRepoPath } from "@/lib/format";
import { isCancelled } from "@/lib/native-error";
import { relativeToRoot } from "@/lib/p4";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { addScanFolders } from "@/lib/p4-workspace-scan";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { useP4Pick } from "@/state/p4-context";
import type { P4CleanRequest, P4FileApproval } from "@/types/p4";

type Operation = "clean" | "reconcile";
type ScanFile = P4FileApproval & { action: string; revision?: string | null };
type ScanResult = { files: ScanFile[]; fingerprint: string };
const cleanOptions = ["restoreModified", "restoreMissing", "removeUntracked", "includeIgnored"] as const;

function ScanResults({ files, picked, onPick, operation, root, disabled }: {
  files: ScanFile[]; picked: Set<string>; onPick: (picked: Set<string>) => void;
  operation: Operation; root: string; disabled: boolean;
}) {
  const { t } = useTranslation();
  const { viewportRef, before, after, start, end } = useWindowedRows(files.length, 36, 6, 280);
  if (!files.length) return <p role="status" className="rounded-md border p-6 text-center text-sm text-muted-foreground">
    {t(operation === "clean" ? "p4.clean.empty" : "p4.reconcileReview.empty")}
  </p>;
  return <section className="flex min-h-0 flex-col gap-2">
    <label className="flex items-center gap-2 text-xs">
      <Checkbox disabled={disabled} checked={picked.size === files.length || (picked.size ? "indeterminate" : false)}
        onCheckedChange={checked => onPick(new Set(checked ? files.map(file => file.path) : []))} />
      {t("p4.reconcileReview.selected", {count: picked.size, total: files.length})}
    </label>
    <div ref={viewportRef} className="min-h-0 max-h-72 overflow-auto rounded-md border">
      <div style={{paddingTop: before, paddingBottom: after}}>
        {files.slice(start, end).map(file => {
          const label = relativeToRoot(root, file.path) || file.path;
          return <label key={file.path} className="flex h-9 cursor-pointer items-center gap-3 border-b px-3 text-xs last:border-0 hover:bg-muted/50">
            <Checkbox aria-label={label} disabled={disabled} checked={picked.has(file.path)} onCheckedChange={checked => {
              const next = new Set(picked);
              if (checked) next.add(file.path); else next.delete(file.path);
              onPick(next);
            }} />
            <span className="w-28 shrink-0 text-muted-foreground">{t(operation === "clean" ? `p4.clean.actions.${file.action}` : `p4.reconcileReview.${file.action}`)}</span>
            <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>{label}</span>
            {file.revision && <span className="font-mono text-muted-foreground" title={t("p4.clean.haveHint")}>#{file.revision}</span>}
          </label>;
        })}
      </div>
    </div>
  </section>;
}

export function P4WorkspaceScanDialog({ operation, scope, onClose }: {
  operation: Operation; scope?: string; onClose: () => void;
}) {
  const { t } = useTranslation();
  const p4 = useP4Pick(["connection", "busy", "previewClean", "previewReconcile", "applyClean", "applyReconcile"]);
  const root = p4.connection?.root ?? "";
  const clean = operation === "clean";
  const [request, setRequest] = useState<P4CleanRequest>(() => ({
    scopes: scope && !sameRepoPath(root, scope) ? [scope] : [],
    restoreModified: true, restoreMissing: true, removeUntracked: true, includeIgnored: false,
  }));
  const [review, setReview] = useState<ScanResult | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const { changeId, setChangeId, availableChange } = useP4ChangeTarget();
  const [error, setError] = useState("");
  const [activeFolder, setActiveFolder] = useState("");
  const scanRef = useRef<AbortController | null>(null);
  const { busy, blocked, run, isRunning } = useDialogAction<"choose" | "scan" | "apply">(
    JSON.stringify([root, operation, scope]), p4.busy,
  );
  const scanning = busy === "scan";
  const applying = busy === "apply";
  const hasActions = !clean || request.restoreModified || request.restoreMissing || request.removeUntracked;
  const canScan = !blocked && request.scopes.length > 0 && hasActions;
  const canApply = !blocked && picked.size > 0 && (clean || availableChange);
  useLayoutEffect(() => () => scanRef.current?.abort(), [root, operation, scope]);

  function addFolders() {
    return run("choose", () => open({ directory: true, multiple: true, defaultPath: root, title: t("p4.scan.addFolders") }), paths => {
      if (!paths) return;
      const scopes = addScanFolders(root, request.scopes, paths);
      if (!scopes) { setError(t("p4.scan.outside")); return; }
      setRequest({ ...request, scopes });
      setError("");
    }, caught => setError(p4DisplayError(caught)));
  }

  function scan() {
    if (!canScan) return;
    return run("scan", async isCurrent => {
      const controller = new AbortController();
      const { signal } = controller;
      scanRef.current = controller;
      setActiveFolder("");
      setError("");
      const onFolder = (path: string) => {
        if (isCurrent() && scanRef.current === controller && !signal.aborted) setActiveFolder(path);
      };
      try {
        const result = clean ? await p4.previewClean(request, signal, onFolder)
          : await p4.previewReconcile(request.scopes, signal, onFolder);
        return signal.aborted ? null : result;
      } catch (caught) {
        if (signal.aborted || isCancelled(caught)) return null;
        throw caught;
      } finally {
        scanRef.current = null;
      }
    }, result => {
      if (!result) return;
      setReview(result);
      setPicked(new Set(result.files.map(file => file.path)));
    }, caught => setError(p4DisplayError(caught)));
  }

  function apply() {
    if (!review || !canApply) return;
    return run("apply", () => {
      setError("");
      const files = review.files.filter(file => picked.has(file.path)).map(({ path, fingerprint }) => ({ path, fingerprint }));
      return clean ? p4.applyClean(request, files, review.fingerprint)
        : p4.applyReconcile(files, changeId, review.fingerprint, request.scopes);
    }, onClose, caught => {
      setReview(null);
      setPicked(new Set());
      setError(p4DisplayError(caught));
    });
  }

  function close() {
    if (isRunning("apply")) return;
    scanRef.current?.abort();
    onClose();
  }
  const removed = clean ? review?.files.filter(file => file.action === "removeUntracked" && picked.has(file.path)).length ?? 0 : 0;
  const folderLabel = (path: string) => relativeToRoot(root, path) || path;
  return <Dialog open onOpenChange={value => { if (!value) close(); }}>
    <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl" showCloseButton={!applying}>
      <DialogHeader>
        <DialogTitle>{t(clean ? "p4.clean.title" : "p4.reconcileReview.title")}</DialogTitle>
        <DialogDescription className="truncate font-mono text-xs">{p4.connection?.client}</DialogDescription>
      </DialogHeader>
      {review ? <>
        <ScanResults files={review.files} picked={picked} onPick={setPicked} operation={operation} root={root} disabled={blocked} />
        {review.files.length > 0 && (clean ? <div className="space-y-1 text-xs">
          <p>{t("p4.clean.summary", {restore: picked.size - removed, remove: removed})}</p>
          <p className="text-muted-foreground">{t("p4.clean.confirmHint")}</p>
        </div> : <div className="flex items-center justify-between gap-3 text-sm">
          {t("p4-operations.pendingChange")}<P4ChangeSelect value={changeId} onChange={setChangeId} disabled={blocked} />
        </div>)}
        {!clean && !availableChange && review.files.length > 0 && <p role="alert" className="text-xs text-destructive">{t("p4-operations.changeUnavailable")}</p>}
        {!clean && review.files.length > 0 && <p className="text-xs text-muted-foreground">{t("p4.reconcileReview.hint")}</p>}
      </> : <>
        <section className="grid min-h-0 gap-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{t("p4.scan.folders")}</h3>
            <Button size="sm" variant="outline" disabled={blocked} onClick={() => void addFolders()}><PlusIcon />{t("p4.scan.addFolders")}</Button>
          </div>
          <div className="max-h-40 overflow-auto rounded-md border">
            {request.scopes.length ? request.scopes.map(path => <div key={path} className="flex h-9 items-center gap-2 border-b px-3 text-xs last:border-0">
              {scanning && sameRepoPath(path, activeFolder) ? <LoaderCircleIcon aria-label={t("p4.scan.scanning")} className="size-4 shrink-0 animate-spin" /> : <FolderIcon className="size-4 shrink-0 text-muted-foreground" />}
              <span title={path} className="flex-1 truncate font-mono">{folderLabel(path)}</span>
              <Button variant="ghost" size="icon-xs" aria-label={t("p4.scan.remove", {folder: folderLabel(path)})} disabled={blocked}
                onClick={() => setRequest({...request, scopes: request.scopes.filter(item => item !== path)})}><XIcon /></Button>
            </div>) : <p className="px-3 py-5 text-center text-xs text-muted-foreground">{t("p4.scan.choose")}</p>}
          </div>
        </section>
        {clean && <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          {cleanOptions.map(key => <label key={key} className="flex items-center gap-2 text-xs">
            <Checkbox checked={request[key]} disabled={blocked} onCheckedChange={value => setRequest({...request, [key]: value === true})} />
            {t(`p4.clean.options.${key}`)}
          </label>)}
        </div>}
      </>}
      {error && <p role="alert" className="max-h-24 overflow-auto whitespace-pre-wrap text-xs text-destructive">{error}</p>}
      <DialogFooter>
        {review && <Button variant="ghost" className="mr-auto" disabled={blocked} onClick={() => {setReview(null); setPicked(new Set());}}>{t("p4.clean.back")}</Button>}
        <Button variant="outline" disabled={applying} onClick={close}>{t("common.cancel")}</Button>
        {review ? <Button disabled={!canApply} variant={clean ? "destructive" : "default"} onClick={() => void apply()}>
          {applying ? <LoaderCircleIcon className="animate-spin" /> : clean ? <BrushCleaningIcon /> : <ListChecksIcon />}
          {t(clean ? "p4.clean.apply" : "p4.reconcileReview.apply", {count: picked.size})}
        </Button> : <Button disabled={!canScan} onClick={() => void scan()}>
          {scanning ? <LoaderCircleIcon className="animate-spin" /> : <ScanSearchIcon />}
          {t(scanning ? "p4.scan.scanning" : "p4.scan.start")}
        </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
