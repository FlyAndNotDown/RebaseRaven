import type { GitFileKind } from "@/types/git";
import { t, useTranslation } from "@/i18n";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderGit2Icon, ChevronRightIcon, FolderIcon, FolderOpenIcon, LoaderCircleIcon, SearchIcon } from "lucide-react";
import { FileStatusIcon, fileStatusLabel } from "@/components/file-status-icon";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HoverTip } from "@/components/ui/tooltip";
import { nestSearchNodes, type SearchNode } from "@/lib/file-search";
import { directoryListing, fileTreeRows } from "@/lib/file-tree-rows";
import { fileName } from "@/lib/format";
import { isComposingKey } from "@/lib/shortcuts";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";

export interface FileTreeEntry {
  kind?: GitFileKind;
  path: string;
  name: string;
  dir: boolean;
  ignored?: boolean;
  status?: string;
  iconTitle?: ReactNode;
}

interface FileTreeProps {
  dir: string;
  depth: number;
  entries: Record<string, FileTreeEntry[]>;
  open: Set<string>;
  selected: string | null;
  onSelectedEntry?: (entry: FileTreeEntry) => void;
  fileStatuses?: ReadonlyMap<string, string>;
  onToggle: (dir: string) => void;
  onOpenFile: (path: string) => void;
  onOpenDirectory?: (path: string) => void;
  trailing?: (entry: FileTreeEntry) => ReactNode;
  menu?: (entry: FileTreeEntry) => ReactNode;
  loading?: ReadonlySet<string>;
  revealKey?: number;
}

