import { PendingRestoreShelfDialog } from "./p4-restore-shelf-dialog";
import { P4StreamName } from "./p4-path-labels";
import { P4StreamWorkDialog, P4StreamDiffDialog } from "@/components/p4/p4-stream-work";
import { PendingShelfGroup, ShelfReadError } from "@/components/p4/p4-pending-shelf";
import type { P4StreamDiffRequest } from "@/types/p4-stream-specs";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { FolderInputIcon, GitBranchIcon, ArchiveIcon, ArchiveRestoreIcon, ChevronDownIcon, CopyIcon, FilePenIcon, FolderOpenIcon, GitMergeIcon, Loader2Icon, PencilIcon, PlusIcon, SearchIcon, SendIcon, Trash2Icon, Undo2Icon, UndoDotIcon } from "lucide-react";
import { toast } from "sonner";
import { ChangeBadge } from "@/components/p4/change-badge";
import { P4SubmitFilesDialog } from "@/components/p4/p4-submit-files-dialog";
import { P4ChangeDialog, type ChangeDialogRequest } from "@/components/p4/p4-change-dialog";
import { PendingFiles, openedSelection, rowKey, type PendingFile, type PendingDragFile } from "@/components/p4/p4-pending-files";
import { estimatePendingMatchOffset, searchPendingChanges, type PendingMatch } from "@/components/p4/p4-pending-filter";
import { FileSearchBar } from "@/components/file-search-bar";
import { P4Diff } from "@/components/p4/p4-diff";
import { P4Resolve } from "@/components/p4/p4-resolve";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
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
import { Textarea } from "@/components/ui/textarea";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { changeSummary, p4ActionStatus, p4Api } from "@/lib/p4";
import { errorMessage, gitApi } from "@/lib/git";
import { notifyP4Error } from "@/lib/p4-output-notice";
import { formatCombo, isComposingKey } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useP4Pick } from "@/state/p4-context";
import { useP4PendingExpansion } from "@/state/use-p4-pending-expansion";
import { pendingChangeDescription } from "@/state/p4-session";
import type { P4Changelist } from "@/types/p4";
import { t, useTranslation } from "@/i18n";

