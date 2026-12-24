import { Button } from "@/components/ui/button";
import { useP4FilterOptions } from "./use-p4-filter-options";
import { useSubmittedSearch } from "./use-submitted-search";
import { P4FilterMenu as FilterMenu, withCurrent } from "@/components/p4/p4-filter-menu";
import { P4StreamDiffDialog } from "@/components/p4/p4-stream-work";
import type { P4StreamDiffRequest } from "@/types/p4-stream-specs";
import { t, useTranslation } from "@/i18n";
import { memo, useEffect, useMemo, useRef, useState, type UIEvent } from "react";
import { DownloadIcon, HistoryIcon } from "lucide-react";
import { HistoryMetadata } from "@/components/revision-meta";
import { ChangeNumber, SubmittedHistoryMarker } from "@/components/p4/change-badge";
import { P4ChangeFiles } from "@/components/p4/p4-change-files";
import { P4Diff } from "@/components/p4/p4-diff";
import { P4GetRevisionDialog, type P4RevisionTarget } from "@/components/p4/p4-get-revision-dialog";
import { HistorySkeleton } from "@/components/skeletons";
import {
  LazyContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { notifyP4Error } from "@/lib/p4-output-notice";
import { errorMessage } from "@/lib/git";
import { changeSummary } from "@/lib/p4";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";
import { type useP4, useP4Pick } from "@/state/p4-context";
import type { FileDiff } from "@/types/diff";
import type { P4Changelist } from "@/types/p4";

export type SubmittedHistoryModel = Pick<ReturnType<typeof useP4>, "submitted" | "submittedHasMore" | "submittedUser" | "submittedClient" | "selectedSubmitted" | "submittedDetail" | "submittedLoading" | "loadSubmitted" | "selectSubmitted" | "setSubmittedFilter" | "searchSubmitted">;

export function P4Submitted({history, historyScope, layout = "columns"}: {history?: SubmittedHistoryModel; historyScope?: string; layout?: "columns" | "stacked"} = {}) {
  const stacked = layout === "stacked";
  useTranslation();
  const context = useP4Pick([
    "busy", "connection", "getRevision",
    "loadSubmitted", "revisionDiff", "searchSubmitted", "selectSubmitted", "selectedSubmitted",
    "setSubmittedFilter", "submitted", "submittedClient", "submittedDetail", "submittedError", "submittedHasMore",
    "submittedLoading", "submittedUser",
  ]);
  const p4 = history ? {...context, ...history} : context;
  const [streamDiff, setStreamDiff] = useState<P4StreamDiffRequest | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const { users, clients, ensureUsers, ensureClients } = useP4FilterOptions(p4.submittedUser);
  const [revisionTarget, setRevisionTarget] = useState<P4RevisionTarget | null>(null);
  const connection = p4.connection;
  const scope = connection ? `${connection.port}\n${connection.client}` : "";
  const needle = query.trim().toLowerCase();
  const localMatches = useMemo(() => {
    if (!needle) return p4.submitted;
    return p4.submitted.filter((change) => changeMatches(change, needle));
  }, [needle, p4.submitted]);
  const { page: search, searching, loadMore: loadSearchPage } = useSubmittedSearch(needle, scope, p4);
  const changes = useMemo(() => search ? mergeById(search.changes, localMatches) : localMatches, [localMatches, search]);
  const hasMore = needle ? !!search?.hasMore : p4.submittedHasMore;
  const { viewportRef, viewport, start, end, before, after } = useWindowedRows(changes.length, 28, 12, 640);
  const paging = useRef(false);
  const detail = p4.submittedDetail;
  const selectSubmitted = p4.selectSubmitted;
  const selectedSubmitted = p4.selectedSubmitted;
  const submitted = p4.submitted;
  const submittedLoading = p4.submittedLoading;
  const selectedRow = submitted.find((change) => change.id === selectedSubmitted) ?? null;
  const meta = detail ?? selectedRow;
  const file =
    picked && detail?.files.some((item) => item.depotPath === picked)
      ? picked
      : (detail?.files[0]?.depotPath ?? null);
  const fileItem = detail?.files.find((item) => item.depotPath === file) ?? null;
  const diffPath = fileItem?.depotPath ?? "";
  const diffRev = fileItem?.rev ?? "";
  const [loadedDiff, setLoadedDiff] = useState<{ key: string; diff: FileDiff | null } | null>(null);
  const revisionDiff = p4.revisionDiff;
  const diffKey = diffPath && diffRev ? `${diffPath}\0${diffRev}` : "";
  const diff = loadedDiff?.key === diffKey ? loadedDiff.diff : null;
  const diffLoading = diffKey !== "" && loadedDiff?.key !== diffKey;
  const loadSubmitted = p4.loadSubmitted;
  const currentUser = connection?.user ?? "";
  const loaded = useRef("");

  useEffect(() => {
    if (history) return;
    if (!connection || loaded.current === scope) return;
    loaded.current = scope;
    void loadSubmitted(false);
  }, [connection, history, loadSubmitted, scope]);

  useEffect(() => {
    if (selectedSubmitted || submittedLoading || submitted.length === 0) return;
    void selectSubmitted(submitted[0].id);
  }, [selectSubmitted, selectedSubmitted, submitted, submittedLoading]);

  useEffect(() => {
    if (!diffPath || !diffRev) return;
    const key = `${diffPath}\0${diffRev}`;
    let live = true;
    void revisionDiff(diffPath, diffRev)
      .then((next) => {
        if (live) setLoadedDiff({ key, diff: next });
      })
      .catch((caught) => {
        if (!live) return;
        setLoadedDiff({ key, diff: null });
        const message = errorMessage(caught);
        if (message && message !== "Login cancelled") notifyP4Error(message);
      });
    return () => {
      live = false;
    };
  }, [diffPath, diffRev, revisionDiff]);

  const { submittedUser, submittedClient } = p4;
  async function loadMore() {
    if (needle) return loadSearchPage();
    if (paging.current) return;
    if (!p4.submittedHasMore || p4.submittedLoading) return;
    paging.current = true;
    try {
      await loadSubmitted(p4.submitted.length > 0);
    } finally {
      paging.current = false;
    }
  }

  const loadMoreRef = useRef(loadMore);
  const autoLoads = useRef({ key: "", count: 0 });
  useEffect(() => {
    loadMoreRef.current = loadMore;
  });

  useEffect(() => {
    const node = viewport;
    if (!node || !hasMore || searching || p4.submittedLoading) return;
    if (!needle && changes.length === 0) return;
    if (node.scrollHeight > node.clientHeight + 48) return;
    const key = `${needle}\n${submittedUser}\n${submittedClient}`;
    if (autoLoads.current.key !== key) autoLoads.current = { key, count: 0 };
    if (autoLoads.current.count >= 4) return;
    autoLoads.current.count += 1;
    void loadMoreRef.current();
  }, [viewport, changes.length, hasMore, needle, p4.submittedLoading, search?.scannedThrough, searching, submittedClient, submittedUser]);

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    if (node.scrollHeight - node.scrollTop - node.clientHeight > 240) return;
    void loadMoreRef.current();
  }

  const detailError = history ? null : context.submittedError;
  const describing = Boolean(selectedSubmitted) && !detail && !detailError && submittedLoading;
  const listBusy = needle ? searching : submittedLoading && !describing;

  return (
    <ResizablePanelGroup orientation={stacked ? "vertical" : "horizontal"} className="min-h-0 min-w-0 flex-1">
      <ResizablePanel id="p4-submitted-list" defaultSize={stacked ? "48%" : "40%"} minSize={stacked ? "22%" : "28%"} maxSize={stacked ? "75%" : "56%"}>
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <div className={cn("grid shrink-0 gap-1.5 border-b p-2", stacked && "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]")}>
            <div className={stacked ? "contents" : "grid grid-cols-2 gap-1.5"}>
              <FilterMenu
                label={t("p4.user")}
                value={p4.submittedUser}
                emptyLabel={t("p4.allUsers")}
                pinned={currentUser ? { label: t("p4.me"), value: currentUser } : undefined}
                options={withCurrent(users, p4.submittedUser || currentUser)}
                onOpen={ensureUsers}
                onChange={(user) => {
                  const client = user && user === p4.submittedUser ? p4.submittedClient : "";
                  p4.setSubmittedFilter(user, client);
                  if (user) ensureClients(user);
                }}
              />
              <FilterMenu
                label={t("p4.workspace")}
                value={p4.submittedClient}
                emptyLabel={t("p4.allWorkspaces")}
                options={withCurrent(
                  p4.submittedUser ? clients : [],
                  p4.submittedClient || connection?.client || "",
                )}
                onOpen={() => ensureClients(p4.submittedUser)}
                onChange={(client) => p4.setSubmittedFilter(p4.submittedUser, client)}
              />
            </div>
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("p4.filterChangelists")}
              className="h-8"
            />
          </div>
          <div ref={viewportRef} className="@container relative min-h-0 flex-1 overflow-auto px-1 py-1" onScroll={onScroll}>
            {changes.length === 0 ? (
              listBusy ? (
                <HistorySkeleton fill label={needle ? t("p4.searchingChangelists") : t("p4.loadingChangelists")} />
              ) : (
                <p className="p-4 text-sm text-muted-foreground">
                  {needle ? t("p4.noMatchingChangelists") : t("p4.noChangelists")}
                </p>
              )
            ) : (
              <>
                <div style={{ paddingTop: before, paddingBottom: after }}>
                  {changes.slice(start, end).map((change, offset) => (
                    <SubmittedRow key={change.id} change={change} active={change.id === selectedSubmitted}
                      before={start + offset > 0} after={start + offset < changes.length - 1 || hasMore}
                      busy={p4.busy} historyScope={historyScope} getRevision={p4.getRevision}
                      selectSubmitted={selectSubmitted} setRevisionTarget={setRevisionTarget} />
                  ))}
                </div>
                {listBusy ? (
                  <p className="px-2 py-2 text-center text-xs text-muted-foreground">
                    {needle ? t("p4.searchingOlderChangelists") : t("p4.loading")}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>
        {streamDiff ? <P4StreamDiffDialog target={streamDiff} onClose={() => setStreamDiff(null)} /> : null}

        {revisionTarget ? <P4GetRevisionDialog target={revisionTarget} onClose={() => setRevisionTarget(null)} /> : null}
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="p4-submitted-main" defaultSize={stacked ? "52%" : "60%"} minSize={stacked ? "25%" : "36%"}>
        <ResizablePanelGroup orientation={stacked ? "horizontal" : "vertical"} className="min-h-0 min-w-0">
          <ResizablePanel id="p4-submitted-files" defaultSize={stacked ? "34%" : "32%"} minSize={stacked ? "20%" : "16%"} maxSize={stacked ? "55%" : undefined}>
            <P4ChangeFiles detail={detail} summary={meta} file={file} loading={describing} binaryPath={diff?.binary ? diff.path : undefined} onSelect={setPicked} onStream={detail?.stream ? () => setStreamDiff({kind:"submitted", path:detail.stream!.path, change:detail.id}) : undefined} />
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel id="p4-submitted-diff" defaultSize={stacked ? "66%" : "68%"} minSize={stacked ? "30%" : "24%"}>
            {detailError && selectedSubmitted ? (
              <div role="alert" className="flex h-full items-start gap-2 overflow-auto p-3 text-xs text-destructive">
                <span className="min-w-0 flex-1 break-words">{detailError}</span>
                <Button size="xs" variant="outline" onClick={() => void p4.selectSubmitted(selectedSubmitted)}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : (
              <P4Diff
                fileSource={fileItem ? { kind: "revision", path: fileItem.depotPath, revision: fileItem.rev } : undefined}
                diff={diff}
                loading={diffLoading || describing}
                empty={
                  !p4.selectedSubmitted
                    ? t("p4.selectAChangelist")
                    : detail && detail.files.length === 0
                      ? t("p4.noFilesInThisChangelist")
                      : file
                        ? t("p4.noDifferencesInThisFile")
                        : t("p4.selectAFileToSeeItsDiff")
                }
              />
            )}
          </ResizablePanel>
        </ResizablePanelGroup>
      </ResizablePanel>
    </ResizablePanelGroup>

  );
}

function changeMatches(change: P4Changelist, needle: string) {
  return (
    change.id.includes(needle) ||
    change.user.toLowerCase().includes(needle) ||
    change.description.toLowerCase().includes(needle)
  );
}

function mergeById(remote: P4Changelist[], local: P4Changelist[]) {
  const byId = new Map<string, P4Changelist>();
  for (const change of remote) byId.set(change.id, change);
  for (const change of local) {
    if (!byId.has(change.id)) byId.set(change.id, change);
  }
  return [...byId.values()].sort((left, right) => Number(right.id) - Number(left.id));
}

const SubmittedRow = memo(function SubmittedRow({
  change, active, before, after, historyScope, busy, getRevision, selectSubmitted, setRevisionTarget,
}: Pick<ReturnType<typeof useP4>, "busy" | "getRevision" | "selectSubmitted"> & {
  change: P4Changelist;
  active: boolean;
  before: boolean;
  after: boolean;
  historyScope?: string;
  setRevisionTarget: (target: P4RevisionTarget) => void;
}) {
  useTranslation();
  return (
    <LazyContextMenu content={() => (
      <ContextMenuContent className="min-w-44">
        <ContextMenuItem disabled={busy} onSelect={() => {
          void getRevision({
            paths: [],
            ...(historyScope ? {targets:[{path:historyScope,recursive:true}]} : {changeId:change.id}),
            mode: "latest",
            value: "",
            force: false,
            safe: false,
            changelistFilesOnly: false,
            removeNotInLabel: false,
            preview: false,
          }).catch(() => { /* The operation reports errors. */ });
        }}>
          <DownloadIcon />{t("p4.getLatest")}
        </ContextMenuItem>
        <ContextMenuItem disabled={busy} onSelect={() => setRevisionTarget(historyScope ? {path:historyScope,recursive:true,revision:change.id} : {changeId:change.id,revision:change.id})}><HistoryIcon />{t("p4.getRevision")}</ContextMenuItem>
      </ContextMenuContent>
    )}>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-7 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted/70",
            active && "bg-muted",
          )}
          onClick={() => void selectSubmitted(change.id)}
        >
          <SubmittedHistoryMarker before={before} after={after} className="-my-1.5" />
          <ChangeNumber id={change.id} />
          <span title={change.description} className="min-w-0 flex-1 truncate text-xs">
            {changeSummary(change.description) || t("p4.noDescription")}
          </span>
          <HistoryMetadata vcs="perforce" name={change.user} time={change.time} />
        </button>
      </ContextMenuTrigger>
    </LazyContextMenu>
  );
});
