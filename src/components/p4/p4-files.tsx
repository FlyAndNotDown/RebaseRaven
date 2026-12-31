import { isImagePath } from "@/components/image-diff";
import { AuthorToggle, FileViewSwitch, type FileView } from "@/components/file-view-switch";
import { PathLabel } from "@/components/path-label";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ArrowRightLeftIcon, BrushCleaningIcon, DownloadIcon, FilePenIcon, FolderIcon, FolderOpenIcon, FolderSearchIcon, FolderTreeIcon, GitMergeIcon, HistoryIcon, ListChecksIcon, PlusIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { VirtualFileTree, FileTreeFilter, FileTreeRoot, FilteredFileTree, type FileTreeEntry } from "@/components/file-tree";
import { FileStatusIcon } from "@/components/file-status-icon";
import { FileStatusTip } from "@/components/p4/file-status-tip";
import { P4GetRevisionDialog, type P4RevisionTarget } from "@/components/p4/p4-get-revision-dialog";
import { P4MoveDialog } from "@/components/p4/p4-move-dialog";
import { P4OperationDialog } from "@/components/p4/p4-operation-dialog";
import type { P4OperationKind } from "@/lib/p4-operation-preview";
import { t, useTranslation } from "@/i18n";
import { P4FileHistory } from "@/components/p4/p4-file-history";
import { P4FileView } from "@/components/p4/p4-file-view";
import { P4DirectoryHistory } from "@/components/p4/p4-directory-history";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { FileTreeSkeleton } from "@/components/skeletons";
import { foldRepoPath, normalizeRepoPath, pathsIgnoreCase, sameRepoPath } from "@/lib/format";
import { notifyP4Error } from "@/lib/p4-output-notice";
import { errorMessage, gitApi, isCancelled } from "@/lib/git";
import { joinRoot, rootFolderName, trimRootSeparators, type SearchNode } from "@/lib/file-search";
import { p4Api, p4FileStatus, relativeToRoot, workspaceFilePath } from "@/lib/p4";
import { p4DisplayText } from "@/lib/p4-display";
import { useWorkspaceSearch } from "./use-workspace-search";
import { Button } from "@/components/ui/button";
import { useFileQuery } from "@/lib/use-file-query";
import { useP4Pick } from "@/state/p4-context";
import { setAnalyticsP4FilesMode } from "@/state/analytics-screen";
import type { P4Connection, P4DirEntry, P4EntryStatus } from "@/types/p4";

import { DirectoryQueue } from "@/lib/directory-queue";
import { refreshDirectories } from "@/lib/p4-directory-refresh";
import { useTreeCache, type P4TreeEntry } from "./p4-tree-cache";