/** A selectable root folder that keeps its lazily loaded children mounted. */
export function FileTreeRoot({
  entry, selected, onOpenDirectory, menu, revealKey, children,
}: {
  entry: FileTreeEntry;
  selected: string | null;
  onOpenDirectory: (path: string) => void;
  menu?: (entry: FileTreeEntry) => ReactNode;
  revealKey?: string | number;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const [lastReveal, setLastReveal] = useState(revealKey);
  if (lastReveal !== revealKey) {
    setLastReveal(revealKey);
    if (revealKey !== undefined) setExpanded(true);
  }
  return <>
    <TreeRow item={entry} depth={0} expanded={expanded} selected={selected}
      onToggle={() => setExpanded(current => !current)} onOpenDirectory={onOpenDirectory}
      onOpenFile={onOpenDirectory} menu={menu} />
    <div hidden={!expanded} className={expanded ? "flex min-h-0 flex-1 flex-col" : undefined}>{children}</div>
  </>;
}

/** A scrolling tree that mounts one screen of rows, regardless of folder size. */
export function VirtualFileTree(props: FileTreeProps) {
  const { dir, depth, entries, open, selected, onSelectedEntry } = props;
  const rows = useMemo(() => fileTreeRows(entries, open, dir, depth), [entries, open, dir, depth]);
  const index = useMemo(() => selected ? rows.findIndex(row => row.entry.path === selected) : -1, [rows, selected]);
  const selectedEntry = rows[index]?.entry;
  // The selected file may acquire a status after its directory names have loaded.
  useLayoutEffect(() => {
    if (selectedEntry && !selectedEntry.dir) onSelectedEntry?.(selectedEntry);
  }, [onSelectedEntry, selectedEntry]);
  const windowed = useWindowedRows(rows.length, 28, 10, 640);
  const revealed = useRef<{path: string; key?: number} | null>(null);
  const viewportHeight = windowed.viewport?.clientHeight ?? 0;
  useLayoutEffect(() => {
    const viewport = windowed.viewport;
    if (!selected) {
      revealed.current = null;
      return;
    }
    if (!viewport || viewportHeight === 0 || (selected === revealed.current?.path && props.revealKey === revealed.current.key)) return;
    if (index < 0) return;
    revealed.current = {path: selected, key: props.revealKey};
    const top = index * 28;
    if (top < viewport.scrollTop) viewport.scrollTo({ top });
    else if (top + 28 > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTo({ top: top + 28 - viewport.clientHeight });
    }
  }, [index, selected, props.revealKey, windowed.viewport, viewportHeight]);
  return (
    <ScrollArea className="min-h-0 flex-1" viewportRef={windowed.viewportRef} scrollbars="vertical">
      <div style={{ paddingTop: windowed.before, paddingBottom: windowed.after }}>
        {rows.slice(windowed.start, windowed.end).map(({ entry, depth: rowDepth }) => (
          <TreeRow
            key={entry.path}
            {...props}
            item={entry}
            depth={rowDepth}
            expanded={entry.dir && open.has(entry.path)}
          />
        ))}
      </div>
    </ScrollArea>
  );
}

function TreeRow({
  item, depth, expanded, selected, onToggle, onOpenFile, onOpenDirectory, trailing, menu, loading, fileStatuses,
}: Pick<FileTreeProps, "depth" | "selected" | "onToggle" | "onOpenFile" | "onOpenDirectory" | "trailing" | "menu" | "loading" | "fileStatuses"> & {
  item: FileTreeEntry;
  expanded: boolean;
}) {
  useTranslation();
  const busy = loading?.has(item.path) ?? false;
  const selectableDirectory = item.dir && !!onOpenDirectory;
  const kind = item.kind === "submodule" ? t("git-files.submodule") : item.kind === "lfs" ? t("git.lfs.title") : "";
  const status = !item.dir ? fileStatuses?.get(item.path) ?? item.status : undefined;
  const tip = item.iconTitle || [item.name, kind, fileStatusLabel(status, t), item.ignored ? t("git-files.ignored") : ""].filter(Boolean).join(" · ");
  const row = (
    <button
      type="button"
      data-tree-path={item.path}
      aria-expanded={item.dir ? expanded : undefined}
      aria-busy={busy || undefined}
      className={cn(
        "flex h-7 w-full items-center pr-2 text-left text-xs hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        selected === item.path && "bg-muted",
        item.ignored && "text-muted-foreground",
        selectableDirectory && "select-none",
      )}
      style={{ paddingLeft: 8 + depth * 12 }}
      onClick={() => (item.dir ? (onOpenDirectory ?? onToggle)(item.path) : onOpenFile(item.path))}
      onDoubleClick={selectableDirectory ? () => onToggle(item.path) : undefined}
      onContextMenu={() => {
        if (!item.dir) onOpenFile(item.path);
        else onOpenDirectory?.(item.path);
      }}
    >
      <HoverTip label={tip} className="max-w-lg">
        <span className="inline-flex w-fit min-w-0 max-w-full items-center gap-1.5 overflow-hidden">
          {selectableDirectory ? <span className="size-3.5 shrink-0" /> : busy ? (
            <LoaderCircleIcon className="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          ) : item.dir ? (
            <ChevronRightIcon className={cn("size-3.5 shrink-0 motion-safe:transition-transform", expanded && "rotate-90")} />
          ) : (
            <span className="size-3.5 shrink-0" />
          )}
          {item.dir && item.kind !== "submodule" ? (
            expanded ? <FolderOpenIcon className="size-4 shrink-0" /> : <FolderIcon className="size-4 shrink-0" />
          ) : (
            <TreeFileIcon kind={item.kind} status={status} />
          )}
          <span className="min-w-0 truncate font-mono">{item.name}</span>
        </span>
      </HoverTip>
      {trailing ? <span className="ml-auto pl-2">{trailing(item)}</span> : null}
    </button>
  );
  const target = selectableDirectory ? <div className="relative">
    {row}
    <button type="button" disabled={busy} aria-expanded={expanded} aria-label={t(expanded ? "git-files.collapseFolder" : "git-files.expandFolder", {name:item.name})}
      className="absolute top-0 flex h-7 w-5 items-center rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      style={{left:8 + depth * 12}}
      onClick={event=>{event.stopPropagation();if (event.detail < 2) onToggle(item.path);}}
      onDoubleClick={event=>event.stopPropagation()}
    >{busy ? <LoaderCircleIcon className="size-3.5 shrink-0 motion-safe:animate-spin"/> : <ChevronRightIcon className={cn("size-3.5 shrink-0 motion-safe:transition-transform", expanded && "rotate-90", item.ignored && "text-muted-foreground")}/>}</button>
  </div> : row;
  return menu ? (
    <ContextMenu>
      <ContextMenuTrigger asChild>{target}</ContextMenuTrigger>
      {menu(item)}
    </ContextMenu>
  ) : target;
}

export function TreeFileIcon({ kind, status, withTip }: { kind?: GitFileKind; status?: string; withTip?: boolean }) {
  if (kind === "submodule") return <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" aria-label={t("git-files.submodule")} />;
  return <FileStatusIcon status={status ?? (kind === "lfs" ? "lfs" : undefined)} withTip={withTip} />;
}

export function FileTreeFilter({
  title,
  query,
  onQuery,
  leading,
  placeholder,
}: {
  title: string;
  query: string;
  onQuery: (value: string) => void;
  leading?: ReactNode;
  placeholder?: string;
}) {
  useTranslation();
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b px-2">
      {leading ?? <span className="shrink-0 px-1 text-sm font-medium">{title}</span>}
      <div className="relative min-w-0 flex-1">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !isComposingKey(event.nativeEvent)) {
              event.preventDefault();
              onQuery("");
            }
          }}
          placeholder={placeholder ?? t("git-files.filterFiles")}
          aria-label={t("git-files.filterTitle", { title })}
          spellCheck={false}
          className="h-7 pl-7"
        />
      </div>
    </div>
  );
}

function treeEntry(node: SearchNode, toPath: (relative: string) => string): FileTreeEntry {
  return {
    kind: node.kind,
    path: toPath(node.relative),
    name: fileName(node.relative),
    dir: node.dir,
    ignored: node.ignored,
  };
}

