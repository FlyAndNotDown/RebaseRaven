import { useP4FilterOptions } from "./use-p4-filter-options";
import { ShelfPages } from "@/lib/shelf-pages";
import { mergeChangePage } from "@/lib/p4-pages";
import { useFileWindow } from "@/lib/use-file-window";
import { RestoreShelfDialog } from "./p4-restore-shelf-dialog";
import { P4StreamName, ShelfFilePath } from "./p4-path-labels";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArchiveRestoreIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { CommitMessage } from "@/components/commit-message";
import { AuthorName } from "@/components/revision-meta";
import { ChangeBadge } from "@/components/p4/change-badge";
import { P4Diff } from "@/components/p4/p4-diff";
import { P4FilterMenu, withCurrent } from "@/components/p4/p4-filter-menu";
import { P4StreamDiffDialog } from "@/components/p4/p4-stream-work";
import { FileStatusIcon } from "@/components/file-status-icon";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { changeSummary, p4FileStatus, sharedDepotDirectory } from "@/lib/p4";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { cn } from "@/lib/utils";
import { useP4Pick } from "@/state/p4-context";
import { useReadRequest } from "@/state/use-read-request";
import { DiffReadError } from "@/components/diff-read-error";
import type { P4ChangePage, P4Changelist } from "@/types/p4";
import type { P4StreamDiffRequest } from "@/types/p4-stream-specs";

export function P4Shelves() {
  const { connection } = useP4Pick(["connection"]);
  return <ShelfBrowser key={JSON.stringify(connection)} />;
}

