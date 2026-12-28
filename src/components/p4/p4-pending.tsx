import { FileTreeFilter } from "@/components/file-tree";
import { usePendingSelection } from "./use-pending-selection";
import { createRevertRequest, NewChangeDialog, DeleteShelfDialog, RevertDialog, type RevertRequest } from "./p4-pending-dialogs";
import { type PendingDragFile } from "@/state/p4-mutations";
import { DiffReadError } from "@/components/diff-read-error";
import { PendingRestoreShelfDialog } from "./p4-restore-shelf-dialog";
import { P4StreamName } from "./p4-path-labels";
import { P4StreamWorkDialog, P4StreamDiffDialog } from "@/components/p4/p4-stream-work";
import { PendingShelfGroup, ShelfReadError } from "@/components/p4/p4-pending-shelf";
import type { P4StreamDiffRequest } from "@/types/p4-stream-specs";
import { memo, useEffect, useMemo, useState } from "react";
import { GitBranchIcon, ArchiveIcon, ArchiveRestoreIcon, ChevronDownIcon, CopyIcon, FilePenIcon, FolderOpenIcon, GitMergeIcon, Loader2Icon, PencilIcon, PlusIcon, SendIcon, Trash2Icon, Undo2Icon, UndoDotIcon } from "lucide-react";
import { toast } from "sonner";
import { ChangeBadge } from "@/components/p4/change-badge";
import { P4SubmitPreview } from "@/components/p4/p4-submit-preview";
import { P4ChangeDialog, type ChangeDialogRequest } from "@/components/p4/p4-change-dialog";
import { openedFile, PendingFiles, type PendingFile } from "@/components/p4/p4-pending-files";
import { P4Diff } from "@/components/p4/p4-diff";
import { P4Resolve } from "@/components/p4/p4-resolve";
import { Button } from "@/components/ui/button";
import {
  LazyContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { changeSummary, p4Api } from "@/lib/p4";
import { errorMessage, gitApi } from "@/lib/git";
import { notifyP4Error } from "@/lib/p4-output-notice";
import { cn } from "@/lib/utils";
import { useP4Pick } from "@/state/p4-context";
import { useP4PendingExpansion } from "@/state/use-p4-pending-expansion";
import { canDeletePendingChange, pendingChangeDescription } from "@/state/p4-session";
import type { P4Changelist, P4Connection, P4RevertFile } from "@/types/p4";
import { useTranslation } from "@/i18n";

const PendingChangeSummary = memo(function PendingChangeSummary({ change }: { change: P4Changelist }) {
  const { t } = useTranslation();
  const { id, files, stream, shelved, description } = change;
  return (
    <>
      <ChangeBadge id={id} opened={files.length > 0 || !!stream} shelved={shelved} conflict={files.some(file => file.status === "conflict")} />
      <span className="min-w-0 flex-1 truncate text-xs">{changeSummary(description) || t("p4.noDescription")}</span>
      {files.length > 0 && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{files.length}</span>
      )}
    </>
  );
});

