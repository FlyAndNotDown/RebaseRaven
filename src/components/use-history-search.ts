import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/i18n";
import { expandHistoryRevs, gitApi } from "@/lib/git";
import { errorCode, errorMessage } from "@/lib/native-error";
import { COMMIT_PAGE } from "@/state/session";
import { sameRefs } from "@/state/snapshot-compare";
import type { BranchList, CommitSummary } from "@/types/git";

type Search = {
  path: string;
  query: string;
  revs: string[];
};

type Page = {
  request: Search;
  items: CommitSummary[];
  hasMore: boolean;
  error?: string;
  invalidFilters?: boolean;
};

export function useHistorySearch(repoPath: string | undefined, historyRevs: string[], branches?: BranchList, headId?: string | null) {
  // Each submission owns a reader, even when retrying the same text.
  const [submission, submit] = useState({ query: "" });
  const [page, setPage] = useState<Page | null>(null);
  const [loadingPageFor, setLoadingPageFor] = useState<Search | null>(null);
  const pendingPage = useRef<Search | null>(null);
  const active = useRef<{ request: Search; reader: ReturnType<typeof gitApi.openHistorySearch> } | null>(null);

  // Watch tip moves, but don't restart a scan for status-only refreshes.
  const [refs, setRefs] = useState(branches);
  const changed = useMemo(() => refs !== branches && (!refs || !branches || !sameRefs(refs, branches)), [refs, branches]);
  if (changed) setRefs(branches);
  const revKey = historyRevs.join("\0");
  const revs = useMemo(() => expandHistoryRevs(revKey ? revKey.split("\0") : [], refs), [revKey, refs]);
  const request = useMemo(() => repoPath && submission.query ? {
    path: repoPath, query: submission.query, revs, headId,
  } : null, [repoPath, submission, revs, headId]);
  const answered = request && page?.request === request ? page : null;
  const searching = Boolean(request && (!answered || loadingPageFor === request));

  useEffect(() => {
    if (!request) return;
    const { path, query, revs } = request;
    const reader = gitApi.openHistorySearch();
    const owner = { request, reader };
    active.current = owner;
    void reader.then(handle => {
      if (active.current !== owner) return [];
      return gitApi.getCommits(path, COMMIT_PAGE, 0, { query, rid: handle.rid }, revs, items => {
        if (active.current === owner) setPage({ request, items, hasMore: false });
      });
    }).then(items => {
      if (active.current === owner) setPage({ request, items, hasMore: items.length === COMMIT_PAGE });
    }).catch(error => {
      if (active.current !== owner) return;
      const invalidFilters = errorCode(error) === "conflictingHistoryFilters";
      setPage({ request, items: [], hasMore: false, invalidFilters, error: errorMessage(error) });
    });
    return () => {
      active.current = null;
      void reader.then(handle => handle.close()).catch(() => {});
    };
  }, [request]);

  async function loadMoreSearch() {
    const owner = active.current;
    if (!request || owner?.request !== request || !answered?.hasMore || searching || pendingPage.current === request) return;
    pendingPage.current = request;
    setLoadingPageFor(request);
    try {
      const handle = await owner.reader;
      if (active.current !== owner) return;
      const more = await gitApi.getCommits(request.path, COMMIT_PAGE, answered.items.length,
        { query: request.query, rid: handle.rid }, request.revs);
      if (active.current === owner) {
        setPage({ request, items: answered.items.concat(more), hasMore: more.length === COMMIT_PAGE });
      }
    } catch (error) {
      if (active.current === owner) setPage({ ...answered, error: errorMessage(error) });
    } finally {
      if (pendingPage.current === request) {
        pendingPage.current = null;
        setLoadingPageFor(null);
      }
    }
  }

  return {
    setApplied(query: string) {
      setPage(null);
      submit({ query });
    },
    retry: answered?.invalidFilters ? undefined : () => submit({ ...submission }),
    selectionScope: request, searchingMode: Boolean(request), searching,
    results: answered?.items ?? null, searchHasMore: answered?.hasMore ?? false,
    searchError: searching ? null : answered?.invalidFilters ? t("git.ui.conflicting_history_filters") : answered?.error,
    loadMoreSearch,
  };
}
