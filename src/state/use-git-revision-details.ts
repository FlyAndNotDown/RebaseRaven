import { useWorkspacePick } from "./workspace-context";
import type { GitSessionAccess } from "./repository-operations";
import type { CompareRevision, RevisionComparison } from "@/types/git";
import type { GitActions } from "./git-context";
import { errorMessage } from "@/lib/native-error";
import { useActivityActions } from "./activity-context";
import { startTransition, useMemo } from "react";
import { t } from "@/i18n";
import { emptyBinaryDiff, gitApi } from "@/lib/git";
import type { RepoSession, StashSelection } from "@/state/session";

function afterPaint() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

type DetailActions = Pick<GitActions,
  "selectCommit" | "selectCommitFile" | "selectStash" | "selectStashFile" |
  "retryRevision" | "openComparison" | "swapComparison" | "closeComparison" | "selectCompareFile"
> & { loadComparison: (base: CompareRevision, head: CompareRevision, tab?: string) => Promise<void> };

export function useGitRevisionDetails({
  activeRepoPath, operations, sessionsRef, patchSession,
}: GitSessionAccess & { activeRepoPath: () => string | null }) {
  const { activeTabIdRef, prefsRef, tabsRef } = useWorkspacePick(["activeTabIdRef", "prefsRef", "tabsRef"]);
  const { beginActivity, patchActivity, endActivity } = useActivityActions();

  return useMemo<DetailActions>(() => {
    async function commit(id: string, requested?: string, force = false) {
      const root = activeRepoPath();
      const tab = activeTabIdRef.current;
      if (!root) return;
      const current = sessionsRef.current[tab];
      const selected = current?.historySelection;
      const shown = current?.commitDetails;
      if (requested === undefined && current?.comparison) {
        patchSession(tab, { view: "history", historySelection: { type: "commit", id } });
        return;
      }
      if (!force && current?.view === "history" && selected?.id === id) {
        const ready = selected.path != null && current.historyDiff?.path === selected.path;
        if (requested !== undefined && ready && selected.path === requested) return;
        if (requested === undefined && shown?.commit.id === id &&
            (!shown.files.length || (ready && shown.files.some(file => file.path === selected.path)))) return;
      }

      const signal = operations.latestRead(tab, "history");
      const publish = (patch: Partial<RepoSession>) => startTransition(() => {
        if (!signal.aborted) patchSession(tab, patch);
      });
      patchSession(tab, {
        ...(force ? {} : { view: "history" }), historySelection: { type: "commit", id, path: requested },
        historyDiffError: null, historyDiff: null,
        ...(requested === undefined ? { commitDetails: null } : {}),
      });
      await afterPaint();
      if (signal.aborted) return;

      const latest = sessionsRef.current[tab];
      const cached = requested !== undefined && latest?.commitDetails?.commit.id === id ? latest.commitDetails : null;
      const activity = beginActivity(
        cached ? t("operations.loading_file_diff") : t("operations.loading_commit_files"),
        cached ? requested : latest?.snapshot?.repo.name, undefined, tab,
      );
      try {
        const details = cached ?? await gitApi.getCommitDetails(root, id);
        if (signal.aborted) return;
        const file = requested === undefined ? details.files[0] : details.files.find(item => item.path === requested);
        const target = requested ?? file?.path;
        publish({
          commitDetails: details,
          historySelection: { type: "commit", id, path: target },
          historyDiff: file?.binary ? emptyBinaryDiff(file.path, file.oldPath) : null,
        });
        if (target !== undefined && !file?.binary) {
          if (!cached) patchActivity(activity, { label: t("operations.loading_file_diff"), detail: target });
          const historyDiff = await gitApi.getCommitDiff(root, id, target, prefsRef.current.diffIgnoreWhitespace, signal);
          if (signal.aborted) return;
          publish({ historyDiff });
        }
        await afterPaint();
      } catch (error) {
        if (signal.aborted) return;
        patchSession(tab, { historyDiff: null, historyDiffError: errorMessage(error) });
      } finally {
        endActivity(activity);
      }
    }

    // Commit previews and comparisons publish into the same history pane.
    async function compare(tab: string, comparison: RevisionComparison) {
      const owner = tabsRef.current.find(item => item.id === tab);
      if (owner?.kind !== "repo" || owner.vcs !== "git") return;
      const { base, head, path } = comparison;
      const signal = operations.latestRead(tab, "history");
      if (!comparison.files) patchSession(tab, { view: "history", comparison, historyDiff: null, historyDiffError: null });
      try {
        const files = comparison.files ?? await gitApi.compareRevisions(owner.path, base.rev, head.rev);
        if (signal.aborted) return;
        const file = path === null ? files[0] : files.find(item => item.path === path);
        patchSession(tab, {
          comparison: { base, head, files, path: file?.path ?? null }, historyDiffError: null,
          historyDiff: file?.binary ? emptyBinaryDiff(file.path, file.oldPath) : null,
        });
        if (!file || file.binary) return;
        const historyDiff = await gitApi.compareFileDiff(
          owner.path, base.rev, head.rev, file.path, prefsRef.current.diffIgnoreWhitespace, file.oldPath, signal,
        );
        if (!signal.aborted) patchSession(tab, { historyDiff });
      } catch (error) {
        if (signal.aborted) return;
        patchSession(tab, { historyDiff: null, historyDiffError: errorMessage(error) });
      }
    }

    function loadComparison(base: CompareRevision, head: CompareRevision, tab = activeTabIdRef.current) {
      return compare(tab, { base, head, files: null, path: null });
    }

    async function stash({ id, entryId, index }: Pick<StashSelection, "id" | "entryId" | "index">, requested?: string, force = false) {
      const root = activeRepoPath();
      const tab = activeTabIdRef.current;
      if (!root) return;
      const current = sessionsRef.current[tab];
      const selected = current?.stashSelection?.entryId === entryId ? current.stashSelection : null;
      const cached = current?.stashDetails?.id === id ? current.stashDetails : null;
      if (!force && selected) {
        const ready = selected.path != null && current.stashDiff?.path === selected.path;
        if (requested !== undefined && ready && selected.path === requested) return;
        if (requested === undefined && cached && (!cached.files.length || ready)) return;
      }
      const signal = operations.latestRead(tab, "stash");
      const selection: StashSelection = { type: "stash", id, entryId, index, path: requested };
      const file = requested === undefined ? undefined : cached?.files.find(item => item.path === requested);
      patchSession(tab, {
        stashSelection: selection, stashDiffError: null,
        ...(requested === undefined ? { stashDetails: null } : {}),
        stashDiff: file?.binary ? emptyBinaryDiff(file.path, file.oldPath) : null,
      });
      if (file?.binary) return;

      const activity = beginActivity(
        requested === undefined ? t("operations.loading_stash") : t("operations.loading_file_diff"),
        requested ?? current?.snapshot?.repo.name, undefined, tab,
      );
      try {
        let path = requested;
        if (path === undefined) {
          const details = await gitApi.getStashDetails(root, id);
          if (signal.aborted) return;
          // A refresh can move this entry while Git is reading its files.
          const latest = sessionsRef.current[tab]?.stashSelection;
          if (latest?.entryId !== entryId) return;
          const first = details.files[0];
          patchSession(tab, {
            stashDetails: details,
            stashSelection: { ...latest, path: first?.path },
            stashDiff: first?.binary ? emptyBinaryDiff(first.path, first.oldPath) : null,
          });
          if (!first || first.binary) return;
          path = first.path;
          patchActivity(activity, { label: t("operations.loading_file_diff"), detail: path });
        }
        const stashDiff = await gitApi.getStashDiff(root, id, path, prefsRef.current.diffIgnoreWhitespace, signal);
        if (!signal.aborted) patchSession(tab, { stashDiff });
      } catch (error) {
        if (signal.aborted) return;
        patchSession(tab, { stashDiff: null, stashDiffError: errorMessage(error) });
      } finally {
        endActivity(activity);
      }
    }

    return {
      loadComparison,
      async retryRevision(source) {
        const tab = activeTabIdRef.current;
        const current = sessionsRef.current[tab];
        if (!current) return;
        const { stashSelection, comparison, historySelection } = current;
        if (source === "stash") {
          if (stashSelection) await stash(stashSelection, stashSelection.path, true);
        } else if (comparison) {
          await compare(tab, comparison);
        } else if (historySelection) {
          await commit(historySelection.id, historySelection.path, true);
        }
      },
      openComparison: (base, head) => void loadComparison(base, head),
      swapComparison() {
        const current = sessionsRef.current[activeTabIdRef.current]?.comparison;
        if (current) void loadComparison(current.head, current.base);
      },
      closeComparison() {
        const tab = activeTabIdRef.current;
        operations.invalidateRead(tab, "history");
        const selected = sessionsRef.current[tab]?.historySelection;
        patchSession(tab, {
          comparison: null, historyDiff: null, historyDiffError: null,
          historySelection: selected ? { type: "commit", id: selected.id } : null,
        });
        if (selected) void commit(selected.id);
      },
      async selectCompareFile(path) {
        const tab = activeTabIdRef.current;
        const current = sessionsRef.current[tab]?.comparison;
        if (current?.files?.some(file => file.path === path)) await compare(tab, { ...current, path });
      },
      selectCommit: id => commit(id),
      selectCommitFile: commit,
      selectStash: item => stash(item),
      async selectStashFile(entryId, path) {
        const selection = sessionsRef.current[activeTabIdRef.current]?.stashSelection;
        if (selection?.entryId === entryId) await stash(selection, path);
      },
    };
  }, [activeRepoPath, activeTabIdRef, beginActivity, endActivity, operations, patchActivity, patchSession, prefsRef, sessionsRef, tabsRef]);
}
