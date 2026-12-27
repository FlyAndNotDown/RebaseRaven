import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, gitApi } from "@/lib/git";
import type { FileSearch } from "@/types/git";

type Index = Awaited<ReturnType<typeof gitApi.openFileSearch>>;
type View = { key: string; revision: number; error?: string; result?: FileSearch; next?: () => void };

export function useGitFileSearch(repoPath: string, query: string) {
  const term = query.trim();
  const active = Boolean(term && repoPath);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<View | null>(null);
  const index = useRef<Promise<Index> | null>(null);
  const generation = useRef(0);
  const key = JSON.stringify([repoPath, term]);
  const retained = useRef<{ key: string; result: FileSearch } | null>(null);
  // Only revalidation of the same query may retain hits during the debounce.
  if (view && view.key !== key) setView(null);
  const invalidate = useCallback(() => {
    if (active) setRevision(value => value + 1);
  }, [active, setRevision]);

  useEffect(() => {
    if (!active) return;
    window.addEventListener("focus", invalidate);
    return () => {
      window.removeEventListener("focus", invalidate);
      const old = index.current;
      index.current = null;
      void old?.then(handle => handle.close()).catch(() => {});
    };
  }, [repoPath, active, revision, invalidate]);

  useEffect(() => {
    if (retained.current?.key !== key) retained.current = null;
    if (!active) return;
    let live = true;
    let busy = false;
    const token = ++generation.current;
    let result = retained.current?.result;
    let restart = Boolean(result);
    let refreshOnly = result?.truncated ?? false;
    async function next() {
      if (!live || busy) return;
      busy = true;
      setView(previous => previous?.key === key ? { ...previous, error: undefined, next: undefined } : previous);
      const resource = index.current ??= gitApi.openFileSearch(repoPath);
      let handle: Index | undefined;
      try {
        handle = await resource;
        if (!live) return;
        const resume = restart && result
          ? { count: result.hits.length, cursor: result.cursor, refreshOnly } : undefined;
        const page = await handle.page(term, token, resume);
        if (!live) return;
        if (result && (!restart || page.resumed)) {
          if (page.hits.length || result.truncated !== page.truncated) {
            result = { ...page, hits: result.hits.concat(page.hits) };
          }
        } else {
          result = page;
        }
        retained.current = { key, result };
        restart = false;
        refreshOnly = false;
        setView({ key, revision, result, next: result.truncated ? next : undefined });
      } catch (error) {
        // A failed open cannot be reused. A superseded page, however, can
        // fail because the next query is already reading the same handle.
        if (index.current === resource && (live || !handle)) {
          index.current = null;
          void handle?.close().catch(() => {});
        }
        if (!live) return;
        const message = errorMessage(error);
        restart = true;
        setView({ key, revision, error: message, result, next });
      } finally { busy = false; }
    }
    const timer = window.setTimeout(next, 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, repoPath, term, key, revision]);
  const current = active && view?.key === key ? view : null;
  const ready = current?.revision === revision ? current : null;
  return { active, searching: active && !current?.result && !ready?.error, error: ready?.error, result: current?.result, next: ready?.next, invalidate };
}
