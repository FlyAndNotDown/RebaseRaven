import type { GitSessionAccess } from "./repository-operations";
import { useCallback, useRef } from "react";
import { t } from "@/i18n";
import { errorMessage, expandHistoryRevs, gitApi, isCancelled } from "@/lib/git";
import { useActivityActions } from "./activity-context";
import { reportError } from "./repository-error";
import { COMMIT_PAGE } from "./session";
import { sameRevs } from "./snapshot-compare";
import { useWorkspacePick } from "./workspace-context";

type BranchRead = { isCurrent: () => boolean; done: Promise<void> };

export function useGitHistory({ operations, sessionsRef, patchSession }: GitSessionAccess) {
  const { activeTabIdRef, tabsRef, saveHistory } = useWorkspacePick(["activeTabIdRef", "tabsRef", "saveHistory"]);
  const { runActivity } = useActivityActions();
  const branchReads = useRef(new Map<string, BranchRead>());
  const ensureBranches = useCallback(async (force = false, tabId = activeTabIdRef.current) => {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const base = sessionsRef.current[tabId]?.snapshot?.branches;
    if (tab?.kind !== "repo" || tab.vcs !== "git" || !base) return;
    if (!force) {
      if (base.remoteLoaded) return;
      const pending = branchReads.current.get(tabId);
      if (pending?.isCurrent()) return pending.done;
    }

    // A status-only update shares the same refs. A forced refresh, new refs
    // or a replacement tab at the same path supersedes the old read.
    const ownsSession = operations.owner(tabId);
    const read: BranchRead = {
      isCurrent: () => branchReads.current.get(tabId) === read && ownsSession() &&
        sessionsRef.current[tabId]?.snapshot?.branches === base,
      done: Promise.resolve(),
    };
    branchReads.current.set(tabId, read);
    read.done = (async () => {
      try {
        const branches = await gitApi.getBranches(tab.path);
        const snapshot = sessionsRef.current[tabId]?.snapshot;
        if (snapshot && read.isCurrent()) patchSession(tabId, { snapshot: { ...snapshot, branches } });
      } catch (error) {
        if (read.isCurrent() && !isCancelled(error)) reportError(error);
      } finally {
        if (branchReads.current.get(tabId) === read) branchReads.current.delete(tabId);
      }
    })();
    return read.done;
  }, [activeTabIdRef, operations, patchSession, sessionsRef, tabsRef]);

  const loadHistoryPage = useCallback(
    async (tabId: string, reset: boolean) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      const repoPath = tab?.kind === "repo" ? tab.path : null;
      const current = sessionsRef.current[tabId];
      if (!repoPath || !current) return;
      if (!reset && (!current.commitsLoaded || current.commitsLoading || !current.commitsHasMore)) {
        return;
      }

      const owner = operations.latestRead(tabId, "commits");
      const skip = reset ? 0 : current.commits.length;
      const revs = expandHistoryRevs(current.historyRevs, current.snapshot?.branches);
      patchSession(tabId, { commitsLoading: true, commitsError: undefined });
      try {
        const page = await runActivity(
          reset ? t("operations.loading_history") : t("operations.loading_earlier_history"),
          current.snapshot?.repo.name,
          () => gitApi.getCommits(repoPath, COMMIT_PAGE, skip, undefined, revs, reset ? (commits) => {
            if (!owner.aborted) patchSession(tabId, { commits });
          } : undefined, reset ? (branches) => {
            if (owner.aborted || branchReads.current.get(tabId)?.isCurrent()) return;
            const snapshot = sessionsRef.current[tabId]?.snapshot;
            if (snapshot && snapshot.branches === current.snapshot?.branches) {
              patchSession(tabId, { snapshot: { ...snapshot, branches } });
            }
          } : undefined),
          false,
          tabId,
        );
        if (owner.aborted) return;
        const previous = sessionsRef.current[tabId]?.commits ?? [];
        patchSession(tabId, {
          commits: reset ? page : page.length ? previous.concat(page) : previous,
          commitsLoaded: true,
          commitsHasMore: page.length === COMMIT_PAGE,
          commitsLoading: false,
        });
      } catch (error) {
        if (owner.aborted) return;
        // A preview is not a complete page and must never advance the cursor.
        patchSession(tabId, {
          commitsLoading: false,
          commitsError: isCancelled(error) ? undefined : errorMessage(error),
          ...(reset ? { commits: [], commitsLoaded: false, commitsHasMore: true } : {}),
        });
      }
    },
    [operations, patchSession, runActivity, sessionsRef, tabsRef],
  );

  const ensureHistory = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const current = sessionsRef.current[tabId];
    if (!current || current.commitsLoaded || current.commitsLoading) return;
    await loadHistoryPage(tabId, true);
  }, [activeTabIdRef, loadHistoryPage, sessionsRef]);

  // For callers that already marked history stale in their own patch. Bumping
  // the read token keeps a page that was in flight from marking it loaded again.
  const refetchStaleHistory = useCallback(
    (tabId: string) => {
      if (sessionsRef.current[tabId]?.view === "history") void loadHistoryPage(tabId, true);
      else {
        operations.invalidateRead(tabId, "commits");
        patchSession(tabId, { commitsLoading: false });
      }
    },
    [operations, loadHistoryPage, patchSession, sessionsRef],
  );

  const invalidateHistory = useCallback(
    (tabId: string, reload: boolean) => {
      if (reload) {
        void loadHistoryPage(tabId, true);
        return;
      }
      operations.invalidateRead(tabId, "commits");
      patchSession(tabId, {
        commitsLoaded: false,
        commitsHasMore: true,
        commitsLoading: false,
      });
    },
    [operations, loadHistoryPage, patchSession],
  );

  const loadMoreCommits = useCallback(async () => {
    await loadHistoryPage(activeTabIdRef.current, false);
  }, [activeTabIdRef, loadHistoryPage]);

  const setHistoryRevs = useCallback(
    (revs: string[], tabId = activeTabIdRef.current) => {
      const current = sessionsRef.current[tabId];
      const next = [...new Set(revs.map((rev) => rev.trim()).filter(Boolean))];
      if (!current) return;
      if (sameRevs(current.historyRevs, next)) {
        if (!current.commitsLoaded && !current.commitsLoading) refetchStaleHistory(tabId);
        return;
      }

      // A changed filter owns a new list. A separately opened comparison can
      // stay visible, but an old commit read must not repopulate the details.
      if (!current.comparison) operations.invalidateRead(tabId, "history");
      patchSession(tabId, {
        historyRevs: next,
        commitsError: undefined,
        commits: [],
        historySelection: null,
        commitDetails: null,
        ...(!current.comparison ? { historyDiff: null, historyDiffError: null } : {}),
        commitsLoaded: false,
        commitsHasMore: true,
      });
      saveHistory(current.path, "revs", next);
      refetchStaleHistory(tabId);
    },
    [activeTabIdRef, operations, patchSession, saveHistory, refetchStaleHistory, sessionsRef],
  );

  const setHistoryExpanded = useCallback(
    (ids: string[], tabId = activeTabIdRef.current) => {
      const current = sessionsRef.current[tabId];
      const next = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
      if (!current || (current.historyExpanded !== null && sameRevs(current.historyExpanded, next))) {
        return;
      }

      patchSession(tabId, { historyExpanded: next });
      saveHistory(current.path, "expanded", next);
    },
    [activeTabIdRef, patchSession, saveHistory, sessionsRef],
  );

  return { ensureBranches, loadHistoryPage, ensureHistory, refetchStaleHistory, invalidateHistory, loadMoreCommits, setHistoryRevs, setHistoryExpanded };
}
