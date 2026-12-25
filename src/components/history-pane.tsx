import { HistoryFooter } from "@/components/history-footer";
import { useHistoryPaging } from "@/lib/use-history-paging";
import { CommitList, ROW_HEIGHT, type CommitRowAction } from "./history-commit-list";
import { useHistorySearch } from "./use-history-search";
import { t, useTranslation } from "@/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileClockIcon, SearchIcon } from "lucide-react";
import { CommitLine, CreateBranchDialog, CreateTagDialog } from "@/components/create-ref-dialogs";
import { Button } from "@/components/ui/button";
import { HoverTip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InteractiveRebaseDialog } from "@/components/lazy-dialogs";
import { MergeDialog, RebaseOntoDialog } from "@/components/rebase-dialog";
import { HistorySkeleton } from "@/components/skeletons";
import { ScrollArea } from "@/components/ui/scroll-area";
import { gitApi } from "@/lib/git";
import { updateCommitGraph } from "@/lib/commit-graph";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";
import { useGitPick, type ResetMode } from "@/state/git-context";
import { comparisonPair, orderReplayCommits, replayCommitBatch } from "@/state/repository-actions";
import type { CommitSummary } from "@/types/git";
import { toast } from "sonner";

const RESET_MODES: { id: ResetMode; labelKey: string; detailKey: string }[] = [
  {
    id: "soft",
    labelKey: "git.ui.soft",
    detailKey: "git.ui.move_the_branch_staged_and_unstaged_changes_stay",
  },
  {
    id: "mixed",
    labelKey: "git.ui.mixed",
    detailKey: "git.ui.move_the_branch_and_unstage_working_tree_changes_stay_this_is_the_default",
  },
  {
    id: "hard",
    labelKey: "git.ui.hard",
    detailKey: "git.ui.move_the_branch_and_discard_tracked_changes_in_the_index_and_working_tree",
  },
  {
    id: "merge",
    labelKey: "git.ui.merge",
    detailKey: "git.ui.move_the_branch_stops_if_an_unstaged_edit_overlaps_a_file_that_would_change",
  },
  {
    id: "keep",
    labelKey: "git.ui.keep",
    detailKey: "git.ui.move_the_branch_stops_if_a_file_that_would_change_has_local_edits",
  },
];

const NO_COMMITS: CommitSummary[] = [];

