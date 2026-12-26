import { LatestPreview } from "./latest-preview";
import { useActivityActions } from "./activity-context";
import { t } from "@/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import {
  fileKey,
  mergeOpenedFiles,
  refreshPendingSession,
  type P4Session as Session,
} from "@/state/p4-session";
import { LoginCancelled, p4ReadRequest, pendingDiffRequest, pendingRefreshRequest } from "@/state/p4-requests";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import type { P4Changelist, P4Connection, P4OpenedDiff } from "@/types/p4";

export const PENDING_REUSE_MS = 30_000;

interface PendingUpdate {
  selectId?: string;
  touched?: string[];
  finalize?: (session: Session) => Session;
}

interface PendingOptions {
  sessionRef: RefObject<Session | null>;
  cache: RefObject<Map<string, Session>>;
  visibleSession: Session | null;
  ignoreWhitespace: boolean;
  updateSession: (id: string, update: (current: Session) => Session) => Session | null;
  guard: <T>(connection: P4Connection, run: () => Promise<T>) => Promise<T>;
  bumpFiles: (owner: Session, changedFiles?: string[]) => void;
  report: (error: unknown) => void;
}

export function useP4Pending({
  sessionRef, cache, visibleSession, ignoreWhitespace, updateSession, guard, bumpFiles, report,
}: PendingOptions) {
  const { beginActivity, endActivity } = useActivityActions();
  const previews = useRef(new Map<string, LatestPreview>());
  useEffect(() => {
    const jobs = previews.current;
    return () => {
      for (const job of jobs.values()) job.cancel();
      jobs.clear();
    };
  }, []);
  const pendingTokens = useRef(new Map<string, symbol>());
  const refreshing = useRef(new Map<string, { quiet: boolean }>());
  const invalidatePending = useCallback((id: string) => {
    refreshing.current.delete(id);
    pendingTokens.current.delete(id);
    previews.current.get(id)?.cancel();
    previews.current.delete(id);
  }, []);
  const whitespaceRef = useRef(ignoreWhitespace);
  useLayoutEffect(() => { whitespaceRef.current = ignoreWhitespace; }, [ignoreWhitespace]);
  const requestDiff = useCallback((current: Session, quiet = false) => {
    const preview = previews.current.get(current.tabId) ?? new LatestPreview();
    preview.cancel();
    if (current.view !== "pending") return;
    const file = current.selectedFile;
    if (!file || (current.selectedShelved && current.pendingShelves?.[current.selectedChange]?.status !== "ready")) return;
    const whitespace = whitespaceRef.current;
    const key = fileKey(current.selectedChange, file, current.selectedShelved, whitespace);
    if (current.diffFor === key && !current.diffError) return;
    if (current.diffError) {
      updateSession(current.tabId, value => ({ ...value, diffFor: "", diffError: undefined }));
    }
    previews.current.set(current.tabId, preview);
    function finish(diff: P4OpenedDiff | null, diffError?: string) {
      if (previews.current.get(current.tabId) !== preview) return;
      const latest = cache.current.get(current.tabId);
      if (latest?.connection !== current.connection ||
        fileKey(latest.selectedChange, latest.selectedFile, latest.selectedShelved, whitespaceRef.current) !== key) return;
      updateSession(current.tabId, value => ({ ...value, diff, diffFor: key, diffError }));
    }
    void preview.run(async signal => {
      try {
        const diff = await p4ReadRequest(
          pendingDiffRequest(current.connection, current.selectedChange, file, current.selectedShelved, whitespace, signal),
          quiet,
          request => guard(current.connection, request),
        );
        if (!signal.aborted) finish(diff);
      } catch (caught) {
        if (!signal.aborted) finish(null, p4DisplayError(caught) || t("common.retry"));
      }
    });
  }, [cache, guard, updateSession]);

  const retryDiff = useCallback(() => {
    const current = sessionRef.current;
    if (current?.diffError) requestDiff(current);
  }, [requestDiff, sessionRef]);

  const connection = visibleSession?.connection ?? null;
  const selectedFile = visibleSession?.selectedFile ?? null;
  const selectedShelved = visibleSession?.selectedShelved ?? false;
  const selectedChange = visibleSession?.selectedChange ?? "default";
  const diffKey = connection && selectedFile ? fileKey(selectedChange, selectedFile, selectedShelved, ignoreWhitespace) : "";
  const diffLoading = diffKey !== "" && visibleSession?.diffFor !== diffKey &&
    !(selectedShelved && visibleSession?.pendingShelves?.[selectedChange]?.status === "error");

  useEffect(() => {
    const current = sessionRef.current;
    if (current?.view === "pending") requestDiff(current);
  }, [ignoreWhitespace, requestDiff, sessionRef]);

  const reloadPending = useCallback(async (target: Session, options: PendingUpdate & {
    quiet?: boolean;
    activityId?: string;
    fresh?: boolean;
  } = {}) => {
    const { selectId, quiet = false, touched, activityId } = options;
    const owner = cache.current.get(target.tabId);
    if (owner?.connection !== target.connection) return;
    const overlapsRead = pendingTokens.current.has(target.tabId);
    const token = Symbol();
    pendingTokens.current.set(target.tabId, token);
    const currentOwner = () => {
      const latest = cache.current.get(target.tabId);
      return pendingTokens.current.get(target.tabId) === token && latest?.connection === target.connection
        ? latest : null;
    };
    const publish = (pending: P4Changelist[], enriching: boolean, partial = false) => {
      if (!currentOwner()) return;
      if (!enriching) previews.current.get(target.tabId)?.cancel();
      const next = updateSession(target.tabId, current => {
        const refreshed = {
          ...refreshPendingSession(current, pending, selectId, target.selectedChange, enriching),
          ...(partial ? { pendingShelves: current.pendingShelves } : {}),
          pendingRefreshedAt: enriching || partial ? current.pendingRefreshedAt : Date.now(),
        };
        // Select the operation's target before starting a preview for the new list.
        return !enriching && options.finalize ? options.finalize(refreshed) : refreshed;
      });
      if (next && !enriching) requestDiff(next, quiet);
    };
    try {
      const fresh = Date.now() - (owner.pendingRefreshedAt ?? 0) < PENDING_REUSE_MS;
      if (!overlapsRead && fresh && !owner.pendingEnriching && (!selectId || owner.pending.some(change => change.id === selectId)) &&
          owner.pending.length && touched?.length && touched.length <= 200 &&
          touched.every(path => path.startsWith("//") && !path.includes("...") && !/[*@#]/.test(path))) {
        const paths = new Set(touched);
        const rows = await p4Api.pendingFiles(target.connection, [...paths]).catch(() => null);
        const latest = currentOwner();
        if (!latest) return;
        const patched = rows && mergeOpenedFiles(latest.pending, paths, rows);
        if (patched) return publish(patched, false, true);
      }
      const pending = await pendingRefreshRequest(
        target.connection, quiet, (request) => guard(target.connection, request),
        (partial) => publish(partial, true), activityId, options.fresh,
      );
      publish(pending, false);
    } catch (error) {
      if (currentOwner()) throw error;
    } finally {
      if (pendingTokens.current.get(target.tabId) === token) {
        pendingTokens.current.delete(target.tabId);
        if (cache.current.get(target.tabId)?.pendingEnriching) {
          updateSession(target.tabId, current => ({ ...current, pendingEnriching: false }));
        }
      }
    }
  }, [cache, guard, requestDiff, updateSession]);

  const refresh = useCallback(async (quiet = false) => {
    const current = sessionRef.current;
    if (!current) return;
    const running = refreshing.current.get(current.tabId);
    if (running && (quiet || !running.quiet)) return;
    // A manual request supersedes a passive read, including its late preview.
    const request = { quiet };
    refreshing.current.set(current.tabId, request);
    const id = beginActivity(t("p4.refreshingWorkspace"), current.connection.client);
    try {
      await reloadPending(current, { quiet, fresh: !quiet, activityId: quiet ? undefined : id });
    } catch (caught) {
      if (!quiet && refreshing.current.get(current.tabId) === request) report(caught);
    } finally {
      if (refreshing.current.get(current.tabId) === request) refreshing.current.delete(current.tabId);
      endActivity(id);
      if (!quiet) bumpFiles(current);
    }
  }, [beginActivity, bumpFiles, endActivity, reloadPending, report, sessionRef]);

  const refreshAfterMutation = useCallback(async (owner: Session, update: PendingUpdate = {}) => {
    try {
      await reloadPending(owner, update);
    } catch (error) {
      if (!(error instanceof LoginCancelled)) toast.warning(t("p4.pendingRefreshFailed", { message: errorMessage(error) }));
    }
  }, [reloadPending]);

  const refreshFiles = useCallback(async (
    owner: Session, { changedFiles, ...update }: PendingUpdate & { changedFiles?: string[] } = {},
  ) => {
    await refreshAfterMutation(owner, update);
    bumpFiles(owner, changedFiles);
  }, [refreshAfterMutation, bumpFiles]);

  const recoverFiles = useCallback(async (owner: Session) => {
    await reloadPending(owner).catch(() => {});
    bumpFiles(owner);
  }, [reloadPending, bumpFiles]);

  return {
    refreshFiles, recoverFiles,
    connection, selectedChange, selectedFile, selectedShelved, diffKey, diffLoading, retryDiff,
    requestDiff, reloadPending, refresh, refreshAfterMutation, invalidatePending,
  };
}
