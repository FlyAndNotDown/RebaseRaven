import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, gitApi } from "@/lib/git";
import type { FileSearch } from "@/types/git";

type Index = Awaited<ReturnType<typeof gitApi.openFileSearch>>;
type View = { key: string; error?: string; result?: FileSearch; next?: () => void };

export function useGitFileSearch(repoPath: string, query: string) {
  const term = query.trim();
  const active = Boolean(term && repoPath);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<View | null>(null);
  const index = useRef<Promise<Index> | null>(null);
  const generation = useRef(0);
  const key = JSON.stringify([repoPath, term, revision]);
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
    if (!active) return;
    let live = true;
    let busy = false;
    const token = ++generation.current;
    let hits: FileSearch["hits"] = [];
    let restart = false;
    async function next() {
      if (!live || busy) return;
      busy = true;
      setView(previous => previous?.key === key ? { ...previous, error: undefined, next: undefined } : previous);
      const resource = index.current ??= gitApi.openFileSearch(repoPath);
      try {
        const handle = await resource;
        if (!live) return;
        // A failed reader has no reliable cursor. Rebuild the prefix on retry
        // and publish it atomically so previously loaded hits cannot duplicate.
        let page = await handle.page(term, token);
        if (!live) return;
        const updated = restart ? [...page.hits] : hits.concat(page.hits);
        while (restart && updated.length <= hits.length && page.truncated && page.hits.length) {
          page = await handle.page(term, token);
          if (!live) return;
          updated.push(...page.hits);
        }
        restart = false;
        hits = updated;
        setView({ key, result: { ...page, hits }, next: page.truncated ? next : undefined });
      } catch (error) {
        if (!live) return;
        if (index.current === resource) {
          index.current = null;
          void resource.then(handle => handle.close()).catch(() => {});
        }
        const message = errorMessage(error);
        restart = true;
        setView({ key, error: message, result: hits.length ? { hits, truncated: true } : undefined, next });
      } finally { busy = false; }
    }
    const timer = window.setTimeout(next, 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, repoPath, term, key]);
  const current = active && view?.key === key ? view : null;
  return { active, searching: active && !current?.result && !current?.error, error: current?.error, result: current?.result, next: current?.next, invalidate };
}
