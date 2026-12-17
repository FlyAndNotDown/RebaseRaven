import { useCallback, useRef, useState, type RefObject } from "react";
import { p4Api } from "@/lib/p4";
import type { P4Changelist, P4Connection } from "@/types/p4";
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
  const requests = useRef(new Map<string, symbol>());
  const submittedLoading = busy.has(`${activePerforceId}:list`) || busy.has(`${activePerforceId}:detail`);

  const begin = useCallback((key: string) => {
    const token = Symbol();
    requests.current.set(key, token);
    setBusy(current => new Set(current).add(key));
    return token;
  }, []);

  const finish = useCallback((key: string, token: symbol) => {
    if (requests.current.get(key) !== token) return;
    requests.current.delete(key);
    setBusy(current => withoutKey(current, key));
  }, []);

  const invalidateSubmitted = useCallback((tabId: string) => {
    for (const key of [`${tabId}:list`, `${tabId}:detail`]) {
      const token = requests.current.get(key);
      if (token) finish(key, token);
    }
  }, [finish]);

  const loadSubmitted = useCallback(
    async (more = false) => {
      const current = sessionRef.current;
      if (!current) return;
      const key = `${current.tabId}:list`;
      const token = begin(key);
      try {
        const oldest = more ? oldestChange(current.submitted) : null;
        const page = await guard(current.connection, () =>
          p4Api.submitted(
            current.connection,
            current.submittedUser,
            current.submittedClient,
            50,
            oldest,
          ),
        );
        if (requests.current.get(key) !== token) return;
        const latest = cache.current.get(current.tabId);
        if (
          !latest ||
          !sameP4Connection(latest.connection, current.connection) ||
          latest.submittedUser !== current.submittedUser ||
          latest.submittedClient !== current.submittedClient
        ) {
          return;
        }
        const submitted = more ? mergeChanges(latest.submitted, page.changes) : page.changes;
        updateSession(current.tabId, (value) => ({ ...value, submitted, submittedHasMore: page.hasMore }));
      } catch (caught) {
        if (requests.current.get(key) === token) report(caught);
      } finally {
        finish(key, token);
      }
    },
    [begin, cache, finish, guard, report, sessionRef, updateSession],
  );

  const setSubmittedFilter = useCallback(
    (user: string, client: string) => {
      const current = sessionRef.current;
      if (!current || (current.submittedUser === user && current.submittedClient === client)) return;
      patch({
        submittedUser: user,
        submittedClient: client,
        submitted: [],
        submittedHasMore: true,
        selectedSubmitted: null,
        submittedDetail: null,
        submittedDiffs: [],
      });
      void loadSubmitted(false);
    },
    [loadSubmitted, patch, sessionRef],
  );

  const selectSubmitted = useCallback(
    async (id: string) => {
      const current = sessionRef.current;
      if (!current) return;
      if (current.selectedSubmitted === id && current.submittedDetail?.id === id) return;
      patch({ selectedSubmitted: id, submittedDetail: null, submittedDiffs: [] });
      const key = `${current.tabId}:detail`;
      const token = begin(key);
      try {
        const described = await guard(current.connection, () => p4Api.describe(current.connection, id));
        if (requests.current.get(key) !== token) return;
        const latest = cache.current.get(current.tabId);
        if (!latest || !sameP4Connection(latest.connection, current.connection) || latest.selectedSubmitted !== id) return;
        updateSession(current.tabId, (value) => ({ ...value,
          selectedSubmitted: id,
          submittedDetail: described.change,
          submittedDiffs: [],
        }));
      } catch (caught) {
        if (requests.current.get(key) !== token) return;
        const latest = cache.current.get(current.tabId);
        if (!latest || !sameP4Connection(latest.connection, current.connection) || latest.selectedSubmitted !== id) return;
        report(caught);
      } finally {
        finish(key, token);
      }
    },
    [begin, cache, finish, guard, patch, report, sessionRef, updateSession],
  );

  return { loadSubmitted, selectSubmitted, setSubmittedFilter, submittedLoading, invalidateSubmitted };
}

function oldestChange(changes: P4Changelist[]) {
  const numbers = changes.map((change) => Number(change.id)).filter((value) => Number.isFinite(value) && value > 0);
  if (numbers.length === 0) return null;
  return Math.min(...numbers);
}

function mergeChanges(current: P4Changelist[], next: P4Changelist[]) {
  const seen = new Set(current.map((change) => change.id));
  return [...current, ...next.filter((change) => !seen.has(change.id))];
}

function withoutKey(values: ReadonlySet<string>, key: string) {
  const next = new Set(values);
  next.delete(key);
  return next;
}
