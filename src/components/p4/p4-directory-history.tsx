import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { P4Submitted, type SubmittedHistoryModel } from "@/components/p4/p4-submitted";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { mergeChangePage } from "@/lib/p4-pages";
import { useP4Pick } from "@/state/p4-context";
import type { P4ChangePage } from "@/types/p4";
import { useP4HistoryDetail } from "./use-p4-history-detail";

const empty: P4ChangePage = { changes: [], hasMore: true, scannedThrough: null };

export function P4DirectoryHistory({ path }: { path: string }) {
  const { pathHistory } = useP4Pick(["pathHistory"]);
  const { selected, detail, loading: describing, error: detailError, select, retry } = useP4HistoryDetail();
  const [page, setPage] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ user: "", client: "" });
  const [failure, setFailure] = useState<{ message: string; more: boolean } | null>(null);
  const pageRef = useRef(page);
  useLayoutEffect(() => { pageRef.current = page; }, [page]);
  const filterRef = useRef(filters);
  const live = useRef(false);
  const pending = useRef<AbortController | null>(null);

  const loadSubmitted = useCallback(async (more = false) => {
    if (!live.current || pending.current || (more && !pageRef.current.hasMore)) return;
    const before = more ? pageRef.current.scannedThrough : null;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setFailure(null);
    if (!more) {
      setPage(empty);
      select(null);
    }
    try {
      const request = { ...filterRef.current, query: "", before, limit: 50, scanLimit: 500 };
      const next = await pathHistory(path, request, controller.signal);
      if (!controller.signal.aborted) setPage(current => mergeChangePage(current.changes, next, before));
    } catch (caught) {
      if (!controller.signal.aborted) setFailure({ message: p4DisplayError(caught), more });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, [path, pathHistory, select]);

  const selectSubmitted = useCallback((id: string) => {
    if (live.current && detail?.id !== id) select(id);
  }, [detail, select]);

  const cancelPage = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  const setSubmittedFilter = useCallback((user: string, client: string) => {
    if (filterRef.current.user === user && filterRef.current.client === client) return;
    filterRef.current = { user, client };
    setFilters(filterRef.current);
    cancelPage();
    void loadSubmitted(false);
  }, [cancelPage, loadSubmitted]);

  const searchSubmitted = useCallback<SubmittedHistoryModel["searchSubmitted"]>(
    (query, before, limit, scanLimit, signal) =>
      pathHistory(path, { ...filterRef.current, query, before, limit, scanLimit }, signal),
    [path, pathHistory],
  );

  useEffect(() => {
    live.current = true;
    let current = true;
    void Promise.resolve().then(() => { if (current) void loadSubmitted(false); });
    return () => {
      current = false;
      live.current = false;
      cancelPage();
    };
  }, [cancelPage, loadSubmitted]);

  const history: SubmittedHistoryModel = {
    submitted: page.changes, submittedHasMore: page.hasMore, submittedLoading: loading,
    submittedUser: filters.user, submittedClient: filters.client,
    selectedSubmitted: selected, submittedDetail: detail, submittedDescribing: describing,
    loadSubmitted, selectSubmitted, setSubmittedFilter, searchSubmitted,
    failure: detailError ? { message: detailError, retry }
      : failure ? { message: failure.message, retry: () => void loadSubmitted(failure.more) } : undefined,
  };
  return <div className="flex min-h-0 flex-1 flex-col">
    <P4Submitted layout="stacked" history={history} historyScope={path} />
  </div>;
}
