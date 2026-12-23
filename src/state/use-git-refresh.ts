import { useWorkspacePick } from "./workspace-context";
import type { GitSessionAccess } from "./repository-operations";
import { reportError } from "./repository-error";
import { useActivityActions } from "./activity-context";
import { startTransition, useCallback, useEffect, useMemo, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import { findRepoTab, type ChangeSelection, type RepoSession } from "@/state/session";
import { reconcileChangeSelection } from "@/state/change-selection";
import {
  historyGraphChanged,
  isStatusRefresh,
  keepRemoteBranches,
  mergeRefreshHint,
  sameDiff,
  sameSnapshot,
  shouldReloadWorkdirDiff,
  shouldRefreshBinaryDiff,
  type RefreshHint,
} from "@/state/snapshot-compare";
import type { StashInfo, StatusSnapshot, WorkspaceSnapshot } from "@/types/git";

interface RefreshOptions extends GitSessionAccess {
  sessions: Record<string, RepoSession>;
  invalidateHistory: (id: string, reload: boolean) => void;
  refetchStaleHistory: (id: string) => void;
}

type RefreshSource =
  | { kind: "watch"; hint: RefreshHint }
  | { kind: "manual" }
  | { kind: "mutation"; paths?: string[] };

export function useGitRefresh({
  sessions, operations, sessionsRef, patchSession, invalidateHistory, refetchStaleHistory,
}: RefreshOptions) {
  const { tabsRef, prefsRef, activeTabIdRef } = useWorkspacePick(["tabsRef", "prefsRef", "activeTabIdRef"]);
  const { runActivity } = useActivityActions();
  const stashPatchFor = useCallback((tabId: string, stashes: StashInfo[]): Partial<RepoSession> => {
    const selection = sessionsRef.current[tabId]?.stashSelection;
    if (!selection) return {};
    const match = stashes.find((stash) => stash.id === selection.id);
    if (!match) {
      operations.invalidateRead(tabId, "stash");
      return { stashSelection: null, stashDetails: null, stashDiff: null };
    }
    if (match.index !== selection.index) {
      return { stashSelection: { ...selection, index: match.index } };
    }
    return {};
  }, [operations, sessionsRef]);

  const requestChangeDiff = useCallback(async (tabId: string, repoPath: string, selection: ChangeSelection, quiet = false, refreshBinary = true) => {
    const isCurrent = operations.latestRead(tabId, "change");
    try {
      const changeDiff = await gitApi.getWorkdirDiff(
        repoPath,
        selection.path,
        selection.staged,
        prefsRef.current.diffIgnoreWhitespace,
      );
      if (!isCurrent()) return;
      if ((refreshBinary && changeDiff.binary) || !sameDiff(sessionsRef.current[tabId]?.changeDiff ?? null, changeDiff)) {
        patchSession(tabId, { changeDiff });
      }
    } catch (error) {
      if (!isCurrent() || quiet) return;
      patchSession(tabId, { changeDiff: null });
      reportError(error);
    }
  }, [operations, patchSession, prefsRef, sessionsRef]);

  const applySnapshot = useCallback((
    tabId: string, path: string, result: WorkspaceSnapshot | StatusSnapshot, source: RefreshSource,
  ) => {
    const latest = sessionsRef.current[tabId];
    const base = latest?.snapshot;
    const snapshot = "status" in result
      ? source.kind === "manual" ? result : keepRemoteBranches(base, result)
      : base && { ...base, status: result };
    if (!snapshot) return;
    const previous = latest?.changeSelection ?? null;
    const selection = reconcileChangeSelection(previous, snapshot.status);
    const changed = selection !== previous;
    const moved = source.kind === "mutation" && base?.repo.headId !== snapshot.repo.headId;
    if (changed) operations.invalidateRead(tabId, "change");
    const publish = () => {
      const same = source.kind === "watch" && sameSnapshot(base, snapshot);
      if (same && !changed) return;
      const updateStash = !same && (source.kind !== "mutation" || base?.stashes !== snapshot.stashes);
      patchSession(tabId, {
        ...(!same ? { snapshot } : {}),
        ...(changed ? { changeDiff: null, changeSelection: selection } : {}),
        ...(updateStash ? stashPatchFor(tabId, snapshot.stashes) : {}),
        ...(moved ? { commitsLoaded: false, commitsHasMore: true } : {}),
      });
    };
    if (source.kind === "watch") startTransition(publish);
    else publish();

    if (selection) {
      const touched = source.kind === "watch" ? shouldReloadWorkdirDiff(source.hint, path, selection.path)
        : source.kind === "manual" || !source.paths || source.paths.includes(selection.path);
      if (changed || touched) {
        const binary = source.kind !== "watch" || shouldRefreshBinaryDiff(source.hint, path, selection.path);
        void requestChangeDiff(tabId, path, selection, true, binary);
      }
    }
    if (moved) refetchStaleHistory(tabId);
    if (source.kind !== "mutation" && historyGraphChanged(base, snapshot)) {
      invalidateHistory(tabId, latest?.view === "history");
    }
  }, [invalidateHistory, operations, patchSession, refetchStaleHistory, requestChangeDiff, sessionsRef, stashPatchFor]);

  // One worker per repository. A refresh in one repo does not hold up the others,
  // and hints for the same repo still collapse into a single follow-up pass.
  const refreshFlight = useRef({
    running: new Set<string>(),
    queued: new Map<string, RefreshHint>(),
  });

  const refreshRepo = useCallback(
    (path: string, hint?: RefreshHint) => {
      const flight = refreshFlight.current;
      const incoming = hint ?? { paths: [], overflow: true };
      const existing = flight.queued.get(path);
      if (existing) mergeRefreshHint(existing, incoming);
      else {
        flight.queued.set(path, {
          overflow: incoming.overflow,
          paths: incoming.overflow ? [] : [...incoming.paths],
        });
      }
      if (flight.running.has(path)) return;
      flight.running.add(path);
      void (async () => {
        try {
          for (;;) {
            const job = flight.queued.get(path);
            if (!job) break;
            const tab = findRepoTab(tabsRef.current, path, "git");
            const pending = tab && operations.pendingWrite(tab.id);
            if (pending) {
              // Fold events from the index, HEAD and worktree into one refresh
              // after Git finishes or pauses for conflict resolution.
              await pending;
              continue;
            }
            flight.queued.delete(path);
            if (!tab) continue;
            const current = sessionsRef.current[tab.id];
            const valid = operations.read(tab.id);
            try {
              const previous = current?.snapshot;
              const statusOnly = previous && isStatusRefresh(job, path);
              const result = statusOnly ? await gitApi.refreshStatus(path)
                : await gitApi.refreshWorkspace(path, Boolean(previous?.branches.remoteLoaded));
              if (!valid()) continue;
              applySnapshot(tab.id, path, result, { kind: "watch", hint: job });
            } catch {
              // Watch refreshes stay quiet when a repo is mid-write.
            }
          }
        } finally {
          flight.running.delete(path);
          if (flight.queued.has(path)) {
            const job = flight.queued.get(path);
            if (job) {
              flight.queued.delete(path);
              refreshRepo(path, job);
            }
          }
        }
      })();
    },
    [applySnapshot, operations, sessionsRef, tabsRef],
  );

  const refreshRepository = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const repoPath = tab?.kind === "repo" ? tab.path : null;
    if (!repoPath) return;
    const valid = operations.read(tabId);
    const current = sessionsRef.current[tabId];
    try {
      const snapshot = await runActivity(
        t("operations.refreshing"),
        current?.snapshot?.repo.name,
        () => gitApi.refreshWorkspace(repoPath, true),
        false,
        tabId,
      );
      if (!valid()) return;
      applySnapshot(tabId, repoPath, snapshot, { kind: "manual" });
    } catch (error) {
      reportError(error);
    }
  }, [activeTabIdRef, applySnapshot, operations, runActivity, sessionsRef, tabsRef]);

  const watchedKey = useMemo(
    () =>
      Object.values(sessions)
        .filter((item) => item.snapshot)
        .map((item) => item.path)
        .sort((left, right) => left.localeCompare(right))
        .join("\n"),
    [sessions],
  );

  useEffect(() => {
    void gitApi.syncWatches(watchedKey ? watchedKey.split("\n") : []).catch(() => undefined);
  }, [watchedKey]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ path: string; paths?: string[]; overflow?: boolean } | string>("repo-changed", (event) => {
      const payload = event.payload;
      if (typeof payload === "string") {
        refreshRepo(payload, { paths: [], overflow: true });
        return;
      }
      refreshRepo(payload.path, {
        paths: payload.paths ?? [],
        overflow: payload.overflow ?? true,
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshRepo]);

  const refreshAfterReplay = useCallback(async (tabId = activeTabIdRef.current) => {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const repoPath = tab?.kind === "repo" ? tab.path : null;
    if (!repoPath) return;
    const valid = operations.read(tabId);
    try {
      const snapshot = keepRemoteBranches(
        sessionsRef.current[tabId]?.snapshot,
        await gitApi.refreshWorkspace(repoPath),
      );
      if (!valid()) return;
      const dirty = snapshot.status.staged.length > 0 || snapshot.status.unstaged.length > 0;
      const headChanged = sessionsRef.current[tabId]?.snapshot?.repo.headId !== snapshot.repo.headId;
      patchSession(tabId, {
        snapshot,
        ...(dirty || snapshot.repo.operation ? { view: "changes" } : {}),
        ...(headChanged
          ? {
              commitsLoaded: false,
              commitsHasMore: true,
            }
          : {}),
      });
      if (headChanged) refetchStaleHistory(tabId);
    } catch {
      /* the original error is already shown */
    }
  }, [activeTabIdRef, operations, patchSession, refetchStaleHistory, sessionsRef, tabsRef]);

  return { refreshRepository, requestChangeDiff, refreshAfterReplay, applySnapshot };
}