function buildFilteredTree(
  nodes: SearchNode[],
  toPath: (relative: string) => string,
  decorate?: (node: SearchNode, entry: FileTreeEntry) => FileTreeEntry,
) {
  const nested = nestSearchNodes(nodes);
  const entries: Record<string, FileTreeEntry[]> = Object.create(null);
  for (const [parent, list] of Object.entries(nested.entries)) {
    entries[toPath(parent)] = list.map((node) => {
      const entry = treeEntry(node, toPath);
      return decorate ? decorate(node, entry) : entry;
    });
  }
  return {
    entries,
    open: new Set(nested.open.map((relative) => toPath(relative))),
  };
}

interface DirectoryListings {
  entries: Record<string, FileTreeEntry[]>;
  loadingDirs: ReadonlySet<string>;
  loadDir: (path: string) => Promise<void>;
}

type LoadDirectory = (path: string) => Promise<FileTreeEntry[] | null>;

/** A remote search can own its directory reads. Local searches use the
 * workspace's watched listings instead of keeping a second copy. */
function useSearchListings(load?: LoadDirectory): DirectoryListings {
  const [entries, setEntries] = useState<Record<string, FileTreeEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<ReadonlySet<string>>(() => new Set());
  const inflight = useRef(new Set<string>());

  async function loadDir(path: string) {
    if (!load || inflight.current.has(path)) return;
    inflight.current.add(path);
    setLoadingDirs(new Set(inflight.current));
    try {
      const children = await load(path);
      if (children) setEntries(current => ({ ...current, [path]: children }));
    } finally {
      inflight.current.delete(path);
      setLoadingDirs(new Set(inflight.current));
    }
  }

  return { entries, loadingDirs, loadDir };
}

export function FilteredFileTree({
  nodes,
  toPath,
  selected,
  onSelectedEntry,
  fileStatuses,
  onOpenFile,
  onOpenDirectory,
  onLoadDir,
  directories,
  menu,
  decorate,
  depth = 0,
}: {
  nodes: SearchNode[];
  toPath: (relative: string) => string;
  selected: string | null;
  onSelectedEntry?: (entry: FileTreeEntry) => void;
  fileStatuses?: ReadonlyMap<string, string>;
  onOpenFile: (path: string) => void;
  onOpenDirectory?: (path: string) => void;
  menu?: (entry: FileTreeEntry) => ReactNode;
  decorate?: (node: SearchNode, entry: FileTreeEntry) => FileTreeEntry;
  depth?: number;
} & (
  | { directories: DirectoryListings; onLoadDir?: never }
  | { directories?: never; onLoadDir: LoadDirectory }
)) {
  useTranslation();
  const source = useMemo(() => buildFilteredTree(nodes, toPath, decorate), [nodes, toPath, decorate]);
  const [overrides, setOverrides] = useState(() => new Map<string, boolean>());
  const [browsed, setBrowsed] = useState(() => new Set<string>());
  const search = useSearchListings(onLoadDir);
  const { entries: listings, loadingDirs, loadDir } = directories ?? search;
  const open = useMemo(() => {
    const result = new Set(source.open);
    for (const [path, expanded] of overrides) {
      if (expanded) result.add(path);
      else result.delete(path);
    }
    return result;
  }, [source.open, overrides]);
  const entries = useMemo(() => {
    if (!browsed.size) return source.entries;
    const result: Record<string, FileTreeEntry[]> = Object.assign(Object.create(null), source.entries);
    // Only a folder explicitly opened from this result can show non-matches.
    for (const path of browsed) {
      const children = directoryListing(listings, path);
      if (!children) continue;
      if (!source.entries[path]) {
        result[path] = listings[path];
        continue;
      }
      const matches = new Map(source.entries[path].map(entry => [entry.path, entry]));
      result[path] = children.map(entry => {
        const match = matches.get(entry.path);
        matches.delete(entry.path);
        return match ?? entry;
      }).concat([...matches.values()]);
    }
    return result;
  }, [source.entries, listings, browsed]);

  function toggle(path: string) {
    const expand = !open.has(path);
    setOverrides(current => new Map(current).set(path, expand));
    if (!expand || directoryListing(entries, path)) return;
    setBrowsed(current => new Set(current).add(path));
    if (!directoryListing(listings, path)) void loadDir(path);
  }

  if (nodes.length === 0) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">{t("git-files.noMatches")}</p>;
  }

  return (
    <VirtualFileTree
      dir={toPath("")}
      depth={depth}
      entries={entries}
      open={open}
      selected={selected}
      onSelectedEntry={onSelectedEntry}
      fileStatuses={fileStatuses}
      onToggle={toggle}
      onOpenFile={onOpenFile}
      onOpenDirectory={onOpenDirectory}
      menu={menu}
      loading={loadingDirs}
    />
  );
}
