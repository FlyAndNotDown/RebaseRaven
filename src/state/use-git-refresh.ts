import { useWorkspacePick } from "./workspace-context";
import type { GitSessionAccess } from "./repository-operations";
import { reportError } from "./repository-error";
import { useActivityActions } from "./activity-context";
import { startTransition, useCallback, useEffect, useMemo, useRef } from "react";
import { subscribeRepoChanges } from "./use-repo-changed";
import { t } from "@/i18n";
import { errorMessage, gitApi } from "@/lib/git";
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

interface RefreshFlight {
  ownsSession: () => boolean;
  pending?: { hint: RefreshHint; manual: boolean };
  done: Promise<void>;
}

function queueRefresh(flight: RefreshFlight, hint?: RefreshHint) {
  const incoming = hint ?? { paths: [], overflow: true };
  if (flight.pending) {
    mergeRefreshHint(flight.pending.hint, incoming);
    flight.pending.manual ||= !hint;
  } else {
    flight.pending = { hint: { ...incoming, paths: [...incoming.paths] }, manual: !hint };
  }
}

export function useGitRefresh({
  sessions, operations, sessionsRef, patchSession, invalidateHistory, refetchStaleHistory,
}: RefreshOptions) {
  const { tabsRef, prefsRef, activeTabIdRef } = useWorkspacePick(["tabsRef", "prefsRef", "activeTabIdRef"]);
  const { runActivity } = useActivityActions();
  const stashPatchFor = useCallback((tabId: string, stashes: StashInfo[]): Partial<RepoSession> => {
    const selection = sessionsRef.current[tabId]?.stashSelection;
    if (!selection) return {};
    const match = stashes.find(stash => stash.entryId === selection.entryId);
    if (!match) {
      operations.invalidateRead(tabId, "stash");
      return { stashSelection: null, stashDetails: null, stashDiff: null, stashDiffError: null };
    }
    if (match.index !== selection.index) {
      return { stashSelection: { ...selection, index: match.index } };
    }
    return {};
  }, [operations, sessionsRef]);

  const requestChangeDiff = useCallback(async (tabId: string, repoPath: string, selection: ChangeSelection, quiet = false, refreshBinary = true) => {
    const owner = operations.latestRead(tabId, "change");
    if (sessionsRef.current[tabId]?.changeDiffError != null) patchSession(tabId, { changeDiffError: null });
    try {
      const changeDiff = await operations.changePreview(tabId).run(signal => {
        const session = sessionsRef.current[tabId];
        const untracked = !selection.staged && session?.snapshot?.status.unstaged
          .find(file => file.path === selection.path)?.kind === "untracked";
        return gitApi.getWorkdirDiff(
          repoPath, selection.path, selection.staged,
          session?.diffWhitespace ?? prefsRef.current.diffIgnoreWhitespace,
          signal, untracked,
        );
      });
      if (owner.aborted || !changeDiff) return;
      if ((refreshBinary && changeDiff.binary) || !sameDiff(sessionsRef.current[tabId]?.changeDiff ?? null, changeDiff)) {
        patchSession(tabId, { changeDiff });
      }
    } catch (error) {
      if (owner.aborted) return;
      if (quiet && sessionsRef.current[tabId]?.changeDiff) return;
      patchSession(tabId, { changeDiff: null, changeDiffError: errorMessage(error) });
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
    const same = source.kind === "watch" && sameSnapshot(base, snapshot);
    const publish = () => {
      if (same && !changed) return;
      const updateStash = !same && (source.kind !== "mutation" || base?.stashes !== snapshot.stashes);
      patchSession(tabId, {
        ...(!same ? { snapshot } : {}),
        ...(changed ? { changeDiff: null, changeDiffError: null, changeSelection: selection } : {}),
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
        void requestChangeDiff(tabId, path, selection, source.kind === "watch", binary);
      }
    }
    if (moved) refetchStaleHistory(tabId);
    const retryHistory = source.kind === "manual" && latest?.view === "history" &&
      !latest.commitsLoaded && !latest.commitsLoading;
    if (retryHistory || (!same && source.kind !== "mutation" && historyGraphChanged(base, snapshot))) {
      invalidateHistory(tabId, latest?.view === "history");
    }
  }, [invalidateHistory, operations, patchSession, refetchStaleHistory, requestChangeDiff, sessionsRef, stashPatchFor]);

  // Manual refreshes and watcher hints share one worker per tab. A status-only
  // event cannot supersede a full read that also contains HEAD and branch data.
  const flights = useRef(new Map<string, RefreshFlight>());
  const refreshRepo = useCallback((requestedPath: string, hint?: RefreshHint) => {
    const tab = findRepoTab(tabsRef.current, requestedPath, "git");
    if (!tab) return Promise.resolve();
    const { id, path } = tab;
    const existing = flights.current.get(id);
    if (existing?.ownsSession()) {
      queueRefresh(existing, hint);
      return existing.done;
    }
    const flight: RefreshFlight = { ownsSession: operations.owner(id), done: Promise.resolve() };
    queueRefresh(flight, hint);
    flights.current.set(id, flight);
    flight.done = (async () => {
      try {
        while (flight.pending && flight.ownsSession()) {
          const write = operations.pendingWrite(id);
          if (write) {
            await write;
            continue;
          }
          const job = flight.pending;
          flight.pending = undefined;
          if (findRepoTab(tabsRef.current, path, "git")?.id !== id) break;
          const { valid, interrupted } = operations.read(id);
          const previous = sessionsRef.current[id]?.snapshot;
          try {
            if (job.manual) {
              const snapshot = await runActivity(t("operations.refreshing"), previous?.repo.name,
                () => gitApi.refreshWorkspace(path, true), false, id);
              if (valid()) applySnapshot(id, path, snapshot, { kind: "manual" });
            } else {
              const result = previous && isStatusRefresh(job.hint, path)
                ? await gitApi.refreshStatus(path)
                : await gitApi.refreshWorkspace(path, Boolean(previous?.branches.remoteLoaded));
              if (valid()) applySnapshot(id, path, result, { kind: "watch", hint: job.hint });
            }
          } catch (error) {
            if (job.manual && valid()) reportError(error);
          } finally {
            if (!job.manual && interrupted()) queueRefresh(flight, job.hint);
          }
        }
      } finally {
        if (flights.current.get(id) === flight) flights.current.delete(id);
      }
    })();
    return flight.done;
  }, [applySnapshot, operations, runActivity, sessionsRef, tabsRef]);

  const refreshRepository = useCallback(async () => {
    const tab = tabsRef.current.find(item => item.id === activeTabIdRef.current);
    if (tab?.kind === "repo" && tab.vcs === "git") await refreshRepo(tab.path);
  }, [activeTabIdRef, refreshRepo, tabsRef]);

  const watchedKey = useMemo(
    () =>
      Object.values(sessions)
        .filter((item) => item.snapshot)
        .map((item) => item.path)
        .sort()
        .join("\0"),
    [sessions],
  );

  useEffect(() => {
    void gitApi.syncWatches(watchedKey ? watchedKey.split("\0") : []).catch(() => undefined);
  }, [watchedKey]);

  useEffect(() => subscribeRepoChanges(({ path, paths, overflow }) => {
    void refreshRepo(path, { paths: paths ?? [], overflow: overflow ?? true });
  }), [refreshRepo]);

  const refreshAfterReplay = useCallback(async (tabId = activeTabIdRef.current) => {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const repoPath = tab?.kind === "repo" ? tab.path : null;
    if (!repoPath) return;
    const { valid } = operations.read(tabId);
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
