import { p4DisplayError } from "@/lib/p4-operation-preview";
import { mergeChangePage } from "@/lib/p4-pages";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { p4Api } from "@/lib/p4";
import type { P4Connection } from "@/types/p4";
import { sameP4Connection, type P4Session } from "./p4-session";

interface SubmittedOptions {
  activePerforceId: string;
  sessionRef: RefObject<P4Session | null>;
  cache: RefObject<Map<string, P4Session>>;
  updateSession: (id: string, update: (current: P4Session) => P4Session) => void;
  patch: (update: Partial<P4Session>) => void;
  guard: <T>(connection: P4Connection, read: () => Promise<T>) => Promise<T>;
  report: (error: unknown) => void;
}

export function useP4Submitted({ activePerforceId, sessionRef, cache, updateSession, patch, guard, report }: SubmittedOptions) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const requests = useRef(new Map<string, AbortController>());
  const submittedLoading = busy.has(`${activePerforceId}:list`);
  const submittedDescribing = busy.has(`${activePerforceId}:detail`);

  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const request of active.values()) request.abort();
      active.clear();
    };
  }, []);

  const begin = useCallback((key: string) => {
    requests.current.get(key)?.abort();
    const request = new AbortController();
    requests.current.set(key, request);
    setBusy(current => current.has(key) ? current : new Set(current).add(key));
    return request;
  }, []);

  const finish = useCallback((key: string, controller: AbortController) => {
    if (requests.current.get(key) !== controller) return;
    requests.current.delete(key);
    setBusy(current => withoutKey(current, key));
  }, []);

  const invalidateSubmitted = useCallback((tabId: string) => {
    for (const key of [`${tabId}:list`, `${tabId}:detail`]) {
      const controller = requests.current.get(key);
      if (controller) {
        controller.abort();
        finish(key, controller);
      }
    }
  }, [finish]);

  const loadSubmitted = useCallback(
    async (more = false) => {
      const current = sessionRef.current;
      if (!current) return;
      if (more && (!current.submittedHasMore || current.submittedCursor == null)) return;
      const key = `${current.tabId}:list`;
      const controller = begin(key);
      try {
        const oldest = more ? current.submittedCursor : null;
        const request = {
          user: current.submittedUser, client: current.submittedClient, query: "",
          limit: 50, scanLimit: 500, before: oldest,
        };
        const page = await guard(current.connection, () =>
          p4Api.submitted(current.connection, null, request, controller.signal),
        );
        if (requests.current.get(key) !== controller) return;
        const latest = cache.current.get(current.tabId);
        if (
          !latest ||
          !sameP4Connection(latest.connection, current.connection) ||
          latest.submittedUser !== current.submittedUser ||
          latest.submittedClient !== current.submittedClient
        ) {
          return;
        }
        const merged = mergeChangePage(latest.submitted, page, oldest);
        updateSession(current.tabId, value => ({
          ...value, submitted: merged.changes, submittedHasMore: merged.hasMore, submittedCursor: merged.scannedThrough,
        }));
      } catch (caught) {
        if (requests.current.get(key) === controller) report(caught);
      } finally {
        finish(key, controller);
      }
    },
    [begin, cache, finish, guard, report, sessionRef, updateSession],
  );

  const setSubmittedFilter = useCallback(
    (user: string, client: string) => {
      const current = sessionRef.current;
      if (!current || (current.submittedUser === user && current.submittedClient === client)) return;
      invalidateSubmitted(current.tabId);
      patch({
        submittedUser: user,
        submittedClient: client,
        submitted: [],
        submittedHasMore: true,
        submittedCursor: null,
        selectedSubmitted: null,
        submittedError: null, submittedDetail: null,
      });
      void loadSubmitted(false);
    },
    [invalidateSubmitted, loadSubmitted, patch, sessionRef],
  );

  const selectSubmitted = useCallback(
    async (id: string) => {
      const current = sessionRef.current;
      if (!current) return;
      if (current.selectedSubmitted === id && current.submittedDetail?.id === id) return;
      patch({ selectedSubmitted: id, submittedError: null, submittedDetail: null });
      const key = `${current.tabId}:detail`;
      const controller = begin(key);
      const publish = (result: Partial<P4Session>) => {
        if (requests.current.get(key) !== controller) return;
        updateSession(current.tabId, latest =>
          sameP4Connection(latest.connection, current.connection) && latest.selectedSubmitted === id
            ? { ...latest, ...result }
            : latest,
        );
      };
      try {
        const { change } = await guard(current.connection, () => p4Api.describe(current.connection, id, controller.signal));
        publish({ submittedDetail: change });
      } catch (caught) {
        publish({ submittedError: p4DisplayError(caught) });
      } finally {
        finish(key, controller);
      }
    },
    [begin, finish, guard, patch, sessionRef, updateSession],
  );

  return { loadSubmitted, selectSubmitted, setSubmittedFilter, submittedLoading, submittedDescribing, invalidateSubmitted };
}

function withoutKey(values: ReadonlySet<string>, key: string) {
  const next = new Set(values);
  next.delete(key);
  return next;
}
