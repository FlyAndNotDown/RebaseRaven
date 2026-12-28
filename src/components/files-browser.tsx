import { useHistoryPaging } from "@/lib/use-history-paging";
import { HistoryFooter } from "@/components/history-footer";
import { FileViewSwitch, type FileView } from "@/components/file-view-switch";
import { PathLabel } from "@/components/path-label";
import { DiffReadError } from "@/components/diff-read-error";
import { useReadRequest } from "@/state/use-read-request";
import { SyntaxLine } from "@/components/syntax-text";
import { useFileSyntax } from "@/lib/use-file-syntax";
import { DiffBlame, BlameToggle, BlameMessage, type MessageReader } from "@/components/line-blame";
import { DiffToolbar } from "@/components/diff-toolbar";
import { DiffSearchBar, DiffSearchScope } from "@/components/diff-search";
import { t, useTranslation } from "@/i18n";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderOpenIcon, SquarePenIcon, XIcon } from "lucide-react";
import { HistoryMetadata } from "@/components/revision-meta";
import { BuiltinAvatar } from "@/components/builtin-avatar";
import { DiffLines } from "@/components/diff-viewer";
import { FileTreeFilter, FilteredFileTree, VirtualFileTree, type FileTreeEntry } from "@/components/file-tree";
import { ImageDiff, isImagePath } from "@/components/image-diff";
import { Skeleton } from "@/components/ui/skeleton";
import { DiffSkeleton, FileTreeSkeleton, HistorySkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { ContextMenuContent, ContextMenuItem } from "@/components/ui/context-menu";
import { HoverTip } from "@/components/ui/tooltip";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { textColumns, type TokenRange } from "@/lib/diff-text";
import { blameRows, type BlameRow } from "@/lib/blame-rows";
import { errorMessage, gitApi } from "@/lib/git";
import { directoryListing } from "@/lib/file-tree-rows";
import { type SearchNode } from "@/lib/file-search";
import { useGitFileHistory } from "@/state/use-git-file-history";
import { useGitFilePreview } from "@/state/use-git-file-preview";
import { ListReadError } from "./list-read-error";
import { useGitFileSearch } from "@/state/use-git-file-search";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";
import { useGitPick, useGitSelect } from "@/state/git-context";
import { usePanelGroupLayout } from "@/state/use-panel-group-layout";
import { useGitDirectories } from "@/state/use-git-directories";
import type { FileDiff } from "@/types/diff";
import type { BlameHunk, CommitSummary } from "@/types/git";

const relativePath = (relative: string) => relative;

function ancestorDirs(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

export function FilesBrowser() {
  useTranslation();
  const shell = usePanelGroupLayout("files");
  const repoPath = useGitSelect((state) => state.snapshot?.repo.path ?? "");
  const { openInEditor, revealRepoFile } = useGitPick(["openInEditor", "revealRepoFile"]);
  const fileFocus = useGitSelect((state) => state.fileFocus);
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(fileFocus ? ancestorDirs(fileFocus.path) : []),
  );
  const [path, setPath] = useState<string | null>(fileFocus?.path ?? null);
  const [query, setQuery] = useState("");
  const fileQuery = useGitFileSearch(repoPath, query);
  const searchNodes = useMemo<SearchNode[]>(
    () => (fileQuery.result?.hits ?? []).map((hit) => ({ relative: hit.path, dir: hit.dir, kind: hit.kind })),
    [fileQuery.result],
  );
  const [mode, setMode] = useState<FileView>(fileFocus?.mode ?? "browse");
  // A commit picked from blame, to select when the history opens.
  const [pin, setPin] = useState<BlameHunk | null>(null);
  const [shownFocus, setShownFocus] = useState(fileFocus?.nonce ?? 0);
  if (fileFocus && fileFocus.nonce !== shownFocus) {
    setShownFocus(fileFocus.nonce);
    setPath(fileFocus.path);
    setMode(fileFocus.mode);
    setPin(null);
    setOpen((current) => new Set([...current, ...ancestorDirs(fileFocus.path)]));
  }
  const directories = useGitDirectories(repoPath, open, fileQuery.invalidate);
  const { entries, loadingDirs, loadDir } = directories;

  const fileMenu = (entry: FileTreeEntry) => (
    <ContextMenuContent>
      {!entry.dir && <ContextMenuItem onClick={() => void openInEditor(entry.path)}>
        <SquarePenIcon />{t("git.ui.open_in_editor")}
      </ContextMenuItem>}
      <ContextMenuItem onClick={() => void revealRepoFile(entry.path)}>
        <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}
      </ContextMenuItem>
    </ContextMenuContent>
  );

  const openBlameCommit = useCallback((hunk: BlameHunk) => {
    setPin(hunk);
    setMode("history");
  }, []);

  return (
    <ResizablePanelGroup
      id="files"
      orientation="horizontal"
      className="min-h-0 min-w-0 flex-1"
      groupRef={shell.groupRef}
      defaultLayout={shell.defaultLayout}
      onLayoutChanged={shell.onLayoutChanged}
    >
      <ResizablePanel id="files-tree" defaultSize="22%" minSize="14%" maxSize="40%">
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <FileTreeFilter title={t("git-files.files")} query={query} onQuery={setQuery} />
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div className={cn("flex min-h-0 flex-1 flex-col", fileQuery.active && "hidden")}>
              {!entries[""] ? (
                loadingDirs.has("") ? <FileTreeSkeleton label={t("desktop.skeletons.loading_files")} /> : (
                  <Button type="button" variant="ghost" size="sm" className="m-2" onClick={() => void loadDir("")}>
                    {t("git.ui.retry")}
                  </Button>
                )
              ) : <VirtualFileTree
                dir=""
                depth={0}
                entries={entries}
                open={open}
                selected={path}
                loading={loadingDirs}
                menu={fileMenu}
                onToggle={(dir) => {
                  if (open.has(dir)) {
                    setOpen((current) => {
                      const next = new Set(current);
                      next.delete(dir);
                      return next;
                    });
                    return;
                  }
                  setOpen((current) => new Set(current).add(dir));
                  if (!directoryListing(entries, dir)) void loadDir(dir);
                }}
                onOpenFileExternal={next => void openInEditor(next)}
                onOpenFile={(next) => {
                  setPath(next);
                  setPin(null);
                }}
              />}
            </div>
            {fileQuery.active ? (
              fileQuery.searching ? (
                <FileTreeSkeleton />
              ) : fileQuery.result ? (
                <>
                  <FilteredFileTree
                    key={JSON.stringify([repoPath, query.trim()])}
                    nodes={searchNodes}
                    toPath={relativePath}
                    selected={path}
                    menu={fileMenu}
                    onOpenFileExternal={next => void openInEditor(next)}
                onOpenFile={(next) => {
                      setPath(next);
                      setPin(null);
                    }}
                    directories={directories}
                  />
                  {fileQuery.result.truncated && !fileQuery.error && (
                    <Button size="xs" variant="ghost" disabled={!fileQuery.next} onClick={fileQuery.next}>
                      {t("common.loadMore")}
                    </Button>
                  )}
                </>
              ) : null
            ) : null}
            {fileQuery.error && <ListReadError compact={!!fileQuery.result} title={t("git-files.searchFailed")}
              message={fileQuery.error} retry={fileQuery.next ?? fileQuery.invalidate} />}
          </div>
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="files-main" defaultSize="78%" minSize="40%">
        {!path ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            {t("git-files.selectFile")}
          </div>
        ) : (
          <div className="absolute inset-0 flex min-h-0 flex-col">
            <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
              <PathLabel path={path} className="flex-1 text-xs" />
              <HoverTip label={t("git-files.openEditor")}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t("git-files.openEditor")}
                  onClick={() => void openInEditor(path)}
                >
                  <SquarePenIcon />
                </Button>
              </HoverTip>
              <FileViewSwitch value={mode} onChange={next => {
                if (next === "history") setPin(null);
                setMode(next);
              }} />
              <HoverTip label={t("git-files.close")}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t("git-files.close")}
                  onClick={() => {
                    setPath(null);
                    setPin(null);
                  }}
                >
                  <XIcon />
                </Button>
              </HoverTip>
            </div>
            {mode === "browse" ? (
              <FileBrowsePane key={path} repoPath={repoPath} path={path} onOpenCommit={openBlameCommit} />
            ) : (
              <FileHistoryPane key={`${path}\0${pin?.commitId ?? ""}`} repoPath={repoPath} path={path} pin={pin} />
            )}
          </div>
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

/** One file's text and blame. Keyed by path, so it starts out loading. */
function FileBrowsePane({
  repoPath,
  path,
  onOpenCommit,
}: {
  repoPath: string;
  path: string;
  onOpenCommit: (hunk: BlameHunk) => void;
}) {
  const [enabled, setEnabled] = useState(false);
  const read = useCallback((id: string) => gitApi.getCommitMessage(repoPath, id), [repoPath]);
  const { preview, retry } = useGitFilePreview(repoPath, path, enabled);
  if (preview.status === "error") {
    return <div className="relative flex-1"><DiffReadError message={preview.message} retry={retry} /></div>;
  }
  const ready = preview.status === "ready" ? preview : null;
  return (
    <>
    {ready && !ready.file.binary && <div className="flex h-8 shrink-0 items-center justify-end border-b px-2">
      <BlameToggle enabled={enabled} toggle={() => setEnabled(!enabled)} loading={ready.blaming} />
    </div>}
    <FileBrowse
      enabled={enabled}
      read={read}
      path={path}
      textLoading={!ready}
      blameLoading={ready?.blaming ?? false}
      binary={ready?.file.binary ?? false}
      text={ready?.file.text ?? null}
      hunks={ready?.hunks ?? null}
      onOpenCommit={onOpenCommit}
    />
    </>
  );
}

/** One file's commit history and the selected commit's diff. Keyed by path and pin. */
function FileHistoryPane({ repoPath, path, pin }: { repoPath: string; path: string; pin: BlameHunk | null }) {
  useTranslation();
  const layout = usePanelGroupLayout("fileHistory");
  const { commits, loading, error, next, selectedId, setSelectedId, diffPath } = useGitFileHistory(repoPath, path, pin);
  const ignoreWhitespace = useGitSelect((state) => state.prefs.diffIgnoreWhitespace);
  const loadDiff = useMemo(() => selectedId
    ? (signal: AbortSignal) => gitApi.getCommitDiff(repoPath, selectedId, diffPath, ignoreWhitespace, signal)
    : null, [repoPath, selectedId, diffPath, ignoreWhitespace]);
  const { result, loading: diffLoading, retry } = useReadRequest(loadDiff);

  return (
    <ResizablePanelGroup
      id="file-history"
      orientation="vertical"
      className="min-h-0 min-w-0 flex-1"
      groupRef={layout.groupRef}
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel id="file-commits" defaultSize="42%" minSize="18%">
        <FileHistory
          commits={commits}
          loading={loading}
          error={error}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onLoadMore={next}
        />
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel id="file-diff" defaultSize="58%" minSize="20%">
        {result?.status === "error" ? (
          <DiffReadError message={errorMessage(result.error)} retry={retry} />
        ) : (
          <FileCommitDiff repoPath={repoPath} diff={result?.value ?? null} commitId={selectedId} loading={diffLoading} />
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

const FILE_ROW_HEIGHT = 20;
const BLAME_GUTTER = "17rem";
const BLAME_FILL = "color-mix(in oklch, var(--foreground) 5%, var(--background))";
const BLAME_HOT = "color-mix(in oklch, var(--foreground) 16%, var(--background))";

function BlameMargin({
  read,
  row,
  divided,
  hot,
  onOpenCommit,
}: {
  row: BlameRow;
  read: MessageReader;
  divided: boolean;
  hot: boolean;
  onOpenCommit: (hunk: BlameHunk) => void;
}) {
  useTranslation();
  const { hunk, dirty, label } = row;
  const spine = hunk || dirty;
  const fill = hot ? BLAME_HOT : BLAME_FILL;
  const body = (
    <>
      {spine ? (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 w-[3px]"
          style={{
            backgroundColor: dirty ? "var(--diff-add)" : "var(--foreground)",
            opacity: dirty ? 0.95 : hot ? Math.min(1, row.heat + 0.35) : row.heat,
          }}
        />
      ) : null}
      {label && hunk ? (
        <>
          <span className="font-mono text-[11px]">{hunk.commitId.slice(0, 7)}</span>
          <BuiltinAvatar name={hunk.author} className="size-3.5" />
          <span className={cn("min-w-0 flex-1 truncate text-[11px]", hot ? "text-foreground" : "text-foreground/80")}>
            {hunk.author}
          </span>
          <span className="w-[4.75rem] shrink-0 text-right font-mono text-[11px] tabular-nums whitespace-nowrap text-muted-foreground">
            {row.when}
          </span>
        </>
      ) : label && dirty ? (
        <span className="truncate text-[11px] text-muted-foreground italic">{t("git-files.notCommitted")}</span>
      ) : null}
    </>
  );
  const className = cn(
    "relative sticky left-0 z-20 flex h-5 w-full min-w-0 items-center gap-1.5 overflow-hidden border-r border-border pr-2 pl-2.5 font-sans leading-none select-none",
    divided && "shadow-[inset_0_1px_0_0_var(--border)]",
  );
  if (!hunk) {
    return (
      <HoverTip label={dirty ? t("git-files.notCommitted") : undefined}>
        <div className={className} style={{ background: fill }}>
          {body}
        </div>
      </HoverTip>
    );
  }
  const open = () => onOpenCommit(hunk);
  if (!label) {
    return (
      <HoverTip label={<span>{row.tip}<BlameMessage read={read} id={hunk.commitId} /></span>}>
      <div
        className={cn(className, "cursor-pointer")}
        style={{ background: fill }}
        onClick={open}
      >
        {body}
      </div>
      </HoverTip>
    );
  }
  return (
    <HoverTip label={<span>{row.tip}<BlameMessage read={read} id={hunk.commitId} /></span>}>
    <button
      type="button"
      aria-label={t("git-files.blameAuthor", { author: hunk.author, when: row.when })}
      className={cn(
        className,
        "cursor-pointer text-left outline-none focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring",
      )}
      style={{ background: fill }}
      onClick={open}
    >
      {body}
    </button>
    </HoverTip>
  );
}

function blockFromEvent(event: { target: EventTarget | null }): number | null {
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const value = target.closest("[data-block]")?.getAttribute("data-block");
  if (value == null) return null;
  const block = Number(value);
  return Number.isNaN(block) ? null : block;
}

const FILE_COLUMNS = `${BLAME_GUTTER} 2.75rem minmax(0,1fr)`;

const FileLine = memo(function FileLine({
  index,
  hot,
  ranges,
  enabled,
  read,
  blameLoading,
  onOpenCommit,
  ...row
}: BlameRow & {
  index: number;
  hot: boolean;
  ranges: TokenRange[] | undefined;
  enabled: boolean;
  read: MessageReader;
  blameLoading: boolean;
  onOpenCommit: (hunk: BlameHunk) => void;
}) {
  return (
    <div
      data-block={row.hunk || row.dirty ? row.block : undefined}
      className="grid h-5"
      style={{ gridTemplateColumns: enabled ? FILE_COLUMNS : '2.75rem minmax(0,1fr)', background: hot ? BLAME_HOT : undefined }}
    >
      {!enabled ? null : blameLoading ? (
        <div
          className="sticky left-0 z-20 flex h-5 items-center border-r border-border pr-2 pl-2.5"
          style={{ background: BLAME_FILL }}
        >
          <Skeleton className="h-2.5 flex-1" />
        </div>
      ) : (
        <BlameMargin read={read} row={row} divided={index > 0 && row.label} hot={hot} onOpenCommit={onOpenCommit} />
      )}
      <span
        className="sticky z-10 pr-2 text-right text-muted-foreground/70 tabular-nums select-none"
        style={{ left: enabled ? BLAME_GUTTER : 0, background: hot ? BLAME_HOT : "var(--background)" }}
      >
        {index + 1}
      </span>
      <span className="whitespace-pre pr-4">
        <SyntaxLine text={row.text} ranges={ranges} />
      </span>
    </div>
  );
});

const FileBrowse = memo(function FileBrowse({
  path,
  textLoading,
  enabled,
  read,
  blameLoading,
  binary,
  text,
  hunks,
  onOpenCommit,
}: {
  path: string;
  textLoading: boolean;
  enabled: boolean;
  read: MessageReader;
  blameLoading: boolean;
  binary: boolean;
  text: string | null;
  hunks: BlameHunk[] | null;
  onOpenCommit: (hunk: BlameHunk) => void;
}) {
  useTranslation();
  const lines = useMemo(() => (text == null || text.length === 0 ? [] : text.split("\n")), [text]);
  const syntax = useFileSyntax(path, binary || text == null ? null : lines);
  const widest = useMemo(() => lines.reduce((max, line) => Math.max(max, textColumns(line)), 0), [lines]);
  const visibleRows = useWindowedRows(lines.length, FILE_ROW_HEIGHT, 12, 640);
  const { start, end } = visibleRows;
  const rows = useMemo(() => blameRows(lines, hunks, blameLoading, start, end),
    [lines, hunks, blameLoading, start, end]);
  const [activeBlock, setActiveBlock] = useState<number | null>(null);
  const [paintedHunks, setPaintedHunks] = useState(hunks);
  if (paintedHunks !== hunks) {
    setPaintedHunks(hunks);
    setActiveBlock(null);
  }

  useEffect(() => {
    const node = visibleRows.viewport;
    if (!node) return;
    const clear = () => setActiveBlock(null);
    node.addEventListener("scroll", clear, { passive: true });
    return () => node.removeEventListener("scroll", clear);
  }, [visibleRows.viewport]);

  if (textLoading || text === null) {
    return (
      <div className="relative min-h-0 flex-1">
        <DiffSkeleton fill label={t("git-files.loadingFile")} />
      </div>
    );
  }
  if (binary) {
    return <div className="p-4 text-sm text-muted-foreground">{t("git-files.binaryFile")}</div>;
  }
  return (
    <ScrollArea className="min-h-0 flex-1" viewportRef={visibleRows.viewportRef}>
      <div
        className="font-mono text-[12px] leading-5 [tab-size:4]"
        style={{ minWidth: `calc(${enabled ? BLAME_GUTTER : '0rem'} + 3.75rem + ${widest}ch)` }}
        onMouseOver={(event) => {
          const next = blockFromEvent(event);
          setActiveBlock((current) => (current === next ? current : next));
        }}
        onMouseLeave={() => setActiveBlock(null)}
      >
        <div style={{ height: visibleRows.before }} />
        {rows.map((row, offset) => {
          const index = start + offset;
          const hot = activeBlock === row.block && (row.hunk != null || row.dirty);
          return (
            <FileLine
              key={index}
              {...row}
              index={index}
              hot={hot}
              ranges={syntax?.at(index)}
              enabled={enabled}
              read={read}
              blameLoading={blameLoading}
              onOpenCommit={onOpenCommit}
            />
          );
        })}
        <div style={{ height: visibleRows.after }} />
      </div>
    </ScrollArea>
  );
});

function FileHistory({
  commits,
  loading,
  error,
  selectedId,
  onSelect,
  onLoadMore,
}: {
  commits: CommitSummary[];
  loading: boolean;
  error?: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onLoadMore?: () => void;
}) {
  useTranslation();
  const rowHeight = 32;
  const { viewportRef, viewport, start, end, before, after } = useWindowedRows(commits.length, rowHeight);
  useHistoryPaging(viewport, commits, !!onLoadMore && !loading && !error, () => onLoadMore?.());
  const selected = useMemo(() => commits.findIndex(commit => commit.id === selectedId), [commits, selectedId]);
  const focusSelection = useRef(false);
  useLayoutEffect(() => {
    if (!viewport || selected < 0) return;
    const top = selected * rowHeight;
    if (top < viewport.scrollTop) viewport.scrollTo({ top });
    else if (top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTo({ top: top + rowHeight - viewport.clientHeight });
    }
  }, [selected, viewport]);
  useLayoutEffect(() => {
    if (!focusSelection.current || selected < start || selected >= end) return;
    viewport?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true });
    focusSelection.current = false;
  }, [selected, start, end, viewport]);

  return (
    <ScrollArea className="@container size-full" viewportRef={viewportRef} scrollbars="vertical">
      {commits.length === 0 && loading ? <HistorySkeleton fill label={t("git-files.loadingHistory")} /> : null}
      {commits.length === 0 && !loading && !error ? (
        <div className="p-4 text-sm text-muted-foreground">{t("git-files.noFileCommits")}</div>
      ) : null}
      <div aria-hidden style={{ height: before }} />
      {commits.slice(start, end).map((commit, offset) => (
        <button
          key={commit.id}
          aria-pressed={commit.id === selectedId}
          onKeyDown={event => {
            const index = start + offset;
            const target = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1
              : event.key === "Home" ? 0 : event.key === "End" ? commits.length - 1 : null;
            if (target === null || !commits[target] || target === index) return;
            event.preventDefault();
            focusSelection.current = true;
            onSelect(commits[target].id);
          }}
          type="button"
          className={cn(
            "flex h-8 w-full items-center gap-3 px-3 text-left hover:bg-muted/70",
            commit.id === selectedId && "bg-muted",
          )}
          onClick={() => onSelect(commit.id)}
        >
          <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-muted-foreground">{commit.shortId}</span>
          <span title={commit.summary} className="min-w-0 flex-1 truncate text-sm">{commit.summary || t("git-files.noMessage")}</span>
          <HistoryMetadata name={commit.authorName} email={commit.authorEmail} time={commit.timestamp} />
        </button>
      ))}
      <div aria-hidden style={{ height: after }} />
      {error ? <p role="alert" className="break-words p-2 text-xs text-destructive">{error}</p> : null}
      {onLoadMore || (commits.length > 0 && !error) ? (
        <HistoryFooter loading={loading} hasMore={!!onLoadMore} onRetry={error ? onLoadMore : undefined} />
      ) : null}
    </ScrollArea>
  );
}

function FileCommitDiff({
  repoPath,
  diff,
  commitId,
  loading,
}: {
  repoPath: string;
  diff: FileDiff | null;
  commitId: string | null;
  loading: boolean;
}) {
  useTranslation();
  if (!diff && loading) return <DiffSkeleton fill />;
  if (!diff) {
    return (
      <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
        {t("git-files.selectCommit")}
      </div>
    );
  }
  const source = commitId ? { kind: "commit" as const, oid: commitId, path: diff.path, oldPath: diff.oldPath } : null;
  const image = source && diff.binary && isImagePath(diff.path);
  const textual = !diff.binary && !image;
  return (
    <DiffBlame diff={diff} source={source ? { kind: "git", repoPath, source } : null}>
    <DiffSearchScope lines={diff} enabled={textual} className="absolute inset-0">
      <div className="flex h-10 shrink-0 items-center justify-end border-b px-2"><DiffToolbar textual={Boolean(textual)} source={source ? {kind:"git", repoPath, source} : null} line={diff.lines.find(line => line.newLineno)?.newLineno ?? null} /></div>
      <DiffSearchBar />
      {image ? <ImageDiff repoPath={repoPath} source={source} refreshIdentity={diff} /> : diff.binary ? <p className="p-4 text-sm text-muted-foreground">{t("git-files.binaryFile")}</p> : <DiffLines diff={diff} />}
    </DiffSearchScope>
    </DiffBlame>
  );
}