function ShelfBrowser() {
  const { t } = useTranslation();
  const { connection, listShelves, shelfDetail, shelfDiff } = useP4Pick(["connection", "listShelves", "shelfDetail", "shelfDiff"]);
  const [streamDiff, setStreamDiff] = useState<P4StreamDiffRequest | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [user, setUser] = useState("");
  const [client, setClient] = useState("");
  const { users, clients, ensureUsers, ensureClients } = useP4FilterOptions(user);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<P4ChangePage | null>(null);
  const [detail, setDetail] = useState<P4Changelist | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const detailGeneration = useRef(0);
  const scan = useRef<{ controller: AbortController; filtering: boolean } | null>(null);
  const invalidateRequests = useCallback(() => {
    scan.current?.controller.abort();
    ++detailGeneration.current;
  }, []);
  const pages = useRef(new ShelfPages());
  const searched = useRef("");
  const detailId = detail?.id ?? "";
  const { viewportRef, visible, padding } = useFileWindow(detail?.files ?? [], 28);
  const directory = useMemo(() => sharedDepotDirectory(detail?.files ?? []), [detail?.files]);
  const selectedFile = useMemo(() => detail?.files.find(entry => entry.depotPath === file), [detail, file]);
  const loadDiff = useMemo(() => detailId && file ? (signal: AbortSignal) => shelfDiff(file, detailId, signal) : null,
    [detailId, file, shelfDiff]);
  const { result, loading: diffLoading, retry } = useReadRequest(loadDiff);
  const needle = query.trim().replace(/^#(?=\d+$)/, "").toLowerCase();
  const changes = useMemo(() => (page?.changes ?? []).filter(entry => !needle || [entry.id, entry.description, entry.user, entry.client].some(value => value.toLowerCase().includes(needle))), [page, needle]);

  const { viewportRef: shelfRef, visible: visibleShelves, padding: shelfPadding } = useFileWindow(changes, 32);

  const load = useCallback(async (previous: P4ChangePage | null, filtering = false) => {
    scan.current?.controller.abort();
    const controller = new AbortController();
    scan.current = { controller, filtering };
    const { signal } = controller;
    const before = previous?.scannedThrough ?? null;
    if (!previous) {
      pages.current = new ShelfPages();
      searched.current = "";
      ++detailGeneration.current;
      setDetail(null);
      setFile(null);
      setPage(null);
      setDetailLoading(false);
      setRestoring(false);
    }
    setLoading(true);
    setError(null);
    try {
      const next = await pages.current.next(before,
        () => listShelves(user, client, before, previous?.changes.length ?? 0, signal), signal, filtering);
      if (!signal.aborted) setPage(mergeChangePage(previous?.changes ?? [], next, before));
    } catch (caught) {
      if (!signal.aborted) setError(p4DisplayError(caught));
    } finally {
      if (!signal.aborted) {
        scan.current = null;
        setLoading(false);
      }
    }
  }, [listShelves, user, client]);

  useEffect(() => {
    mounted.current = true;
    let live = true;
    void Promise.resolve().then(() => { if (live) void load(null); });
    return () => {
      live = false;
      mounted.current = false;
      invalidateRequests();
    };
  }, [load, invalidateRequests]);

  // Try one older batch for a sparse text filter. Further scans are explicit.
  useEffect(() => {
    if (!needle || /^\d+$/.test(needle) || changes.length || !page?.hasMore || loading || error || searched.current === needle) return;
    const timer = window.setTimeout(() => {
      searched.current = needle;
      void load(page, true);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [needle, changes.length, page, loading, error, load]);

  function changeQuery(value: string) {
    if (scan.current?.filtering) {
      scan.current.controller.abort();
      scan.current = null;
      setLoading(false);
    }
    searched.current = "";
    setQuery(value);
  }

  async function select(id: string, direct = false) {
    const token = ++detailGeneration.current;
    if (direct) { scan.current?.controller.abort(); setLoading(false); }
    setDetailLoading(true); setError(null); setDetail(null); setFile(null);
    try {
      const next = await shelfDetail(id);
      if (!mounted.current || token !== detailGeneration.current) return;
      setDetail(next); setFile(next.files[0]?.depotPath ?? null);
      if (direct) setPage(old => ({ changes: [next, ...(old?.changes.filter(entry => entry.id !== next.id) ?? [])], hasMore: old?.hasMore ?? false, scannedThrough: old?.scannedThrough ?? null }));
    } catch (caught) { if (mounted.current && token === detailGeneration.current) setError(p4DisplayError(caught)); }
    finally { if (mounted.current && token === detailGeneration.current) setDetailLoading(false); }
  }

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <ResizablePanelGroup orientation="horizontal" className="min-h-0 min-w-0 flex-1">
      <ResizablePanel id="p4-shelves-list" defaultSize="40%" minSize="28%" maxSize="56%">
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <form className="grid shrink-0 gap-1.5 border-b p-2" onSubmit={event => { event.preventDefault(); if (/^#?[1-9]\d*$/.test(query.trim())) void select(query.trim().replace(/^#/, ""), true); }}>
            <div className="grid grid-cols-2 gap-1.5">
              <P4FilterMenu label={t("p4.user")} value={user} emptyLabel={t("p4.allUsers")} pinned={connection?.user ? { label: t("p4.me"), value: connection.user } : undefined} options={withCurrent(users, user || connection?.user || "")} onOpen={ensureUsers} onChange={value => {setUser(value); setClient("");}} />
              <P4FilterMenu label={t("p4.workspace")} value={client} emptyLabel={t("p4.allWorkspaces")} options={withCurrent(clients, client || connection?.client || "")} onOpen={ensureClients} onChange={setClient} />
            </div>
            <div className="flex min-w-0 gap-1"><Input aria-label={t("p4.filterChangelists")} placeholder={t("p4.filterChangelists")} value={query} onChange={event => changeQuery(event.target.value)} className="h-8 min-w-0 flex-1" /><HoverTip label={t("p4.refresh")}><Button type="button" size="icon-sm" variant="ghost" aria-label={t("p4.refresh")} disabled={loading} onClick={() => void load(null)}><RefreshCwIcon /></Button></HoverTip></div>
          </form>
          <div ref={shelfRef} className="min-h-0 flex-1 overflow-auto p-1">
            <div style={shelfPadding} className="grid grid-cols-[auto_minmax(0,1fr)_fit-content(48%)] gap-x-2">
              {visibleShelves.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={detail?.id === entry.id}
                  onClick={() => void select(entry.id)}
                  className={cn("col-span-full grid h-8 grid-cols-subgrid items-center rounded-md px-2 text-left hover:bg-muted/70", detail?.id === entry.id && "bg-muted")}
                >
                  <ChangeBadge id={entry.id} shelved />
                  <span className="min-w-0 truncate text-xs" title={entry.description}>{changeSummary(entry.description)}</span>
                  <AuthorName name={entry.user} title={entry.user} vcs="perforce" className="w-auto min-w-0" />
                </button>
              ))}
            </div>
            {loading ? <p role="status" className="p-5 text-center text-xs text-muted-foreground">{t("p4.shelves.loading")}</p> : !changes.length && !error ? <p role="status" className="p-5 text-center text-xs text-muted-foreground">{t(page?.hasMore ? "p4.shelves.noLoadedMatches" : "p4.shelves.empty")}</p> : null}
            {page?.hasMore ? <Button variant="ghost" size="sm" className="w-full" disabled={loading} onClick={() => void load(page, Boolean(needle))}>{t("p4.shelves.more")}</Button> : null}
          </div>
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="p4-shelves-detail" defaultSize="60%" minSize="35%">
        <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col">
          {detailLoading ? <p role="status" className="p-6 text-sm text-muted-foreground">{t("p4.shelves.loading")}</p> : detail ? <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
            <ResizablePanel id="p4-shelf-files" defaultSize="32%" minSize="16%">
              <div className="absolute inset-0 flex min-h-0 flex-col">
                <div className="shrink-0 space-y-2 border-b px-3 py-2">
                  <div className="flex items-center gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                      <ChangeBadge id={detail.id} shelved />
                      <AuthorName name={detail.user} vcs="perforce" wrap className="w-auto max-w-full" />
                      <span className="max-w-full truncate font-mono text-[11px] text-muted-foreground" title={detail.client}>{detail.client}</span>
                    </div>
                    <Button size="sm" variant="outline" disabled={!detail.files.length} onClick={() => setRestoring(true)}><ArchiveRestoreIcon />{t("p4.shelves.restoreAction")}</Button>
                  </div>
                  <CommitMessage key={detail.id} message={detail.description} className="px-0 py-0" />
                </div>
                <div ref={viewportRef} className="min-h-0 flex-1 overflow-auto">
                  {detail.shelvedStream ? <button type="button" className="flex h-8 w-full items-center gap-2 border-b px-3 text-left text-xs hover:bg-muted/50" onClick={() => setStreamDiff({kind:"shelf", path:detail.shelvedStream!.path, change:detail.id})}>
                    <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{t("p4.streamWork.shelved")}</span>
                    <P4StreamName path={detail.shelvedStream.path} />
                  </button> : null}
                  <div style={padding}>
                    {visible.map(entry => <button key={entry.depotPath} type="button" aria-label={entry.depotPath} onClick={() => setFile(entry.depotPath)} className={cn("flex h-7 w-full items-center gap-2 px-3 text-left text-xs hover:bg-muted/50", file === entry.depotPath && "bg-muted/60")}>
                      <FileStatusIcon status={p4FileStatus(entry)} withTip />
                      <ShelfFilePath path={entry.depotPath} directory={directory} />
                    </button>)}
                  </div>
                </div>
              </div>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="p4-shelf-diff" defaultSize="68%" minSize="24%">
              {result?.status === "error" ? (
                <DiffReadError message={p4DisplayError(result.error)} retry={retry} />
              ) : (
                <P4Diff fileSource={file ? {kind:"shelf",path:file,changeId:detail.id} : undefined}
                  file={selectedFile}
                  diff={result?.value ?? null} loading={diffLoading} empty={t("p4.noTextDifferences")} />
              )}
            </ResizablePanel>
          </ResizablePanelGroup> : <p className="p-8 text-center text-sm text-muted-foreground">{t("p4.shelves.select")}</p>}
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
    {error ? <p role="alert" className="max-h-20 shrink-0 overflow-auto whitespace-pre-wrap border-t px-3 py-2 text-xs text-destructive">{error}</p> : null}
    {detail && restoring ? <RestoreShelfDialog detail={detail} onClose={() => setRestoring(false)} /> : null}
    {streamDiff ? <P4StreamDiffDialog target={streamDiff} onClose={() => setStreamDiff(null)} /> : null}
  </div>;
}
