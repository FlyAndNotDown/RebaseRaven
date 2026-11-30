import { useCallback, useEffect, useRef, type RefObject } from "react";
import { t } from "@/i18n";
import { normalizeRepoPath } from "@/lib/format";
import { gitApi } from "@/lib/git";
import { useActivityActions } from "./activity-context";
import type { RepositoryOperations } from "./repository-operations";
import type { RepoSession } from "./session";
import { sameSnapshot } from "./snapshot-compare";
import { useWorkspacePick, useWorkspaceSelect } from "./workspace-context";

interface AutoFetchOptions {
  operations: RepositoryOperations;
  sessionsRef: RefObject<Record<string, RepoSession>>;
  activeRepoPath: () => string | null;
  patchSession: (id: string, patch: Partial<RepoSession>) => void;
  invalidateHistory: (id: string, reload: boolean) => void;
}

export function useGitAutoFetch({ operations, sessionsRef, activeRepoPath, patchSession, invalidateHistory }: AutoFetchOptions) {
  const { activeTabIdRef, tabsRef, prefsRef } = useWorkspacePick(["activeTabIdRef", "tabsRef", "prefsRef"]);
  const autoFetchMinutes = useWorkspaceSelect(state => state.prefs.autoFetchMinutes);
  const { runActivity, cancelActivity } = useActivityActions();
  // When each repository last fetched, keyed by normalized path, so background
  // fetches wait a full interval after any fetch.
  const lastFetchRef = useRef<Record<string, number>>({});
  const fetchingRef = useRef(new Set<string>());
  const markFetched = useCallback((path?: string | null) => {
    const target = path ?? activeRepoPath();
    if (target) lastFetchRef.current[normalizeRepoPath(target)] = Date.now();
  }, [activeRepoPath]);

  /** Fetches every remote without prompts or toasts; failures stay quiet. */
  const backgroundFetch = useCallback(
    async (tabId: string, repoPath: string) => {
      const key = normalizeRepoPath(repoPath);
      if (fetchingRef.current.has(key)) return;
      fetchingRef.current.add(key);
      return operations.backgroundWrite(tabId, async (ownsSession, signal) => {
        lastFetchRef.current[key] = Date.now();
        try {
          const fetched = await runActivity(
            t("operations.fetching_in_the_background"),
            sessionsRef.current[tabId]?.snapshot?.repo.name,
            async (activityId) => {
              if (signal.aborted) return null;
              const stop = () => void cancelActivity(activityId);
              signal.addEventListener("abort", stop, { once: true });
              try {
                return await gitApi.fetchInBackground(repoPath, activityId, prefsRef.current.fetchPrune);
              } finally {
                signal.removeEventListener("abort", stop);
              }
            },
            true,
            tabId,
          );
          if (!fetched || !ownsSession() || signal.aborted) return;
          const current = sessionsRef.current[tabId];
          if (!current?.snapshot) return;
          const snapshot = { ...current.snapshot, ...fetched };
          if (!sameSnapshot(current.snapshot, snapshot)) {
            patchSession(tabId, { snapshot });
            invalidateHistory(tabId, current.view === "history");
          }
        } catch {
          // Offline, signed out, or cancelled: the next manual fetch will say why.
        } finally {
          const interval = prefsRef.current.autoFetchMinutes * 60_000;
          lastFetchRef.current[key] = Date.now() - (signal.aborted ? Math.max(0, interval - 30_000) : 0);
        }
      }).finally(() => {
        fetchingRef.current.delete(key);
      });
    },
    [cancelActivity, invalidateHistory, operations, patchSession, prefsRef, runActivity, sessionsRef],
  );

  useEffect(() => {
    const minutes = autoFetchMinutes;
    if (!minutes) return;
    const interval = minutes * 60_000;
    const timer = window.setInterval(() => {
      const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
      if (tab?.kind !== "repo") return;
      const snapshot = sessionsRef.current[tab.id]?.snapshot;
      if (!snapshot || snapshot.remotes.length === 0) return;
      const key = normalizeRepoPath(tab.path);
      const last = lastFetchRef.current[key];
      const now = Date.now();
      // A repository seen for the first time fetches about half a minute later.
      if (last === undefined) {
        lastFetchRef.current[key] = now - interval + 30_000;
        return;
      }
      if (now - last >= interval) void backgroundFetch(tab.id, tab.path);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [activeTabIdRef, backgroundFetch, autoFetchMinutes, sessionsRef, tabsRef]);

  return markFetched;
}
