import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { mergeChangePage } from "@/lib/p4-pages";
import type { P4ChangePage } from "@/types/p4";
import type { SubmittedHistoryModel } from "./p4-submitted";

export function useSubmittedSearch(query: string, scope: string, model: Pick<SubmittedHistoryModel, "submittedUser" | "submittedClient" | "searchSubmitted">) {
  const { submittedUser, submittedClient, searchSubmitted } = model;
  // A second visit to the same filters must not accept the first visit's requests.
  const request = useMemo(() => ({ scope, query, submittedUser, submittedClient, searchSubmitted }),
    [scope, query, submittedUser, submittedClient, searchSubmitted]);
  const [result, setResult] = useState<{ request: typeof request; page: P4ChangePage } | null>(null);
  const [busy, setBusy] = useState<typeof request | null>(null);
  const current = useRef<{ request: typeof request; signal: AbortSignal; paging: boolean } | null>(null);
  const page = result?.request === request ? result.page : null;

  useLayoutEffect(() => {
    if (!request.scope || !request.query) return;
    const controller = new AbortController();
    const { signal } = controller;
    current.current = { request, signal, paging: false };
    const timer = window.setTimeout(async () => {
      setBusy(request);
      try {
        const first = await request.searchSubmitted(request.query, null, 40, 500, signal);
        if (!signal.aborted && first) setResult({ request, page: mergeChangePage([], first, null) });
      } finally {
        if (!signal.aborted) setBusy(null);
      }
    }, 250);
    return () => {
      current.current = null;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [request]);

  async function loadMore() {
    const owner = current.current;
    if (!page?.hasMore || owner?.request !== request || owner.paging || busy === request) return;
    owner.paging = true;
    setBusy(request);
    try {
      let merged = page;
      for (let round = 0; round < 6 && merged.hasMore && merged.scannedThrough != null; round++) {
        const before = merged.scannedThrough;
        const next = await searchSubmitted(query, before, 40, 400, owner.signal);
        if (owner.signal.aborted) return;
        if (!next) break;
        merged = mergeChangePage(merged.changes, next, before);
        if (merged.changes.length > page.changes.length) break;
      }
      setResult({ request, page: merged });
    } finally {
      if (!owner.signal.aborted) {
        owner.paging = false;
        setBusy(null);
      }
    }
  }

  return { page, searching: busy === request, loadMore };
}