export function P4Pending() {
  const { t } = useTranslation();
  const p4 = useP4Pick([
    "busy", "connection", "createChange", "deleteChange", "deleteSelectedShelf",
    "description", "diff", "diffLoading", "diffError", "retryDiff", "dismissResolveRequest", "loadPendingShelf",
    "pending", "pendingShelves", "placeFiles", "resolveRequest", "revertPaths",
    "revertUnchanged", "saveChange", "selectChange", "selectFile", "selectedChange",
    "selectedFile", "selectedShelved", "shelveFiles", "shelveSelected", "submitChange",
    "submitShelf",
  ]);
  const [fileFilter, setFileFilter] = useState("");
  const needle = fileFilter.trim().toLowerCase();
  const [streamWorkOpen, setStreamWorkOpen] = useState(false);
  const [streamDiff, setStreamDiff] = useState<P4StreamDiffRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const [changeDialog, setChangeDialog] = useState<(ChangeDialogRequest & { connection: string }) | null>(null);
  const [deletion, setDeletion] = useState<{ kind: "change" | "shelf"; id: string; connection: P4Connection } | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const expansion = useP4PendingExpansion(p4.connection?.root ?? "", p4.selectedChange);
  const { openChanges, shelvedOpen, setExpanded, setShelvedOpen } = expansion;
  const [revertRequest, setRevertRequest] = useState<(RevertRequest & { connection: P4Connection }) | null>(null);
  if (revertRequest && revertRequest.connection !== p4.connection) setRevertRequest(null);
  const [restore, setRestore] = useState<{id: string; files?: string[]; detail?: P4Changelist; connection: string} | null>(null);
  const connectionKey = JSON.stringify(p4.connection);
  const restoring = restore?.connection === connectionKey ? restore : null;
  const [resolving, setResolving] = useState<{ change: string; path: string } | null>(null);
  const [fileViewport, setFileViewport] = useState<HTMLDivElement | null>(null);
  const { picked, setPicked, didDrag, dragKind, dropTarget, pickFile, beginPointer, selectForMenu, selectedShelfPaths, openedSelection } =
    usePendingSelection(p4, expansion, chooseFile);
  const currentResolve = resolving ?? p4.resolveRequest;
  const resolvingPath = currentResolve?.change === p4.selectedChange ? currentResolve.path : null;
  const changeToDelete = deletion && deletion.connection === p4.connection
    ? p4.pending.find(change => change.id === deletion.id)
    : undefined;
  const deletingShelf = deletion?.kind === "shelf" && changeToDelete?.shelved && deletion.id === p4.selectedChange;
  const deletingChange = deletion?.kind === "change" && !!changeToDelete;
  if (deletion && !deletingShelf && !deletingChange) setDeletion(null);
  const canDeleteChange = canDeletePendingChange(changeToDelete);
  const dialogChange = changeDialog?.connection === connectionKey ? p4.pending.find((change) => change.id === changeDialog.id) : null;

  const openedFiles = useMemo(() => dialogChange?.files.filter(file => !file.shelved) ?? [], [dialogChange]);
  const shelfId = changeDialog?.mode === "submitShelf" && dialogChange?.shelved ? changeDialog.id : undefined;
  const dialogShelf = shelfId ? p4.pendingShelves[shelfId] : undefined;

  const selected = p4.pending.find(change => change.id === p4.selectedChange);
  const selectedShelf = p4.pendingShelves[p4.selectedChange];
  const needsShelf = selected?.shelved && (!p4.selectedFile || p4.selectedShelved);
  const { loadPendingShelf } = p4;
  useEffect(() => {
    if (selected && needsShelf && !selectedShelf) void loadPendingShelf(selected.id);
  }, [loadPendingShelf, needsShelf, selected, selectedShelf]);

  useEffect(() => {
    if (shelfId && !dialogShelf) void loadPendingShelf(shelfId);
  }, [loadPendingShelf, shelfId, dialogShelf]);

  const matchingChanges = useMemo(() => {
    if (!needle) return null;
    return p4.pending.flatMap(change => {
      const shelf = p4.pendingShelves[change.id];
      const opened = change.files.filter(file => file.depotPath.toLowerCase().includes(needle));
      const shelved = shelf?.status === "ready"
        ? shelf.detail.files.filter(file => file.depotPath.toLowerCase().includes(needle))
        : [];
      return opened.length || shelved.length || (change.shelved && shelf?.status !== "ready")
        ? [{ change, opened, shelved }] : [];
    });
  }, [needle, p4.pending, p4.pendingShelves]);

  function requestDeletion(kind: "change" | "shelf", id: string) {
    if (!p4.connection || p4.busy) return;
    if (kind === "shelf") p4.selectChange(id);
    setDeleteFailed(false);
    setDeletion({ kind, id, connection: p4.connection });
  }

  function openRevert(files: P4RevertFile[], changeId?: string) {
    if (!p4.connection || !files.length) return;
    setRevertRequest({ ...createRevertRequest(files, changeId), connection: p4.connection });
  }

  function openRestore(id: string, files?: string[]) {
    const shelf = p4.pendingShelves[id];
    setRestore({id, files, detail: shelf?.status === "ready" ? shelf.detail : undefined, connection: connectionKey});
  }

  function openChangeDialog(change: P4Changelist, mode: ChangeDialogRequest["mode"]) {
    setChangeDialog({
      connection: connectionKey,
      id: change.id,
      description: pendingChangeDescription(p4, change.id),
      mode,
    });
  }

  function closeResolution() {
    setResolving(null);
    if (p4.resolveRequest) p4.dismissResolveRequest(p4.resolveRequest.id);
  }

  function toggleShelved(id: string) {
    setShelvedOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleChange(id: string) {
    setExpanded((current) => {
      const next = new Set(current ?? openChanges);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function focusChange(id: string) {
    if (p4.resolveRequest) p4.dismissResolveRequest(p4.resolveRequest.id);
    setExpanded((current) => new Set(current ?? openChanges).add(id));
    if (id !== p4.selectedChange) setResolving(null);
    p4.selectChange(id);
  }

  function chooseFile(id: string, path: string, shelved: boolean) {
    if (p4.resolveRequest) p4.dismissResolveRequest(p4.resolveRequest.id);
    if (id !== p4.selectedChange) {
      setResolving(null);
    } else if (!shelved) {
      setResolving((current) => (current?.path === path ? current : null));
    }
    p4.selectFile(path, shelved, id);
  }

  function changeMenu(change: P4Changelist) {
    const hasFiles = change.files.length > 0;
    const hasWork = hasFiles || !!change.stream;
    return (
      <ContextMenuContent className="min-w-56">
        <ContextMenuItem
          disabled={p4.busy || !hasWork}
          onClick={() => openChangeDialog(change, "submit")}
        >
          <SendIcon />{t("p4.submitChangelist")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={p4.busy || change.id === "default" || !hasWork}
          onClick={() => {
            if (!p4.connection) return;
            p4.selectChange(change.id);
            void p4.shelveSelected(change.id, p4.connection);
          }}
        >
          <ArchiveIcon />{t("p4.shelve")}</ContextMenuItem>
        <ContextMenuItem disabled={p4.busy || !change.shelved} onSelect={() => openChangeDialog(change, "submitShelf")}>
          <SendIcon />{t("p4.submitShelf")}
        </ContextMenuItem>
        <ContextMenuItem disabled={p4.busy || !change.shelved} onSelect={() => requestDeletion("shelf", change.id)}>
          <Trash2Icon />{t("p4.deleteShelf")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={p4.busy || !hasFiles} onSelect={() => void p4.revertUnchanged({changeId: change.id})}>
          <UndoDotIcon />{t("p4.revertUnchanged")}
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          disabled={p4.busy || !hasFiles}
          onClick={() => openRevert(change.files.filter(file => !file.shelved).map(file => openedFile(change.id, file)), change.id)}
        >
          <Undo2Icon />{t("p4.revert")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={p4.busy} onClick={() => openChangeDialog(change, "edit")}>
          <PencilIcon />{t("p4.editChangelist")}
        </ContextMenuItem>

        {change.id !== "default" ? (
          <ContextMenuItem onSelect={async () => {
            try {
              await navigator.clipboard.writeText(change.id);
              toast.success(t("p4.copiedChangelist"));
            } catch {
              toast.error(t("p4.couldNotCopy"));
            }
          }}>
            <CopyIcon />{t("p4.copyChangelist")}
          </ContextMenuItem>
        ) : null}
        {change.id !== "default" ? (
          <ContextMenuItem variant="destructive" disabled={p4.busy} onClick={() => requestDeletion("change", change.id)}>
            <Trash2Icon />{t("p4.deleteChange.action")}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    );
  }

  async function runOnWorkspaceFile(path: string, run: (local: string) => Promise<void>) {
    if (!p4.connection) return;
    try {
      const { local } = await p4Api.locate(p4.connection, path);
      if (!local) {
        toast.error(t("p4.thatPathIsNotInThisWorkspace"));
        return;
      }
      await run(local);
    } catch (error) {
      const message = errorMessage(error);
      if (message && message !== "Login cancelled") notifyP4Error(message);
    }
  }

  function openedMenu(entry: PendingFile, file: PendingDragFile) {
    const targets = openedSelection(picked, file, entry);
    const canShelve = targets.some((item) => item.change !== "default");
    return (
      <ContextMenuContent className="min-w-44">
        {entry.status === "conflict" ? (
          <>
            <ContextMenuItem
              disabled={p4.busy}
              onSelect={() => {
                chooseFile(file.change, file.path, false);
                setResolving({ change: file.change, path: file.path });
              }}
            >
              <GitMergeIcon />{t("p4.resolve")}</ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}
        <ContextMenuItem onSelect={() => void runOnWorkspaceFile(file.path, gitApi.openInEditor)}>
          <FilePenIcon />{t("git.ui.open_in_editor")}</ContextMenuItem>
        <ContextMenuItem onSelect={() => void runOnWorkspaceFile(file.path, gitApi.revealInFileManager)}>
          <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={p4.busy} onSelect={() => void p4.revertUnchanged({ paths: targets.map((item) => item.path) })}>
          <UndoDotIcon />{t("p4.revertUnchanged")}
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          disabled={p4.busy}
          onClick={() => openRevert(targets)}
        >
          <Undo2Icon />{t("p4.revert")}</ContextMenuItem>
        {canShelve ? (
          <ContextMenuItem
            disabled={p4.busy}
            onClick={() => {
              void shelveOpened(targets);
            }}
          >
            <ArchiveIcon />{t("p4.shelve")}</ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    );
  }

  async function shelveOpened(files: { change: string; path: string }[]) {
    const ok = await p4.shelveFiles(files);
    if (!ok) return;
    const expand = (current: Set<string>) => {
      const next = new Set(current);
      for (const file of files) if (file.change !== "default") next.add(file.change);
      return next;
    };
    setShelvedOpen(expand);
    setExpanded(expand);
    setPicked(new Set());
  }

  return (
    <>
      <ResizablePanelGroup orientation="horizontal" className="min-h-0 min-w-0 flex-1">
        <ResizablePanel id="p4-pending-tree" defaultSize="26%" minSize="26%" maxSize="68%">
          <div className="absolute inset-0 flex min-h-0 flex-col">
            <div className="flex h-10 shrink-0 items-center justify-between border-b px-3">
              <span className="text-sm font-medium">{t("p4.pending")}</span>
              <Button type="button" size="xs" variant="ghost" disabled={p4.busy} onClick={() => setCreating(true)}>
                <PlusIcon />{t("p4.new")}</Button>
            </div>
            <FileTreeFilter title={t("p4.pending")} query={fileFilter} onQuery={value => {
              setFileFilter(value);
              setPicked(new Set());
            }} leading={false} />
            {matchingChanges?.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">{t("git-files.noMatches")}</p>}
            <div ref={setFileViewport} className={cn("min-h-0 flex-1 overflow-auto px-1 py-1", dragKind && "[&_*]:cursor-grabbing")}>
              <div>
              {(matchingChanges ?? p4.pending.map(change => ({ change, opened: change.files, shelved: null }))).map(({ change, opened, shelved }) => {
                const shelf = p4.pendingShelves[change.id];
                const open = Boolean(needle) || openChanges.has(change.id);
                const active = change.id === p4.selectedChange;
                const selectedPath = active ? p4.selectedFile : null;
                const showShelf = open && change.id !== "default" && (!needle || !!shelved?.length || (change.shelved && shelf?.status !== "ready"));
                return (
                  <div key={change.id}>
                    <LazyContextMenu content={() => changeMenu(change)}>
                      <ContextMenuTrigger asChild>
                        <div
                          className={cn(
                            "flex items-center rounded-md pr-2 hover:bg-muted/70",
                            active && !selectedPath && "bg-muted",
                            dropTarget === `open:${change.id}` && "bg-accent ring-1 ring-foreground/25 ring-inset",
                          )}
                          data-drop="open"
                          data-change={change.id}
                        >
                          <button
                            type="button"
                            className="flex size-7 shrink-0 items-center justify-center"
                            aria-expanded={open}
                            disabled={Boolean(needle)}
                            aria-label={open ? t("p4.collapseChangelist") : t("p4.expandChangelist")}
                            onClick={() => {
                              if (didDrag.current) return;
                              toggleChange(change.id);
                            }}
                          >
                            <ChevronDownIcon
                              className={cn(
                                "size-3.5 text-muted-foreground transition-transform",
                                !open && "-rotate-90",
                              )}
                            />
                          </button>
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
                            onClick={() => {
                              if (didDrag.current) return;
                              focusChange(change.id);
                            }}
                          >
                            <PendingChangeSummary change={change} />
                          </button>
                        </div>
                      </ContextMenuTrigger>
                    </LazyContextMenu>
                    {open ? (
                      <>
                        <div
                          className={cn(dropTarget === `open:${change.id}` && "rounded-md bg-accent/60")}
                          data-drop="open"
                          data-change={change.id}
                        >
                          {change.stream ? <button type="button" className="flex w-full items-center gap-2 rounded-md py-1.5 pl-9 pr-2 text-left text-xs hover:bg-muted/70" onClick={() => {p4.selectChange(change.id); setStreamWorkOpen(true);}}>
                            <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate">{t("p4.streamWork.title")}</span>
                            <P4StreamName path={change.stream.path} />
                          </button> : null}
                          <PendingFiles
                            changeId={change.id}
                            files={opened}
                            viewport={fileViewport}
                            picked={picked}
                            selectedPath={selectedPath}
                            selectedShelved={p4.selectedShelved}
                            className="pl-7"
                            onSelect={(event, path) => {
                              if (needle) { setPicked(new Set()); chooseFile(change.id, path, false); }
                              else pickFile(event, { change: change.id, path, shelved: false });
                            }}
                            onOpenFile={path => void runOnWorkspaceFile(path, gitApi.openInEditor)}
                            onPointerDown={needle ? undefined : beginPointer}
                            onContextMenu={selectForMenu}
                            menu={openedMenu}
                          />
                        </div>
                        {showShelf ? (
                          <div
                            className={cn(
                              dropTarget === `shelf:${change.id}` && "rounded-md bg-accent ring-1 ring-foreground/25 ring-inset",
                            )}
                            data-drop="shelf"
                            data-change={change.id}
                          >
                            <PendingShelfGroup
                              id={change.id} exists={change.shelved} shelf={shelf} busy={p4.busy}
                              open={Boolean(needle && shelved?.length) || shelvedOpen.has(change.id)} load={loadPendingShelf}
                              onToggle={() => { if (!didDrag.current) toggleShelved(change.id); }}
                              onUnshelve={() => openRestore(change.id)}
                              onDelete={() => requestDeletion("shelf", change.id)}
                              onStream={path => setStreamDiff({kind: "shelf", path, change: change.id})}
                            >
                              <PendingFiles
                                changeId={change.id} files={shelved ?? (shelf?.status === "ready" ? shelf.detail.files : [])}
                                viewport={fileViewport}
                                picked={picked} selectedPath={selectedPath} selectedShelved={p4.selectedShelved}
                                className="pl-12" onPointerDown={needle ? undefined : beginPointer}
                                onSelect={(event, path) => {
                                  if (needle) { setPicked(new Set()); chooseFile(change.id, path, true); }
                                  else pickFile(event, { change: change.id, path, shelved: true });
                                }}
                                menu={(_, file) => <ContextMenuContent><ContextMenuItem disabled={p4.busy} onSelect={() => {
                                  openRestore(change.id, selectedShelfPaths(file));
                                }}><ArchiveRestoreIcon />{t("p4.unshelve")}</ContextMenuItem></ContextMenuContent>}
                              />
                            </PendingShelfGroup>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                );
              })}
              </div>
            </div>
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="p4-diff" defaultSize="74%" minSize="30%">
          {needsShelf && selectedShelf?.status === "error" ? (
            <ShelfReadError message={selectedShelf.message} retry={() => void loadPendingShelf(p4.selectedChange, true)} />
          ) : p4.diffError ? (
            <DiffReadError message={p4.diffError} retry={p4.retryDiff} />
          ) : (
            <P4Diff
              fileSource={p4.selectedFile ? p4.selectedShelved ? {kind:"shelf",path:p4.selectedFile,changeId:p4.selectedChange} : {kind:"opened",path:p4.selectedFile} : undefined}
              diff={p4.diff}
              loading={p4.diffLoading || Boolean(needsShelf && selectedShelf?.status !== "ready")}
              empty={p4.selectedFile ? t("p4.noDifferencesInThisFile") : t("p4.selectAFileToSeeItsDiff")}
            />
          )}
        </ResizablePanel>
      </ResizablePanelGroup>
      {restoring && <PendingRestoreShelfDialog key={restoring.id} id={restoring.id} cached={restoring.detail}
        initialTarget="default" initialFiles={restoring.files} onClose={() => setRestore(null)} />}
      {resolvingPath ? <P4Resolve key={resolvingPath} path={resolvingPath} onClose={closeResolution} /> : null}
      {streamWorkOpen ? <P4StreamWorkDialog onClose={() => setStreamWorkOpen(false)} /> : null}
      {streamDiff ? <P4StreamDiffDialog target={streamDiff} onClose={() => setStreamDiff(null)} /> : null}

      {changeDialog ? (
        <P4ChangeDialog
          key={`${changeDialog.mode}:${changeDialog.id}`}
          request={changeDialog}
          openedCount={openedFiles.length}
          renderPreview={changeDialog.mode === "edit" ? undefined : path => (
            <P4SubmitPreview path={path} changeId={changeDialog.id} shelved={changeDialog.mode === "submitShelf"} />
          )}
          source={changeDialog.mode === "edit" ? undefined : changeDialog.mode === "submit"
            ? { files: openedFiles, stream: Boolean(dialogChange?.stream) }
            : dialogShelf?.status === "ready"
              ? { files: dialogShelf.detail.files, stream: Boolean(dialogShelf.detail.shelvedStream) }
              : null}
          loadFailure={dialogShelf?.status === "error"
            ? <ShelfReadError message={dialogShelf.message} retry={() => void loadPendingShelf(changeDialog.id, true)} />
            : undefined}
          openedStream={Boolean(dialogChange?.stream)}
          shelved={Boolean(dialogChange?.shelved)}
          conflict={dialogChange?.files.some(file => file.status === "conflict")}
          onManageShelf={() => { requestDeletion("shelf", changeDialog.id); setChangeDialog(null); }}
          available={!!dialogChange}
          busy={p4.busy}
          onConfirm={async (description, selection) => {
            if (changeDialog.mode === "edit") return p4.saveChange(changeDialog.id, description);
            if (!selection) return false;
            const submit = changeDialog.mode === "submit" ? p4.submitChange : p4.submitShelf;
            return submit(changeDialog.id, description, selection);
          }}
          onClose={() => setChangeDialog(null)}
        />
      ) : null}
      <NewChangeDialog
        open={creating}
        busy={p4.busy}
        onOpenChange={setCreating}
        onCreate={p4.createChange}
      />
      <Dialog open={deletingChange} onOpenChange={(open) => !open && !p4.busy && setDeletion(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("p4.deleteChange.title", { id: deletion?.id })}</DialogTitle>
            <DialogDescription>{t("p4.deleteChange.description")}</DialogDescription>
          </DialogHeader>
          {deleteFailed ? <p role="alert" className="text-sm text-destructive">{t("p4.deleteChange.failed")}</p> : null}
          <DialogFooter>
            <Button variant="outline" disabled={p4.busy} onClick={() => setDeletion(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" disabled={p4.busy || !canDeleteChange} onClick={async () => {
              if (!deletingChange || p4.busy || !canDeleteChange) return;
              setDeleteFailed(false);
              if (await p4.deleteChange(deletion.id, deletion.connection)) setDeletion(null);
              else setDeleteFailed(true);
            }}>{p4.busy ? <Loader2Icon className="animate-spin" /> : null}{t("p4.deleteChange.action")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {revertRequest ? (
        <RevertDialog
          request={revertRequest}
          busy={p4.busy}
          onClose={() => setRevertRequest(null)}
          onConfirm={async (files, deleteAdded) => {
            const reverted = await p4.revertPaths(revertRequest.connection, files, deleteAdded);
            if (reverted) {
              setRevertRequest(null);
              setPicked(new Set());
            }
            return reverted;
          }}
        />
      ) : null}
      <DeleteShelfDialog
        open={!!deletingShelf}
        changeId={deletion?.id ?? ""}
        busy={p4.busy}
        onOpenChange={open => !open && setDeletion(null)}
        onConfirm={() => {
          if (!deletingShelf || p4.busy) return;
          setDeletion(null);
          void p4.deleteSelectedShelf(deletion.id, deletion.connection);
        }}
      />
    </>
  );
}