export function P4Files() {
  const { t } = useTranslation();
  const p4 = useP4Pick([
    "busy", "connection", "fileAction", "filesEpoch", "listDepot",
    "listDir", "openClean", "openIntegration", "reconcile", "sync",
  ]);
  const [moving, setMoving] = useState<string | null>(null);
  const [operation, setOperation] = useState<{ kind: P4OperationKind; path: string; depot: boolean } | null>(null);
  const root = p4.connection?.root ?? "";
  const workspaceRoot: FileTreeEntry = { path: root, name: rootFolderName(root) || root, dir: true };
  const depotRoot: FileTreeEntry = { path: "//", name: "//", dir: true };
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"workspace" | "depot">("workspace");
  useEffect(() => { setAnalyticsP4FilesMode(mode); }, [mode]);
  useEffect(() => () => { setAnalyticsP4FilesMode("workspace"); }, []);
  const connection = p4.connection;
  const connectionKey = JSON.stringify(connection);
  const searchFiles = useCallback(
    async (needle: string, signal: AbortSignal) => {
      if (!connection) return { hits: [], truncated: false, scope: "" };
      try {
        return await p4Api.searchDepot(connection, needle, signal);
      } catch (caught) {
        if (signal.aborted) throw caught;
        const message = errorMessage(caught);
        if (message && message !== "Login cancelled" && !isCancelled(caught)) notifyP4Error(message);
        throw caught;
      }
    },
    [connection],
  );
  const depotQuery = useFileQuery(connectionKey, mode === "depot" ? query : "", searchFiles, 450);
  const workspaceQuery = useWorkspaceSearch(mode === "workspace" ? connection : null, query);
  const fileQuery = mode === "depot" ? depotQuery : workspaceQuery;
  const searchKey = JSON.stringify([connectionKey, mode, query.trim()]);
  // Keep one queue across result trees. Native reads from a previous search
  // occupy their slots until they settle, even after the tree is unmounted.
  const [searchReads] = useState(() => new DirectoryQueue<P4TreeEntry[]>());
  useLayoutEffect(() => () => searchReads.reset(), [searchKey, searchReads]);

  async function loadSearchDirectory(path: string) {
    if (!connection) return null;
    const { signal } = searchReads;
    try {
      return await searchReads.run(path, async active => {
        const depot = mode === "depot";
        const next = depot
          ? await p4.listDepot(path)
          : await p4.listDir(relativeToRoot(root, path));
        active.throwIfAborted();
        const shown = next.map(presentFile);
        const statuses = await p4Api.listingStatus(connection, path, depot).catch(() => []);
        active.throwIfAborted();
        return mergeListingStatus(shown, statuses, depot);
      });
    } catch (caught) {
      if (signal.aborted || isCancelled(caught)) return null;
      const message = errorMessage(caught);
      if (message && message !== "Login cancelled") notifyP4Error(message);
      return null;
    }
  }

  const searchNodes = useMemo<SearchNode[]>(() => {
    if (!fileQuery.result) return [];
    return fileQuery.result.hits
      .map((hit) => ({
        relative: mode === "depot" ? hit.path.replace(/^\/+/, "") : relativeToRoot(root, hit.path),
        dir: hit.dir,
        ignored: hit.ignored,
        status: hit.status,
        detail: hit.detail,
      }))
      .filter((node) => node.relative);
  }, [fileQuery.result, mode, root]);
  const searchPath = useCallback((relative: string) => mode === "depot" ? depotPath(relative) : joinRoot(root, relative), [mode, root]);
  const [seenModes, setSeenModes] = useState(() => new Set<"workspace" | "depot">([mode]));
  if (!seenModes.has(mode)) setSeenModes((current) => new Set(current).add(mode));
  const [revisionTarget, setRevisionTarget] = useState<Extract<P4RevisionTarget, { path: string }> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<FileTreeEntry>();
  const [selectedIsFile, setSelectedIsFile] = useState(false);
  const [authors, setAuthors] = useState(true);
  const [fileView, setFileView] = useState<FileView>("browse");
  const revealId = useRef(0);
  const [reveal, setReveal] = useState<TreeReveal | null>(null);

  useLayoutEffect(() => () => { revealId.current++; }, [connectionKey]);

  function cancelReveal() {
    revealId.current++;
    setReveal(null);
  }

  function selectPath(path: string, file: boolean) {
    cancelReveal();
    setSelected(path);
    setSelectedIsFile(file);
  }
  function choose(path: string) { selectPath(path, true); }
  function chooseDirectory(path: string) { selectPath(path, false); }

  function revealPath(next: TreeReveal) {
    setQuery("");
    setMode(next.mode);
    setReveal(next);
    setSelected(next.path);
    setSelectedIsFile(!next.dir);
  }

  async function revealLocation(entry: FileTreeEntry, target: "workspace" | "depot") {
    if (!connection) return;
    const id = ++revealId.current;
    setReveal(null);
    try {
      const located = await p4Api.locate(connection, entry.path);
      if (id !== revealId.current) return;
      const path = target === "depot" ? located.depot : located.local;
      if (!path) {
        toast.error(t("p4.thatPathIsNotInThisWorkspace"));
        return;
      }
      revealPath({ id, mode: target, path, dir: entry.dir });
    } catch (caught) {
      if (id !== revealId.current || isCancelled(caught)) return;
      const message = errorMessage(caught);
      if (message && message !== "Login cancelled") notifyP4Error(message);
    }
  }

  async function showInExplorer(entry: FileTreeEntry) {
    if (!connection) return;
    try {
      const local = entry.path.startsWith("//") ? (await p4Api.locate(connection, entry.path)).local : entry.path;
      if (!local) {
        toast.error(t("p4.thatPathIsNotInThisWorkspace"));
        return;
      }
      if (entry.dir) await gitApi.openInFileManager(local);
      else await gitApi.revealInFileManager(local);
    } catch (caught) {
      const message = errorMessage(caught);
      if (message && message !== "Login cancelled") notifyP4Error(message);
    }
  }

  function fileMenu(entry: FileTreeEntry) {
    if (entry.path === "//") return <ContextMenuContent>
      <ContextMenuItem onSelect={() => chooseDirectory(entry.path)}><HistoryIcon />{t("git-files.history")}</ContextMenuItem>
    </ContextMenuContent>;
    const path = p4TreeTarget(entry.path, entry.dir);
    function integrateDirectory() {
      if (!connection) return;
      if (mode === "depot") return p4.openIntegration({ source: path });
      const relative = relativeToRoot(root, entry.path);
      if (!relative && !sameRepoPath(root, entry.path)) {
        toast.error(t("p4.thatPathIsNotInThisWorkspace"));
        return;
      }
      const clientPath = joinRoot(`//${connection.client}`, relative);
      p4.openIntegration({ target: joinRoot(clientPath, "...") });
    }
    return (
      <ContextMenuContent className="min-w-60">
        <ContextMenuItem disabled={p4.busy} onClick={() => void p4.sync([path])}>
          <DownloadIcon />{t("p4.getLatest")}</ContextMenuItem>
        <ContextMenuItem disabled={p4.busy} onSelect={() => setRevisionTarget({ path: entry.path, recursive: entry.dir })}>
          <HistoryIcon />{t("p4.getRevision")}</ContextMenuItem>
        {entry.dir ? (
          <ContextMenuItem disabled={p4.busy} onClick={integrateDirectory}>
            <GitMergeIcon />{t("p4.integration.title")}
          </ContextMenuItem>
        ) : null}
        {entry.dir && mode === "workspace" ? <>
          <ContextMenuItem disabled={p4.busy} onClick={() => void p4.reconcile(entry.path)}><ListChecksIcon />{t("p4.reconcileReview.menu")}</ContextMenuItem>
          <ContextMenuItem disabled={p4.busy} onClick={() => p4.openClean(entry.path)}><BrushCleaningIcon />{t("p4.clean.menu")}</ContextMenuItem>
        </> : null}
        {!entry.dir ? <>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={p4.busy} onClick={() => setOperation({ kind: "integrate", path: entry.path, depot: mode === "depot" })}>
            <GitMergeIcon />{t(mode === "workspace" ? "p4-operations.integrate.intoMenu" : "p4-operations.integrate.title")}
          </ContextMenuItem>
          {mode === "workspace" ? <ContextMenuItem disabled={p4.busy} onClick={() => setOperation({ kind: "undo", path: entry.path, depot: false })}>
            <Undo2Icon />{t("p4-operations.undo.title")}
          </ContextMenuItem> : null}
        </> : null}
        <ContextMenuSeparator />
        <ContextMenuItem disabled={p4.busy} onClick={() => void p4.fileAction("edit", [path])}>
          <FilePenIcon />{t("p4.checkOut")}</ContextMenuItem>
        <ContextMenuItem disabled={p4.busy} onClick={() => void p4.fileAction("add", [path])}>
          <PlusIcon />{t("p4.markForAdd")}</ContextMenuItem>
        {mode === "workspace" && !entry.dir ? (
          <ContextMenuItem disabled={p4.busy} onClick={() => setMoving(entry.path)}>
            <ArrowRightLeftIcon />{t("p4.move.title")}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem disabled={p4.busy} onClick={() => void p4.fileAction("delete", [path])}>
          <Trash2Icon />{t("p4.markForDelete")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <FolderSearchIcon />{t("p4.showIn")}</ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-40">
            {mode === "workspace" ? (
              <ContextMenuItem onClick={() => void revealLocation(entry, "depot")}>
                <FolderTreeIcon />{t("p4.depot")}</ContextMenuItem>
            ) : (
              <ContextMenuItem onClick={() => void revealLocation(entry, "workspace")}>
                <FolderIcon />{t("p4.workspace")}</ContextMenuItem>
            )}
            <ContextMenuItem onClick={() => void showInExplorer(entry)}>
              <FolderOpenIcon />{t("p4.fileExplorer")}</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
      </ContextMenuContent>
    );
  }

  return (
    <>
      {moving ? <P4MoveDialog key={`${connectionKey}:${moving}`} source={moving} onClose={() => setMoving(null)} onMoved={(destination) => {
        const path = workspaceFilePath(root, destination);
        revealPath({ id: ++revealId.current, mode: "workspace", path, dir: false });
      }} /> : null}
      {operation ? <P4OperationDialog key={`${connectionKey}:${operation.kind}:${operation.path}`} operation={operation.kind} path={operation.path} depot={operation.depot} onClose={() => setOperation(null)} /> : null}
      <ResizablePanelGroup orientation="horizontal" className="min-h-0 min-w-0 flex-1">
      <ResizablePanel id="p4-tree" defaultSize="28%" minSize="18%" maxSize="46%">
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <FileTreeFilter
            title={mode === "depot" ? t("p4.depot") : t("p4.workspace")}
            query={query}
            onQuery={value => { cancelReveal(); setQuery(value); }}
            placeholder={mode === "depot" ? t("p4.nameOrDepotname") : t("p4.filterFiles")}
            leading={<TreeMode mode={mode} onMode={value => { cancelReveal(); setMode(value); }} />}
          />
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden py-1">
            {root ? (
              <>
                <div className={fileQuery.active || mode !== "workspace" ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
                  {seenModes.has("workspace") ? (
                    <FileTreeRoot key={connectionKey} entry={workspaceRoot} selected={selected} onOpenDirectory={chooseDirectory} menu={fileMenu} revealKey={reveal?.mode === "workspace" ? reveal.id : undefined}>
                    <P4DirectoryTree
                      mode="workspace"
                      key={connectionKey}
                      selected={selected}
                      onSelectedEntry={!fileQuery.active && mode === "workspace" ? setSelectedEntry : undefined}
                      onSelect={choose}
                      onSelectDirectory={chooseDirectory}
                      onResolved={setSelected}
                      reveal={reveal?.mode === "workspace" ? reveal : null}
                      menu={fileMenu}
                    />
                    </FileTreeRoot>
                  ) : null}
                </div>
                <div className={fileQuery.active || mode !== "depot" ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
                  {seenModes.has("depot") ? (
                    <FileTreeRoot key={connectionKey} entry={depotRoot} selected={selected} onOpenDirectory={chooseDirectory} menu={fileMenu} revealKey={reveal?.mode === "depot" ? reveal.id : undefined}>
                    <P4DirectoryTree
                      mode="depot"
                      key={connectionKey}
                      selected={selected}
                      onSelectedEntry={!fileQuery.active && mode === "depot" ? setSelectedEntry : undefined}
                      onSelect={choose}
                      onSelectDirectory={chooseDirectory}
                      onResolved={setSelected}
                      reveal={reveal?.mode === "depot" ? reveal : null}
                      menu={fileMenu}
                    />
                    </FileTreeRoot>
                  ) : null}
                </div>
                {fileQuery.active ? (
                  <FileTreeRoot key={`${mode}:${root}`} entry={mode === "depot" ? depotRoot : workspaceRoot} selected={selected} onOpenDirectory={chooseDirectory} menu={fileMenu} revealKey={query}>
                  {
                    fileQuery.searching ? (
                    <FileTreeSkeleton depth={1} label={t("p4.searchingFiles")} />
                  ) : (
                    <>
                      {fileQuery.result?.scope ? (
                        <p className="px-3 py-1 text-[11px] text-muted-foreground">{p4DisplayText(fileQuery.result.scope)}</p>
                      ) : null}
                      {mode === "depot" && fileQuery.result?.truncated ? (
                        <p className="px-3 py-1 text-[11px] text-muted-foreground">{t("p4.showingTheFirst200Matches")}</p>
                      ) : null}
                      {fileQuery.result && fileQuery.result.hits.length === 0 ? (
                        !fileQuery.result.scope || fileQuery.result.scope.startsWith("In ") ? (
                          <p className="px-3 py-2 text-xs text-muted-foreground">{t("p4.noMatchingFiles")}</p>
                        ) : null
                      ) : (
                      <FilteredFileTree
                        key={searchKey}
                        depth={1}
                        nodes={searchNodes}
                        toPath={searchPath}
                        selected={selected}
                        onSelectedEntry={setSelectedEntry}
                        onOpenFile={choose}
                        onOpenDirectory={chooseDirectory}
                        decorate={decorateSearchEntry}
                        onLoadDir={loadSearchDirectory}
                        menu={fileMenu}
                      />
                      )}
                      {mode === "workspace" && fileQuery.result?.truncated && <Button size="xs" variant="ghost" disabled={!workspaceQuery.next} onClick={workspaceQuery.next}>{t("common.loadMore")}</Button>}
                    </>
                  )
                  }
                  </FileTreeRoot>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="p4-file-main" defaultSize="72%" minSize="40%">
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
            {selected && selectedIsFile && <FileStatusIcon status={selectedEntry?.path === selected ? selectedEntry.status : undefined} withTip />}
            {selected ? (
              <PathLabel path={shownPath(mode, root, selected)} className="flex-1 text-xs" />
            ) : (
              <span className="truncate font-mono text-xs">{t("p4.selectAFileOrFolder")}</span>
            )}
            {selected && selectedIsFile && fileView === "browse" && !isImagePath(selected) &&
              <AuthorToggle visible={authors} onChange={setAuthors} />}
            {selected && selectedIsFile ? <FileViewSwitch value={fileView} onChange={setFileView} /> : null}
          </div>
          {selected ? (
            selectedIsFile ? fileView === "browse"
              ? <P4FileView authors={authors} key={`${connectionKey}:${selected}:${p4.filesEpoch}`} path={selected} />
              : <P4FileHistory key={`${connectionKey}:${selected}:${p4.filesEpoch}`} path={selected} />
            : <P4DirectoryHistory key={`${connectionKey}:${selected}:${p4.filesEpoch}`} path={selected} />
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">{t("p4.openAFileOrFolderToSeeItsHistory")}</div>
          )}
        </div>
      </ResizablePanel>
      </ResizablePanelGroup>
      {revisionTarget ? <P4GetRevisionDialog target={revisionTarget} onClose={() => setRevisionTarget(null)} /> : null}
    </>
  );
}

function useP4DirectoryTree(mode: "workspace" | "depot", reveal: TreeReveal | null, onResolved: (path: string) => void) {
  const { connection, listDir, listDepot, filesEpoch, changedFiles } = useP4Pick(["connection", "listDir", "listDepot", "filesEpoch", "changedFiles"]);
  const root = connection?.root ?? "";
  const depot = mode === "depot";
  const cache = useTreeCache(mode);
  const cached = connection ? cache?.get(connection) : undefined;
  const [entries, setEntries] = useState<Record<string, P4TreeEntry[]>>(() => cached?.epoch === filesEpoch ? cached.entries : {});
  const [open, setOpen] = useState<Set<string>>(() => new Set(cached?.open ?? []));
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set());
  const [reads] = useState(() => new DirectoryQueue<P4TreeEntry[]>());
  const [statuses] = useState(() => new DirectoryQueue<void>());
  const openRef = useRef(open);
  const [loadedEpoch, setLoadedEpoch] = useState(cached?.epoch === filesEpoch ? filesEpoch : undefined);
  const loadedRef = useRef(loadedEpoch);
  useLayoutEffect(() => {
    openRef.current = open;
    loadedRef.current = loadedEpoch;
    if (connection && entries[""]) {
      cache?.set(connection, { entries, open: [...open], epoch: loadedEpoch });
    }
  }, [cache, connection, entries, loadedEpoch, open]);

  const load = useCallback((path: string) => reads.run(path, async signal => {
    const names = (list: P4DirEntry[]) => {
      if (!signal.aborted) setEntries(current => current[path] ? current : { ...current, [path]: list.map(presentFile) });
    };
    const next = depot ? await listDepot(path) : await listDir(path ? relativeToRoot(root, path) : "", names);
    signal.throwIfAborted();
    const shown = next.map(presentFile);
    setEntries(current => ({ ...current, [path]: keepKnownStatus(current[path], shown) }));
    void statuses.run(path, status => annotateDirectory(path, depot, connection, setEntries, status)).catch(() => {});
    return shown;
  }), [connection, depot, listDepot, listDir, reads, root, statuses]);

  useLayoutEffect(() => {
    const { signal } = reads;
    const previous = loadedRef.current;
    const expanded = openRef.current;
    const scoped = !depot && previous === filesEpoch - 1;
    const paths = previous === filesEpoch ? [""] : refreshDirectories(root, expanded, scoped ? changedFiles : undefined);
    queueMicrotask(() => {
      if (signal.aborted) return;
      setLoading(new Set());
      setFailed(false);
      // Closed folders must not reuse stale children when they are expanded later.
      if (previous !== filesEpoch) {
        setEntries(current => Object.fromEntries(Object.entries(current).filter(([dir]) => !dir || expanded.has(dir))));
      }
    });
    void Promise.all(paths.map(path => load(path).catch(() => {
      if (!signal.aborted && !path) setFailed(true);
    }))).then(() => {
      if (!signal.aborted) setLoadedEpoch(filesEpoch);
    });
    return () => {
      // Keep expansion state, but never treat partially read or annotated rows as fresh.
      if (reads.busy || statuses.busy) {
        loadedRef.current = undefined;
        const snapshot = connection && cache?.get(connection);
        if (snapshot) snapshot.epoch = undefined;
      }
      reads.reset();
      statuses.reset();
    };
  }, [cache, changedFiles, connection, depot, filesEpoch, load, reads, root, statuses]);

  useRevealTree(reveal, load, setOpen, onResolved, filesEpoch);

  function expand(path: string) {
    setOpen(current => new Set(current).add(path));
  }
  function collapse(path: string) {
    setOpen(current => withoutPath(current, path));
  }

  async function loadChildren(path: string, onLoaded?: () => void, onFailure?: () => void) {
    if (loading.has(path)) return;
    if (entries[path]) {
      onLoaded?.();
      return;
    }
    const { signal } = reads;
    setLoading(current => new Set(current).add(path));
    try {
      await load(path);
      if (!signal.aborted) onLoaded?.();
    } catch {
      if (!signal.aborted) onFailure?.();
    } finally {
      if (!signal.aborted) setLoading(current => withoutPath(current, path));
    }
  }

  return { entries, open, loading, failed, expand, collapse, loadChildren, isPending: (path: string) => loading.has(path) };
}

function withoutPath(paths: ReadonlySet<string>, path: string) {
  const next = new Set(paths);
  next.delete(path);
  return next;
}

function P4DirectoryTree({
  mode,
  selected,
  onSelectedEntry,
  onSelect,
  onSelectDirectory,
  onResolved,
  reveal,
  menu,
}: {
  mode: "workspace" | "depot";
  selected: string | null;
  onSelectedEntry?: (entry: FileTreeEntry) => void;
  onSelect: (path: string) => void;
  onSelectDirectory: (path: string) => void;
  onResolved: (path: string) => void;
  reveal: TreeReveal | null;
  menu: (entry: FileTreeEntry) => ReactNode;
}) {
  const { t } = useTranslation();
  const tree = useP4DirectoryTree(mode, reveal, onResolved);
  const { entries, open, loading } = tree;
  const workspace = mode === "workspace";
  const displayedEntries = useMemo(() => workspace ? includeVersionedParents(entries) : entries, [entries, workspace]);
  const loadingNames = useMemo(() => workspace ? new Set([...loading].filter(path => !entries[path])) : loading, [entries, loading, workspace]);

  function toggle(path: string) {
    if (!workspace && tree.isPending(path)) return;
    if (open.has(path)) {
      tree.collapse(path);
      return;
    }
    if (workspace) {
      tree.expand(path);
      void tree.loadChildren(path, undefined, () => tree.collapse(path));
    } else {
      void tree.loadChildren(path, () => tree.expand(path));
    }
  }

  if (!entries[""]) {
    if (tree.failed) {
      return <p className="px-3 py-2 text-xs text-muted-foreground">{t(workspace ? "p4.couldNotReadTheWorkspaceFolder" : "p4.couldNotReadTheDepot")}</p>;
    }
    return <FileTreeSkeleton depth={1} label={t(workspace ? "p4.loadingWorkspace" : "p4.loadingDepot")} />;
  }
  return (
    <VirtualFileTree
      dir=""
      depth={1}
      revealKey={reveal?.id}
      entries={displayedEntries}
      open={open}
      selected={selected}
      onSelectedEntry={onSelectedEntry}
      onToggle={(path) => void toggle(path)}
      onOpenFile={onSelect}
      onOpenDirectory={onSelectDirectory}
      loading={loadingNames}
      menu={menu}
    />
  );
}

function p4TreeTarget(path: string, dir: boolean) {
  if (!dir) return path;
  const trimmed = trimRootSeparators(path);
  return trimmed.endsWith("...") ? trimmed : joinRoot(path, "...");
}

function TreeMode({
  mode,
  onMode,
}: {
  mode: "workspace" | "depot";
  onMode: (mode: "workspace" | "depot") => void;
}) {
  useTranslation();
  return (
    <SegmentedControl
      label={t("p4.fileTree")}
      value={mode}
      onChange={onMode}
      options={[
        { value: "workspace", label: t("p4.workspace") },
        { value: "depot", label: t("p4.depot") },
      ]}
    />
  );
}

function depotPath(relative: string) {
  return relative ? `//${relative}` : "";
}

function shownPath(mode: "workspace" | "depot", root: string, path: string) {
  if (mode === "depot" || path.startsWith("//")) return path;
  return relativeToRoot(root, path) || path;
}

type TreeReveal = {
  id: number;
  mode: "workspace" | "depot";
  path: string;
  dir: boolean;
};

function useRevealTree(
  reveal: TreeReveal | null,
  load: (dir: string) => Promise<P4TreeEntry[]>,
  setOpen: Dispatch<SetStateAction<Set<string>>>,
  onResolved: (path: string) => void,
  epoch: number,
) {
  const completed = useRef<TreeReveal | null>(null);
  const resolvedRef = useRef(onResolved);
  useEffect(() => { resolvedRef.current = onResolved; }, [onResolved]);
  useEffect(() => {
    if (!reveal || completed.current === reveal) return;
    const controller = new AbortController();
    void expandTree(load, reveal, controller.signal).then(result => {
      if (!result || controller.signal.aborted) return;
      completed.current = reveal;
      setOpen(current => new Set([...current, ...result.open]));
      if (result.path !== reveal.path) resolvedRef.current(result.path);
    });
    return () => controller.abort();
  }, [reveal, load, setOpen, epoch]);
}

async function expandTree(
  load: (dir: string) => Promise<P4TreeEntry[]>,
  { path: target, dir: openTarget, mode }: TreeReveal,
  signal: AbortSignal,
) {
  const open: string[] = [];
  const windows = mode === "workspace" && pathsIgnoreCase();
  const separator = windows ? "\\" : "/";
  const wanted = foldRepoPath(target, windows);
  let current = "";
  for (let depth = 0; depth < 40; depth += 1) {
    let children: P4TreeEntry[];
    try {
      children = await load(current);
    } catch {
      return { open, path: target };
    }
    if (signal.aborted) return null;
    const exact = children.find(child => foldRepoPath(child.path, windows) === wanted);
    if (exact) {
      if (openTarget && exact.dir) {
        open.push(exact.path);
        try {
          await load(exact.path);
        } catch {
          // The folder stays selected even if its contents cannot be read.
        }
      }
      return { open, path: exact.path };
    }
    const next = children.find(
      child => child.dir && wanted.startsWith(foldRepoPath(child.path, windows) + separator),
    );
    if (!next || next.path === current) return { open, path: target };
    open.push(next.path);
    current = next.path;
  }
  return { open, path: target };
}

function annotateDirectory(
  directory: string,
  depot: boolean,
  connection: P4Connection | null,
  setEntries: Dispatch<SetStateAction<Record<string, P4TreeEntry[]>>>,
  signal: AbortSignal,
) {
  if (!connection || (depot && !directory)) return Promise.resolve();
  return p4Api
    .listingStatus(connection, directory, depot)
    .then((statuses) => {
      if (signal.aborted) return;
      setEntries((current) => {
        const existing = current[directory];
        if (!existing) return current;
        return { ...current, [directory]: mergeListingStatus(existing, statuses, depot) };
      });
    });
}

function keepKnownStatus(previous: P4TreeEntry[] | undefined, next: P4TreeEntry[]) {
  if (!previous) return next;
  const prior = new Map(previous.map((entry) => [entry.path, entry]));
  return next.map((entry) => {
    const known = prior.get(entry.path);
    if (!known?.status) return entry;
    return { ...entry, status: known.status, ignored: entry.ruleIgnored && !isVersioned(known.status), iconTitle: known.iconTitle };
  });
}

function mergeListingStatus(entries: P4TreeEntry[], statuses: P4EntryStatus[], depot: boolean): P4TreeEntry[] {
  if (statuses.length === 0) return entries;
  const byPath = new Map<string, P4EntryStatus>();
  const byName = new Map<string, P4EntryStatus>();
  const windows = !depot && pathsIgnoreCase();
  const separator = windows ? "\\" : "/";
  for (const status of statuses) {
    const key = foldRepoPath(status.path, windows);
    byPath.set(key, status);
    const name = key.slice(key.lastIndexOf(separator) + 1);
    if (name) byName.set(name, status);
  }
  return entries.map((entry) => {
    if (entry.dir) return entry;
    const found = byPath.get(foldRepoPath(entry.path, windows)) ?? byName.get(windows ? entry.name.toLowerCase() : entry.name);
    if (!found && depot) return entry;
    const status = found?.status ?? "local";
    const detail = found?.detail || (found ? "" : "Not in the depot");
    return {
      ...entry,
      status: p4FileStatus({ status, detail }),
      ignored: entry.ruleIgnored && !isVersioned(status),
      iconTitle: detail ? <FileStatusTip text={detail} /> : undefined,
    };
  });
}

function isVersioned(status: string) {
  return status !== "" && status !== "local";
}

function includeVersionedParents(entries: Record<string, P4TreeEntry[]>) {
  // A listing contains immediate children. One versioned file is enough
  // to make its entire chain of parent directories visible.
  const parents = new Set<string>();
  const separator = pathsIgnoreCase() ? "\\" : "/";
  for (const children of Object.values(entries)) {
    const file = children.find(entry => !entry.dir && isVersioned(entry.status));
    if (!file) continue;
    let path = normalizeRepoPath(file.path);
    for (let slash = path.lastIndexOf(separator); slash > 0; slash = path.lastIndexOf(separator)) {
      path = path.slice(0, slash);
      if (parents.has(path)) break;
      parents.add(path);
    }
  }
  if (!parents.size) return entries;
  let displayed = entries;
  for (const [directory, children] of Object.entries(entries)) {
    const reveal = (entry: P4TreeEntry) => entry.dir && entry.ignored && parents.has(normalizeRepoPath(entry.path));
    if (!children.some(reveal)) continue;
    if (displayed === entries) displayed = { ...entries };
    displayed[directory] = children.map(entry => reveal(entry) ? { ...entry, ignored: false } : entry);
  }
  return displayed;
}

function decorateSearchEntry(node: SearchNode, entry: FileTreeEntry): FileTreeEntry {
  return { ...entry, status: p4FileStatus(node),
    iconTitle: node.detail ? <FileStatusTip text={node.detail} /> : undefined };
}

function presentFile(entry: P4DirEntry): P4TreeEntry {
  return {
    path: entry.path,
    name: entry.name,
    dir: entry.dir,
    ruleIgnored: entry.ignored,
    status: p4FileStatus(entry),
    ignored: entry.ignored && !isVersioned(entry.status),
    iconTitle: entry.detail ? <FileStatusTip text={entry.detail} /> : undefined,
  };
}