export function P4Pending() {
  const { t } = useTranslation();
  const p4 = useP4Pick([
    "busy", "connection", "createChange", "deleteChange", "deleteSelectedShelf",
    "description", "diff", "diffLoading", "dismissResolveRequest", "loadPendingShelf",
    "pending", "pendingShelves", "placeFiles", "placeInNewChange", "resolveRequest", "revertPaths",
    "revertUnchanged", "saveChange", "selectChange", "selectFile", "selectedChange",
    "selectedFile", "selectedShelved", "shelveFiles", "shelveSelected", "submitChange",
    "submitFiles", "submitShelf",
  ]);
  const [streamWorkOpen, setStreamWorkOpen] = useState(false);
  const [streamDiff, setStreamDiff] = useState<P4StreamDiffRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const [filesDialog, setFilesDialog] = useState<{ mode: "move" | "submit"; files: { path: string; action: string }[] } | null>(null);
  const [changeDialog, setChangeDialog] = useState<ChangeDialogRequest | null>(null);
  const [deletingChange, setDeletingChange] = useState<string | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const {openChanges, shelvedOpen, setExpanded, setShelvedOpen} = useP4PendingExpansion(p4.connection?.root ?? "", p4.selectedChange);
  const [revertRequest, setRevertRequest] = useState<RevertRequest | null>(null);
  const [restore, setRestore] = useState<{id: string; files?: string[]; detail?: P4Changelist; connection: string} | null>(null);
  const connectionKey = JSON.stringify(p4.connection);
  const restoring = restore?.connection === connectionKey ? restore : null;
  const [deletingShelf, setDeletingShelf] = useState(false);
  const [resolving, setResolving] = useState<{ change: string; path: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [fileViewport, setFileViewport] = useState<HTMLDivElement | null>(null);
  const [dragKind, setDragKind] = useState<"open" | "shelf" | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dragFiles = useRef<PendingDragFile[] | null>(null);
  const anchor = useRef<string | null>(null);
  const didDrag = useRef(false);
  const pointerDrag = useRef<(() => void) | null>(null);
  const currentResolve = resolving ?? p4.resolveRequest;
  const resolvingPath = currentResolve?.change === p4.selectedChange ? currentResolve.path : null;
  const changeToDelete = p4.pending.find((change) => change.id === deletingChange);
  const canDeleteChange = changeToDelete != null && !changeToDelete.shelved && !changeToDelete.stream && !changeToDelete.shelvedStream && changeToDelete.files.length === 0;
  const dialogChange = changeDialog ? p4.pending.find((change) => change.id === changeDialog.id) : null;

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCase, setSearchCase] = useState(false);
  const [matchIndex, setMatchIndex] = useState(0);
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(() => new Set());
  const [searchShelfCollapsed, setSearchShelfCollapsed] = useState<Set<string>>(() => new Set());
  const panelRef = useRef<HTMLDivElement>(null);
  const appliedMatch = useRef("");
  const searchView = useMemo(
    () => searchPendingChanges(p4.pending, p4.pendingShelves, searchQuery, searchCase),
    [p4.pending, p4.pendingShelves, searchQuery, searchCase],
  );
  const matchCount = searchView.matches.length;
  const activeMatch = matchCount > 0 ? searchView.matches[Math.min(matchIndex, matchCount - 1)] : undefined;

  const selected = p4.pending.find(change => change.id === p4.selectedChange);
  const selectedShelf = p4.pendingShelves[p4.selectedChange];
  const needsShelf = selected?.shelved && (!p4.selectedFile || p4.selectedShelved);
  const { loadPendingShelf } = p4;
  useEffect(() => {
    if (selected && needsShelf && !selectedShelf) void loadPendingShelf(selected.id);
  }, [loadPendingShelf, needsShelf, selected, selectedShelf]);

  // A shelf submit lists the shelved files, so read the shelf if it has not been yet.
  const submittingShelfId = changeDialog?.mode === "submitShelf" ? changeDialog.id : null;
  const dialogShelf = submittingShelfId ? p4.pendingShelves[submittingShelfId] : undefined;
  useEffect(() => {
    if (submittingShelfId && !dialogShelf) void loadPendingShelf(submittingShelfId);
  }, [loadPendingShelf, submittingShelfId, dialogShelf]);
  const dialogFiles = changeDialog?.mode === "submit"
    ? (dialogChange?.files ?? []).filter((file) => !file.shelved).map((file) => ({ path: file.depotPath, action: file.action }))
    : changeDialog?.mode === "submitShelf"
      ? dialogShelf?.status === "ready" ? dialogShelf.detail.files.map((file) => ({ path: file.depotPath, action: file.action })) : null
      : undefined;

  useEffect(() => {
    if (!searchView.active) return;
    for (const entry of searchView.changes) {
      if (entry.shelfPending) void loadPendingShelf(entry.change.id);
    }
  }, [loadPendingShelf, searchView]);

  const chooseFileRef = useRef(chooseFile);
  chooseFileRef.current = chooseFile;
  useEffect(() => {
    if (!searchView.active || !activeMatch) return;
    const key = rowKey(activeMatch);
    if (appliedMatch.current === key) return;
    appliedMatch.current = key;
    chooseFileRef.current(activeMatch.change, activeMatch.path, activeMatch.shelved);
    const viewport = fileViewport;
    if (!viewport) return;
    const selector = `[data-pending-change="${CSS.escape(activeMatch.change)}"][data-pending-path="${CSS.escape(activeMatch.path)}"]${activeMatch.shelved ? "[data-pending-shelved]" : ":not([data-pending-shelved])"}`;
    const reveal = () => viewport.querySelector(selector)?.scrollIntoView({ block: "nearest" });
    requestAnimationFrame(() => {
      if (viewport.querySelector(selector)) { reveal(); return; }
      viewport.scrollTop = estimatePendingMatchOffset(searchView, activeMatch);
      requestAnimationFrame(reveal);
    });
  }, [searchView, activeMatch, fileViewport]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.altKey) return;
      const find = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f";
      const step = searchOpen && event.key === "F3" && !event.ctrlKey && !event.metaKey;
      const dismiss = searchOpen && event.key === "Escape" && !event.ctrlKey && !event.metaKey;
      if (!find && !step && !dismiss) return;
      const node = panelRef.current;
      if (!node || node.getClientRects().length === 0) return;
      if (!(event.target instanceof Element) || !node.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (dismiss) closeSearch();
      else if (find) setSearchOpen(true);
      else stepSearch(event.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });

  function openSearch() {
    setSearchOpen(true);
  }

  function closeSearch() {
    appliedMatch.current = "";
    setSearchOpen(false);
    setSearchQuery("");
    setMatchIndex(0);
    setSearchCollapsed(new Set());
    setSearchShelfCollapsed(new Set());
  }

  /** Collapse overrides that only apply while a file search is active. */
  function toggleChangeRow(id: string) {
    if (searchView.active) {
      setSearchCollapsed((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    toggleChange(id);
  }

  function toggleShelfRow(id: string) {
    if (searchView.active) {
      setSearchShelfCollapsed((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    toggleShelved(id);
  }

  function stepSearch(delta: number) {
    if (!matchCount) return;
    const next = (Math.min(matchIndex, matchCount - 1) + delta + matchCount) % matchCount;
    setMatchIndex(next);
    revealSearchMatch(searchView.matches[next]);
  }

  /** Expand the changelist (and shelf section) holding a match being navigated to. */
  function revealSearchMatch(match: PendingMatch | undefined) {
    if (!match) return;
    setSearchCollapsed((current) => {
      if (!current.has(match.change)) return current;
      const next = new Set(current);
      next.delete(match.change);
      return next;
    });
    if (match.shelved) {
      setSearchShelfCollapsed((current) => {
        if (!current.has(match.change)) return current;
        const next = new Set(current);
        next.delete(match.change);
        return next;
      });
    }
  }

  function changeSearchQuery(value: string) {
    setSearchQuery(value);
    setMatchIndex(0);
    if (!searching && value.trim()) setPicked(new Set());
    revealSearchMatch(searchPendingChanges(p4.pending, p4.pendingShelves, value, searchCase).matches[0]);
  }

  function openRestore(id: string, files?: string[]) {
    const shelf = p4.pendingShelves[id];
    setRestore({id, files, detail: shelf?.status === "ready" ? shelf.detail : undefined, connection: connectionKey});
  }

  function openChangeDialog(change: P4Changelist, mode: ChangeDialogRequest["mode"]) {
    setChangeDialog({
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

  function rowsInOrder() {
    const rows: PendingDragFile[] = [];
    for (const change of p4.pending) {
      if (!openChanges.has(change.id)) continue;
      for (const file of change.files) {
        if (!file.shelved) rows.push({ change: change.id, path: file.depotPath, shelved: false });
      }
      if (shelvedOpen.has(change.id)) {
        const shelf = p4.pendingShelves[change.id];
        if (shelf?.status === "ready") {
          for (const file of shelf.detail.files) rows.push({ change: change.id, path: file.depotPath, shelved: true });
        }
      }
    }
    return rows;
  }

  function pickFile(event: MouseEvent, file: PendingDragFile) {
    if (didDrag.current) return;
    const key = rowKey(file);
    if (event.shiftKey && anchor.current && !searchView.active) {
      const ordered = rowsInOrder().map(rowKey);
      const start = ordered.indexOf(anchor.current);
      const end = ordered.indexOf(key);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        setPicked(new Set(ordered.slice(from, to + 1)));
        chooseFile(file.change, file.path, file.shelved);
        return;
      }
    }
    if (event.metaKey || event.ctrlKey) {
      setPicked(current => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    } else {
      setPicked(new Set([key]));
    }
    anchor.current = key;
    chooseFile(file.change, file.path, file.shelved);
  }

  useEffect(() => {
    return () => {
      pointerDrag.current?.();
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, []);

  function beginPointer(event: ReactPointerEvent, file: PendingDragFile) {
    if (event.button !== 0 || p4.busy || searchView.active) return;
    pointerDrag.current?.();
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!dragging) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dx * dx + dy * dy < 16) return;
        dragging = true;
        didDrag.current = true;
        const key = rowKey(file);
        const chosen = picked.has(key)
          ? rowsInOrder().filter((row) => row.shelved === file.shelved && picked.has(rowKey(row)))
          : [file];
        dragFiles.current = chosen.length > 0 ? chosen : [file];
        setDragKind(file.shelved ? "shelf" : "open");
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
      }
      const next = highlightAt(ev.clientX, ev.clientY, dragFiles.current);
      setDropTarget((current) => (current === next ? current : next));
    };

    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      stop();
      const files = dragFiles.current;
      const target = dragging && ev.type === "pointerup" ? zoneAt(ev.clientX, ev.clientY) : null;
      dragFiles.current = null;
      setDragKind(null);
      setDropTarget(null);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.setTimeout(() => {
        didDrag.current = false;
      }, 0);
      if (!dragging || !files || !target || !acceptsDrop(files, target.change, target.shelf)) return;
      if (target.shelf) {
        setShelvedOpen((current) => new Set(current).add(target.change));
        setExpanded((current) => new Set(current ?? openChanges).add(target.change));
      }
      setPicked(new Set());
      void p4.placeFiles(files, target.change, target.shelf);
    };

    const stop = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      if (pointerDrag.current === stop) pointerDrag.current = null;
    };

    pointerDrag.current = stop;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
  }

  async function localPathFor(path: string) {
    if (!p4.connection) return null;
    if (!path.startsWith("//")) return path;
    try {
      return (await p4Api.locate(p4.connection, path)).local;
    } catch (caught) {
      const message = errorMessage(caught);
      if (message && message !== "Login cancelled") notifyP4Error(message);
      return null;
    }
  }

  async function openDepotFileInEditor(path: string) {
    const local = await localPathFor(path);
    if (!local) {
      toast.error(t("p4.thatPathIsNotInThisWorkspace"));
      return;
    }
    try {
      await gitApi.openInEditor(local);
    } catch (caught) {
      const message = errorMessage(caught);
      if (message && message !== "Login cancelled") notifyP4Error(message);
    }
  }

  async function revealDepotFile(path: string) {
    const local = await localPathFor(path);
    if (!local) {
      toast.error(t("p4.thatPathIsNotInThisWorkspace"));
      return;
    }
    try {
      await gitApi.revealInFileManager(local);
    } catch (caught) {
      const message = errorMessage(caught);
      if (message && message !== "Login cancelled") notifyP4Error(message);
    }
  }

  function openedMenu(entry: PendingFile, file: PendingDragFile) {
    const targets = openedSelection(p4.pending, picked, file, entry.action);
    const canShelve = targets.some((item) => item.change !== "default");
    const chosen = new Set(targets.map((item) => item.path));
    // The server refuses to submit a file that still needs resolving.
    const hasConflict = p4.pending.some((change) => change.files.some((item) => !item.shelved && chosen.has(item.depotPath) && item.status === "conflict"));
    return (
      <ContextMenuContent className="min-w-44">
        <ContextMenuItem onClick={() => void openDepotFileInEditor(file.path)}>
          <FilePenIcon />{t("git.ui.open_in_editor")}</ContextMenuItem>
        <ContextMenuItem onClick={() => void revealDepotFile(file.path)}>
          <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}</ContextMenuItem>
        <ContextMenuSeparator />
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
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={p4.busy}>
            <FolderInputIcon />{t("p4.moveToChangelist")}</ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-80 min-w-56 overflow-y-auto">
            {p4.pending.map((change) => (
              <ContextMenuItem
                key={change.id}
                disabled={p4.busy || targets.every((item) => item.change === change.id)}
                onSelect={() => moveOpened(targets, change.id)}
              >
                <span className="shrink-0 font-mono text-xs">{change.id === "default" ? t("p4.defaultChange") : change.id}</span>
                <span className="min-w-0 truncate text-muted-foreground">{changeSummary(change.description)}</span>
              </ContextMenuItem>
            ))}
            <ContextMenuSeparator />
            <ContextMenuItem disabled={p4.busy} onSelect={() => setFilesDialog({ mode: "move", files: targets.map((item) => ({ path: item.path, action: item.action })) })}>
              <PlusIcon />{t("p4.moveToNewChangelist")}</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem
          disabled={p4.busy || hasConflict}
          onSelect={() => setFilesDialog({ mode: "submit", files: targets.map((item) => ({ path: item.path, action: item.action })) })}
        >
          <SendIcon />{t("p4.submitSelectedFiles")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={p4.busy} onSelect={() => void p4.revertUnchanged({ paths: targets.map((item) => item.path) })}>
          <UndoDotIcon />{t("p4.revertUnchanged")}
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          disabled={p4.busy}
          onClick={() => {
            setRevertRequest({
              paths: targets.filter((item) => p4ActionStatus(item.action) !== "add").map((item) => item.path),
              wipe: targets.filter((item) => p4ActionStatus(item.action) === "add").map((item) => item.path),
            });
          }}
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

  function moveOpened(files: { change: string; path: string }[], target: string) {
    setExpanded((current) => new Set(current ?? openChanges).add(target));
    setPicked(new Set());
    void p4.placeFiles(files.map((item) => ({ ...item, shelved: false })), target, false);
  }

  async function shelveOpened(files: { change: string; path: string }[]) {
    const ok = await p4.shelveFiles(files);
    if (!ok) return;
    setShelvedOpen((current) => {
      const next = new Set(current);
      for (const file of files) {
        if (file.change !== "default") next.add(file.change);
      }
      return next;
    });
    setExpanded((current) => {
      const next = new Set(current ?? openChanges);
      for (const file of files) {
        if (file.change !== "default") next.add(file.change);
      }
      return next;
    });
    setPicked(new Set());
  }

  const searching = searchView.active;
  const rows = searching
    ? searchView.changes.map((entry) => ({
        change: entry.change,
        open: !searchCollapsed.has(entry.change.id),
        opened: entry.opened,
        showShelf: entry.showShelf,
        shelfOpen: !searchShelfCollapsed.has(entry.change.id),
        shelvedFiles: entry.shelved,
      }))
    : p4.pending.map((change) => ({
        change,
        open: openChanges.has(change.id),
        opened: change.files,
        showShelf: openChanges.has(change.id) && change.id !== "default",
        shelfOpen: shelvedOpen.has(change.id),
        shelvedFiles: [] as PendingFile[],
      }));

  return (
    <>
      <ResizablePanelGroup orientation="horizontal" className="min-h-0 min-w-0 flex-1">
        <ResizablePanel id="p4-pending-tree" defaultSize="26%" minSize="26%" maxSize="68%">
          <div ref={panelRef} data-pane-search="" className="absolute inset-0 flex min-h-0 flex-col">
            <div className="flex h-10 shrink-0 items-center justify-between border-b px-3">
              <span className="text-sm font-medium">{t("p4.pending")}</span>
              <Button type="button" size="xs" variant="ghost" disabled={p4.busy} onClick={() => setCreating(true)}>
                <PlusIcon />{t("p4.new")}</Button>
            </div>
            <div className="flex h-9 shrink-0 items-center justify-end gap-1 border-b px-2">
              <HoverTip label={`${t("p4.fileSearch.find")} (${formatCombo({ key: "f", mod: true })})`}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant={searchOpen ? "secondary" : "ghost"}
                  aria-label={t("p4.fileSearch.find")}
                  aria-pressed={searchOpen}
                  onClick={() => (searchOpen ? closeSearch() : openSearch())}
                >
                  <SearchIcon />
                </Button>
              </HoverTip>
            </div>
            {searchOpen ? (
              <FileSearchBar
                ns="p4.fileSearch"
                query={searchQuery}
                onQueryChange={changeSearchQuery}
                matchCase={searchCase}
                onToggleCase={() => { setSearchCase((value) => !value); setMatchIndex(0); }}
                position={matchCount > 0 ? Math.min(matchIndex, matchCount - 1) : -1}
                total={matchCount}
                onStep={stepSearch}
                onClose={closeSearch}
              />
            ) : null}
            <div ref={setFileViewport} className={cn("min-h-0 flex-1 overflow-auto px-1 py-1", dragKind && "[&_*]:cursor-grabbing")}>
              <div>
              {searching && rows.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs text-muted-foreground" role="status">{t("p4.fileSearch.noMatches")}</div>
              ) : rows.map((row) => {
                const { change, open, opened: changeOpened, showShelf, shelfOpen, shelvedFiles } = row;
                const shelf = p4.pendingShelves[change.id];
                const summary = changeSummary(change.description);
                const active = change.id === p4.selectedChange;
                const selectedPath = active ? p4.selectedFile : null;
                return (
                  <div key={change.id}>
                    <ContextMenu>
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
                            aria-label={open ? t("p4.collapseChangelist") : t("p4.expandChangelist")}
                            onClick={() => {
                              if (didDrag.current) return;
                              toggleChangeRow(change.id);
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
                            <ChangeBadge id={change.id} opened={changeOpened.length > 0 || !!change.stream} shelved={change.shelved} conflict={changeOpened.some(file => file.status === "conflict")} />
                            <span className="min-w-0 flex-1 truncate text-xs">{summary || t("p4.noDescription")}</span>
                          </button>
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="min-w-56">
                        <ContextMenuItem
                          disabled={p4.busy || changeOpened.length === 0 && !change.stream}
                          onClick={() => openChangeDialog(change, "submit")}
                        >
                          <SendIcon />{t("p4.submitChangelist")}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          disabled={p4.busy || change.id === "default" || changeOpened.length === 0 && !change.stream}
                          onClick={() => {
                            p4.selectChange(change.id);
                            void p4.shelveSelected();
                          }}
                        >
                          <ArchiveIcon />{t("p4.shelve")}</ContextMenuItem>
                        <ContextMenuItem disabled={p4.busy || !change.shelved} onSelect={() => openChangeDialog(change, "submitShelf")}>
                          <SendIcon />{t("p4.submitShelf")}
                        </ContextMenuItem>
                        <ContextMenuItem disabled={p4.busy || !change.shelved} onSelect={() => { p4.selectChange(change.id); setDeletingShelf(true); }}>
                          <Trash2Icon />{t("p4.deleteShelf")}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem disabled={p4.busy || changeOpened.length === 0} onSelect={() => void p4.revertUnchanged({changeId: change.id})}>
                          <UndoDotIcon />{t("p4.revertUnchanged")}
                        </ContextMenuItem>
                        <ContextMenuItem
                          variant="destructive"
                          disabled={p4.busy || changeOpened.length === 0}
                          onClick={() => setRevertRequest({
                            changeId: change.id,
                            paths: changeOpened.map((file) => file.depotPath),
                            wipe: [],
                          })}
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
                          <ContextMenuItem variant="destructive" disabled={p4.busy} onClick={() => { setDeletingChange(change.id); setDeleteFailed(false); }}>
                            <Trash2Icon />{t("p4.deleteChange.action")}
                          </ContextMenuItem>
                        ) : null}
                      </ContextMenuContent>
                    </ContextMenu>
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
                            files={changeOpened}
                            viewport={fileViewport}
                            picked={picked}
                            selectedPath={selectedPath}
                            selectedShelved={p4.selectedShelved}
                            className="pl-7"
                            onSelect={(event, path) => pickFile(event, { change: change.id, path, shelved: false })}
                            onPointerDown={beginPointer}
                            onOpenFile={(file) => void openDepotFileInEditor(file.path)}
                            onContextMenu={(file) => {
                              const key = rowKey(file);
                              if (picked.has(key)) return;
                              setPicked(new Set([key]));
                              anchor.current = key;
                              chooseFile(file.change, file.path, false);
                            }}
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
                              open={shelfOpen} load={loadPendingShelf}
                              onToggle={() => { if (!didDrag.current) toggleShelfRow(change.id); }}
                              onUnshelve={() => openRestore(change.id)}
                              onDelete={() => { p4.selectChange(change.id); setDeletingShelf(true); }}
                              onStream={path => setStreamDiff({kind: "shelf", path, change: change.id})}
                            >
                              <PendingFiles
                                changeId={change.id} files={searching ? shelvedFiles : shelf?.status === "ready" ? shelf.detail.files : []}
                                viewport={fileViewport}
                                picked={picked} selectedPath={selectedPath} selectedShelved={p4.selectedShelved}
                                className="pl-12" onPointerDown={beginPointer}
                                onSelect={(event, path) => pickFile(event, { change: change.id, path, shelved: true })}
                                menu={(_, file) => <ContextMenuContent><ContextMenuItem disabled={p4.busy} onSelect={() => {
                                  const paths = picked.has(rowKey(file)) ? rowsInOrder().filter(row => row.shelved && row.change === change.id && picked.has(rowKey(row))).map(row => row.path) : [file.path];
                                  openRestore(change.id, paths);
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
          openedCount={dialogChange?.files.filter((file) => !file.shelved).length ?? 0}
          openedStream={Boolean(dialogChange?.stream)}
          shelved={Boolean(dialogChange?.shelved)}
          conflict={dialogChange?.files.some(file => file.status === "conflict")}
          onManageShelf={() => {p4.selectChange(changeDialog.id); setChangeDialog(null); setDeletingShelf(true);}}
          available={!!dialogChange}
          files={dialogFiles}
          filesError={dialogShelf?.status === "error" ? dialogShelf.message : null}
          busy={p4.busy}
          onConfirm={(description) => changeDialog.mode === "submit"
            ? p4.submitChange(changeDialog.id, description)
            : changeDialog.mode === "submitShelf" ? p4.submitShelf(changeDialog.id, description)
            : p4.saveChange(changeDialog.id, description)}
          onClose={() => setChangeDialog(null)}
        />
      ) : null}
      <NewChangeDialog
        open={creating}
        busy={p4.busy}
        onOpenChange={setCreating}
        onCreate={p4.createChange}
      />
      <NewChangeDialog
        open={filesDialog?.mode === "move"}
        busy={p4.busy}
        title={t("p4.moveToNewChangelist")}
        hint={t("p4.movesTheseFilesIntoANewChangelist")}
        action={t("p4.createAndMove")}
        busyAction={t("p4.moving")}
        onOpenChange={(open) => { if (!open) setFilesDialog(null); }}
        onCreate={async (description) => {
          if (!filesDialog) return false;
          const done = await p4.placeInNewChange(filesDialog.files.map((file) => file.path), description);
          if (done) setPicked(new Set());
          return done;
        }}
      />
      {filesDialog?.mode === "submit" ? (
        <P4SubmitFilesDialog
          files={filesDialog.files}
          busy={p4.busy}
          onClose={() => setFilesDialog(null)}
          onConfirm={async (description) => {
            const done = await p4.submitFiles(filesDialog.files.map((file) => file.path), description);
            if (done) setPicked(new Set());
            return done;
          }}
        />
      ) : null}
      <Dialog open={deletingChange !== null} onOpenChange={(open) => !open && !p4.busy && setDeletingChange(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("p4.deleteChange.title", { id: deletingChange })}</DialogTitle>
            <DialogDescription>{t("p4.deleteChange.description")}</DialogDescription>
          </DialogHeader>
          {deleteFailed ? <p role="alert" className="text-sm text-destructive">{t("p4.deleteChange.failed")}</p> : null}
          <DialogFooter>
            <Button variant="outline" disabled={p4.busy} onClick={() => setDeletingChange(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" disabled={p4.busy || !canDeleteChange} onClick={async () => {
              if (!deletingChange || p4.busy || !canDeleteChange) return;
              setDeleteFailed(false);
              if (await p4.deleteChange(deletingChange)) setDeletingChange(null);
              else setDeleteFailed(true);
            }}>{p4.busy ? <Loader2Icon className="animate-spin" /> : null}{t("p4.deleteChange.action")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RevertDialog
        key={revertRequest ? JSON.stringify(revertRequest) : "closed"}
        request={revertRequest}
        busy={p4.busy}
        onOpenChange={(open) => !open && setRevertRequest(null)}
        onConfirm={async () => {
          const request = revertRequest;
          if (!request) return false;
          const reverted = await p4.revertPaths(request.paths, request.wipe);
          if (reverted) {
            setRevertRequest(null);
            setPicked(new Set());
          }
          return reverted;
        }}
      />
      <DeleteShelfDialog
        open={deletingShelf}
        changeId={p4.selectedChange}
        onOpenChange={setDeletingShelf}
        onConfirm={() => {
          setDeletingShelf(false);
          void p4.deleteSelectedShelf();
        }}
      />
    </>
  );
}

type RevertRequest = { paths: string[]; wipe: string[]; changeId?: string };

function zoneAt(x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  const zone = hit instanceof Element ? hit.closest("[data-drop]") : null;
  if (!(zone instanceof HTMLElement)) return null;
  const kind = zone.dataset.drop;
  const change = zone.dataset.change;
  if ((kind !== "open" && kind !== "shelf") || !change) return null;
  return { change, shelf: kind === "shelf" };
}

function highlightAt(x: number, y: number, files: PendingDragFile[] | null) {
  const target = zoneAt(x, y);
  if (!target || !acceptsDrop(files, target.change, target.shelf)) return null;
  return `${target.shelf ? "shelf" : "open"}:${target.change}`;
}

function acceptsDrop(files: PendingDragFile[] | null, targetChange: string, shelf: boolean) {
  if (!files || files.length === 0) return false;
  const shelved = files[0].shelved;
  if (files.some((file) => file.shelved !== shelved)) return false;
  if (shelf && targetChange === "default") return false;
  if (shelf && shelved && files.every((file) => file.change === targetChange)) return false;
  if (!shelf && !shelved && files.every((file) => file.change === targetChange)) return false;
  return true;
}

function NewChangeDialog({
  open,
  busy,
  title,
  hint,
  action,
  busyAction,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  busy: boolean;
  title?: string;
  hint?: string;
  action?: string;
  busyAction?: string;
  onOpenChange: (open: boolean) => void;
  onCreate: (description: string) => Promise<boolean>;
}) {
  useTranslation();
  const [description, setDescription] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) setDescription("");
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title ?? t("p4.newChangelist")}</DialogTitle>
          <DialogDescription>{hint ?? t("p4.createsAnEmptyNumberedChangelistOnThisClient")}</DialogDescription>
        </DialogHeader>
        <Textarea
          value={description}
          disabled={busy}
          autoFocus
          placeholder={t("p4.description")}
          onChange={(event) => setDescription(event.target.value)}
        />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("p4.cancel")}</Button>
          <Button
            type="button"
            disabled={busy || !description.trim()}
            onClick={async () => {
              if (!await onCreate(description.trim())) return;
              setDescription("");
              onOpenChange(false);
            }}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : null}
            {busy ? busyAction ?? t("p4.creating") : action ?? t("p4.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteShelfDialog({
  open,
  changeId,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  changeId: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("p4.deleteShelfTitle", { id: changeId })}</DialogTitle>
          <DialogDescription>{t("p4.thisRemovesTheShelvedFilesForThisChangelistFromTheServerOpenedFilesStayInTheWorkspace")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("p4.cancel")}</Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>{t("p4.delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RevertDialog({
  request,
  busy,
  onOpenChange,
  onConfirm,
}: {
  request: RevertRequest | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<boolean>;
}) {
  useTranslation();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const restored = request?.paths.length ?? 0;
  const wiped = request?.wipe.length ?? 0;
  const count = restored + wiped;
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !running.current && onOpenChange(open)}>
      <DialogContent className="sm:max-w-md" showCloseButton={!working}>
        <DialogHeader>
          <DialogTitle>{request?.changeId
            ? t("p4.changeDialog.revertTitle", { id: request.changeId === "default" ? t("p4.defaultChange") : request.changeId })
            : t("p4.revertTitle", { count })}</DialogTitle>
          <DialogDescription>
            {request?.changeId
              ? t("p4.changeDialog.revertDescription", { count })
              : wiped === 0
              ? t("p4.thisDiscardsTheOpenedChangesAndRestoresTheHaveRevisionAShelfOnTheServerIsLeftInPlace")
              : restored === 0
                ? t("p4.thisRemovesTheAddedFilesFromTheChangelistAndDeletesThemFromDisk")
                : t("p4.addedFilesAreDeletedFromDiskOtherOpenedFilesGoBackToTheRevisionYouHave")}
          </DialogDescription>
        </DialogHeader>
        {failed ? <p role="alert" className="text-sm text-destructive">{t("p4.changeDialog.revertFailed")}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={working} onClick={() => onOpenChange(false)}>{t("p4.cancel")}</Button>
          <Button type="button" variant="destructive" disabled={busy || working || count === 0} onClick={async () => {
            if (busy || running.current || count === 0) return;
            running.current = true;
            setWorking(true);
            setFailed(false);
            try {
              if (!await onConfirm()) setFailed(true);
            } finally {
              running.current = false;
              setWorking(false);
            }
          }}>{working ? <Loader2Icon className="animate-spin" /> : null}{t(working ? "p4.reverting" : "p4.revert")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