export function HistoryPane() {
  useTranslation();
  const {
    activeTabId,
    commits,
    commitsHasMore,
    commitsLoading,
    historySelection,
    selectCommit,
    ensureHistory,
    loadMoreCommits,
    historyRevs,
    snapshot,
    revertCommit,
    cherryPickCommit,
    resetCommit,
    createPatch,
    openComparison,
    setOpenPanel,
    setView,
    undoLastCommit,
  } = useGitPick([
    "activeTabId",
    "commits",
    "commitsHasMore",
    "commitsLoading",
    "historySelection",
    "selectCommit",
    "ensureHistory",
    "loadMoreCommits",
    "historyRevs",
    "snapshot",
    "revertCommit",
    "cherryPickCommit",
    "resetCommit",
    "createPatch",
    "openComparison",
    "setOpenPanel",
    "setView",
    "undoLastCommit",
  ]);
  const [query, setQuery] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const [branchCommit, setBranchCommit] = useState<CommitSummary | null>(null);
  const [tagCommit, setTagCommit] = useState<CommitSummary | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "revert" | "cherry-pick"; commits: CommitSummary[] } | null>(
    null,
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectAnchor = useRef<string | null>(null);
  const [resetTarget, setResetTarget] = useState<CommitSummary | null>(null);
  const [resetMode, setResetMode] = useState<ResetMode>("mixed");
  const [rebaseTarget, setRebaseTarget] = useState<CommitSummary | null>(null);
  const [mergeTarget, setMergeTarget] = useState<CommitSummary | null>(null);
  const [interactiveTarget, setInteractiveTarget] = useState<CommitSummary | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const headPushed = Boolean(snapshot?.repo.upstream) && snapshot?.repo.ahead === 0;
  const canResetBranch = Boolean(snapshot?.repo.currentBranch) && !snapshot?.repo.isDetached;
  const canRebase = canResetBranch && !snapshot?.repo.operation;
  const currentBranch = snapshot?.repo.currentBranch;
  const selectedId = historySelection?.id ?? null;
  const repoPath = snapshot?.repo.path;
  const { setApplied, searchingMode, searching, results, searchHasMore, loadMoreSearch, searchError, retry } =
    useHistorySearch(repoPath, historyRevs, snapshot?.branches, snapshot?.repo.headId);
  const visible = searchingMode ? (results ?? NO_COMMITS) : commits;
  const graphSource = searchingMode || !visible.length ? NO_COMMITS : visible;
  const [layout, setLayout] = useState(() => updateCommitGraph(graphSource));
  if (layout.commits !== graphSource) setLayout(updateCommitGraph(graphSource, layout));
  const graph = layout.rows;
  const loading = searchingMode ? searching : commitsLoading;
  const hasMore = searchingMode ? searchHasMore : commitsHasMore;
  const effectiveSelection = useMemo(
    () => (selectedIds.length > 0 ? selectedIds : selectedId ? [selectedId] : []),
    [selectedId, selectedIds],
  );
  const selectionRef = useRef({ visible, effectiveSelection, selectedId });
  useLayoutEffect(() => {
    selectionRef.current = { visible, effectiveSelection, selectedId };
  });
  const rows = useWindowedRows(visible.length, ROW_HEIGHT);
  const onRowAction = useCallback(
    (action: CommitRowAction) => {
      switch (action.type) {
        case "select":
          void selectCommit(action.id);
          break;
        case "branch":
          setBranchCommit(action.commit);
          break;
        case "tag":
          setTagCommit(action.commit);
          break;
        case "copy-message":
          if (repoPath) void gitApi.getCommitMessage(repoPath, action.commit.id).then(async message => {
            if (!message) {toast.error(t("git.ui.nothing_to_copy")); return;}
            await navigator.clipboard.writeText(message);
            toast.success(t("git.ui.copied_message"));
          }).catch(() => toast.error(t("git.ui.could_not_copy")));
          break;
        case "compare": {
          const { base, head } = comparisonPair(action.commits);
          if (!base || !head) break;
          openComparison(
            { rev: base.id, label: base.shortId },
            { rev: head.id, label: head.shortId },
          );
          break;
        }
        case "revert":
          setConfirm({ kind: "revert", commits: [action.commit] });
          break;
        case "revert-many":
          setConfirm({
            kind: "revert",
            commits: orderReplayCommits(action.commits, "revert"),
          });
          break;
        case "cherry-pick":
          setConfirm({ kind: "cherry-pick", commits: [action.commit] });
          break;
        case "cherry-pick-many":
          setConfirm({
            kind: "cherry-pick",
            commits: orderReplayCommits(action.commits, "cherry-pick"),
          });
          break;
        case "copy-hashes":
          void navigator.clipboard.writeText(action.commits.map((commit) => commit.id).join("\n")).then(
            () => toast.success(action.commits.length === 1 ? t("git.ui.copied_commit_hash") : t("git.ui.copied_commit_hashes")),
            () => toast.error(t("git.ui.could_not_copy")),
          );
          break;
        case "reset":
          setResetMode("mixed");
          setResetTarget(action.commit);
          break;
        case "patch":
          void createPatch(action.commit);
          break;
        case "rebase":
          setRebaseTarget(action.commit);
          break;
        case "merge":
          setMergeTarget(action.commit);
          break;
        case "interactive":
          setInteractiveTarget(action.commit);
          break;
        case "undo":
          if (headPushed) setConfirmUndo(true);
          else void undoLastCommit();
          break;
      }
    },
    [repoPath, createPatch, headPushed, openComparison, selectCommit, undoLastCommit],
  );

  const selectRows = useCallback(
    (id: string, mode: "single" | "toggle" | "range") => {
      const { visible, effectiveSelection: base, selectedId } = selectionRef.current;
      const ids = visible.map((commit) => commit.id);
      if (mode === "toggle") {
        const next = base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
        setSelectedIds(next);
        if (next.length === 1) {
          const only = next[0];
          if (only) void selectCommit(only);
        }
        selectAnchor.current = id;
        return;
      }
      const anchor = selectAnchor.current ?? selectedId;
      if (mode === "range" && anchor) {
        const start = ids.indexOf(anchor);
        const end = ids.indexOf(id);
        if (start >= 0 && end >= 0) {
          const [from, to] = start < end ? [start, end] : [end, start];
          setSelectedIds(ids.slice(from, to + 1));
          return;
        }
      }
      setSelectedIds([id]);
      selectAnchor.current = id;
      void selectCommit(id);
    },
    [selectCommit],
  );

  const selectedCommits = useCallback(() => {
    const { visible, effectiveSelection } = selectionRef.current;
    const chosen = new Set(effectiveSelection);
    return visible.filter((commit) => chosen.has(commit.id));
  }, []);

  useEffect(() => {
    void ensureHistory();
  }, [ensureHistory]);

  const loadMore = searchingMode ? loadMoreSearch : loadMoreCommits;
  useHistoryPaging(rows.viewport, visible, visible.length > 0 && hasMore && !loading && !searchError, loadMore);

  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Tooltip open={showHelp} onOpenChange={setShowHelp}>
            <TooltipTrigger asChild>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  setShowHelp(false);
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setApplied(query.trim());
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setQuery("");
                    setApplied("");
                  }
                }}
                placeholder={t("git.ui.search_commits_author_path_content_since")}
                className="h-7 pl-7"
              />
            </TooltipTrigger>
            <TooltipContent align="start" className="max-w-sm whitespace-pre-line">
              {t("git.dynamic.searchHelp") + "\n" +
              "author:name  path:src/file.cs  content:\"text added or removed\"\n" +
              "regex:pattern  since:2.weeks  until:2026-01-01"}
            </TooltipContent>
          </Tooltip>
        </div>
        <HoverTip label={t("git.ui.reflog")}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("git.ui.reflog")}
            onClick={() => setOpenPanel("reflog")}
          >
            <FileClockIcon />
          </Button>
        </HoverTip>
      </div>
      <ScrollArea className="@container min-h-0 flex-1" viewportRef={rows.viewportRef}>
        {visible.length === 0 ? (
          loading ? (
            <HistorySkeleton fill label={searchingMode ? t("git.ui.searching") : t("git.ui.loading_history")} />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
              {searchError ? (
                <p role="alert" className="max-w-full break-words text-destructive">{searchError}</p>
              ) : (
                <p role="status">{searchingMode ? t("git.ui.no_matching_commits") : t("git.ui.no_commits_yet")}</p>
              )}
              {searchingMode ? (
                <div className="flex flex-wrap justify-center gap-2">
                  {searchError && retry ? <Button variant="outline" size="sm" onClick={retry}>{t("common.retry")}</Button> : null}
                  <Button variant="outline" size="sm" onClick={() => { setQuery(""); setApplied(""); }}>{t("git.ui.clear_filter")}</Button>
                </div>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setView("changes")}>{t("git.ui.review_changes")}</Button>
              )}
            </div>
          )
        ) : (
          <>
            <CommitList
              commits={visible}
              graph={graph}
              showGraph={!searchingMode}
              selectedIds={effectiveSelection}
              start={rows.start}
              end={rows.end}
              before={rows.before}
              after={rows.after}
              canResetBranch={canResetBranch}
              canRebase={canRebase}
              onSelect={selectRows}
              onAction={onRowAction}
              getSelectedCommits={selectedCommits}
            />
            {searchError ? <p role="alert" className="px-3 pt-2 text-xs break-words text-destructive">{searchError}</p> : null}
            <HistoryFooter loading={loading} hasMore={hasMore} onRetry={searchError ? loadMoreSearch : undefined} />
          </>
        )}
      </ScrollArea>
      <CreateTagDialog
        commit={tagCommit}
        open={Boolean(tagCommit)}
        onOpenChange={(open) => {
          if (!open) setTagCommit(null);
        }}
      />
      <CreateBranchDialog
        commit={branchCommit}
        open={Boolean(branchCommit)}
        onOpenChange={(open) => {
          if (!open) setBranchCommit(null);
        }}
      />
      <Dialog open={confirmUndo} onOpenChange={setConfirmUndo}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("git.ui.undo_a_pushed_commit")}</DialogTitle>
            <DialogDescription>
              {t("git.dynamic.undoPushedDescription", { commit: snapshot?.headCommit?.summary ?? t("git.dynamic.lastCommit"), upstream: snapshot?.repo.upstream })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmUndo(false)}>{t("git.ui.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmUndo(false);
                void undoLastCommit();
              }}
            >{t("git.ui.undo_commit")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(confirm)} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader className="min-w-0">
            <DialogTitle>
              {confirm?.kind === "revert"
                ? confirm.commits.length > 1
                  ? t("git.dynamic.revertCommits", { count: confirm.commits.length })
                  : t("git.ui.revert_this_commit")
                : confirm && confirm.commits.length > 1
                  ? t("git.dynamic.cherryPickCommits", { count: confirm.commits.length })
                  : t("git.ui.cherry_pick_this_commit")}
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === "revert"
                ? confirm.commits.length > 1
                  ? t("git.ui.creates_new_commits_that_undo_these_changes_newest_first")
                  : t("git.ui.creates_a_new_commit_that_undoes_this_change_on_the_current_branch")
                : confirm && confirm.commits.length > 1
                  ? t("git.ui.applies_these_commits_onto_the_current_branch_oldest_first")
                  : t("git.ui.applies_this_commit_onto_the_current_branch")}
            </DialogDescription>
          </DialogHeader>
          {confirm && confirm.commits.length > 1 ? (
            <div className="mt-2 space-y-1">
              {confirm.commits.map((commit) => (
                <CommitLine key={commit.id} commit={commit} />
              ))}
            </div>
          ) : (
            <CommitLine commit={confirm?.commits[0]} />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirm(null)}>{t("git.ui.cancel")}</Button>
            <Button
              type="button"
              variant={confirm?.kind === "revert" ? "destructive" : "default"}
              onClick={() => {
                const next = confirm;
                if (!next) return;
                setConfirm(null);
                void replayCommitBatch(
                  activeTabId,
                  next.commits,
                  next.kind === "revert" ? revertCommit : cherryPickCommit,
                );
              }}
            >
              {confirm?.kind === "revert" ? t("git.ui.revert") : t("git.ui.cherry_pick")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(resetTarget)}
        onOpenChange={(open) => {
          if (!open) setResetTarget(null);
        }}
      >
        <DialogContent className="overflow-hidden sm:max-w-md">
          <form
            className="min-w-0"
            onSubmit={(event) => {
              event.preventDefault();
              const commit = resetTarget;
              if (!commit) return;
              setResetTarget(null);
              void resetCommit(commit.id, resetMode);
            }}
          >
            <DialogHeader className="min-w-0 pr-6">
              <DialogTitle className="truncate">{t("git.dynamic.resetBranch", { name: currentBranch ?? t("git.ui.branch") })}</DialogTitle>
              <DialogDescription>{t("git.ui.moves_this_branch_to_the_selected_commit")}</DialogDescription>
            </DialogHeader>
            <CommitLine commit={resetTarget} />
            <div className="mt-3 flex flex-col gap-1">
              {RESET_MODES.map((mode) => {
                const selected = resetMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={selected}
                    className={cn(
                      "rounded-md border px-2.5 py-2 text-left",
                      selected
                        ? "border-foreground/30 bg-muted"
                        : "border-transparent hover:bg-muted/60",
                    )}
                    onClick={() => setResetMode(mode.id)}
                  >
                    <span className="text-sm font-medium">{t(mode.labelKey)}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{t(mode.detailKey)}</span>
                  </button>
                );
              })}
            </div>
            <DialogFooter className="mt-4">
              <Button type="button" variant="outline" onClick={() => setResetTarget(null)}>{t("git.ui.cancel")}</Button>
              <Button type="submit" variant={resetMode === "hard" ? "destructive" : "default"}>
                {resetMode === "hard" ? t("git.ui.hard_reset") : t("git.ui.reset")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <MergeDialog
        target={mergeTarget ? { onto: mergeTarget.id, label: mergeTarget.shortId } : null}
        onOpenChange={(open) => {
          if (!open) setMergeTarget(null);
        }}
      />
      <RebaseOntoDialog
        target={
          rebaseTarget
            ? { onto: rebaseTarget.id, label: rebaseTarget.shortId }
            : null
        }
        onOpenChange={(open) => {
          if (!open) setRebaseTarget(null);
        }}
      />
      <InteractiveRebaseDialog
        onto={
          interactiveTarget
            ? { id: interactiveTarget.id, label: interactiveTarget.shortId }
            : null
        }
        onOpenChange={(open) => {
          if (!open) setInteractiveTarget(null);
        }}
      />
    </div>
  );
}
