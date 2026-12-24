import type { BranchList } from "@/types/git";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, expandHistoryRevs, gitApi } from "@/lib/git";
import { COMMIT_PAGE } from "@/state/git-context";
import type { CommitSummary } from "@/types/git";
import { toast } from "sonner";

export function useHistorySearch(repoPath: string | undefined, historyRevs: string[], branches?: BranchList) {
  const [applied, setApplied] = useState("");
  // A result records which query it answers, so a new query shows as searching
  // without resetting state first.
  const [search, setSearch] = useState<{ key: string; items: CommitSummary[]; hasMore: boolean } | null>(
    null,
  );
  const [loadingPageFor, setLoadingPageFor] = useState<string | null>(null);
  const pendingPage = useRef<number | null>(null);
  // Snapshot refreshes replace the branch array even when nothing changed, so
  // key the revs by content to keep the search from re-running.
  const searchRevsKey = useMemo(
    () => expandHistoryRevs(historyRevs, branches).join("\0"),
    [historyRevs, branches],
  );
  const searchRevs = useMemo(() => (searchRevsKey ? searchRevsKey.split("\0") : []), [searchRevsKey]);
  const searchGeneration = useRef(0);
  const searchReader = useRef<ReturnType<typeof gitApi.openHistorySearch> | null>(null);
  const searchKey = `${repoPath ?? ""}\0${applied}\0${searchRevsKey}`;
  const answered = applied && search?.key === searchKey ? search : null;
  const results = answered?.items ?? null;
  const searchHasMore = answered?.hasMore ?? false;
  const searching = Boolean(applied) && (!answered || loadingPageFor === searchKey);
  const searchingMode = Boolean(applied);

  useEffect(() => {
    if (!applied || !repoPath) return;
    const key = searchKey;
    const generation = ++searchGeneration.current;
    const reader = gitApi.openHistorySearch();
    searchReader.current = reader;
    void reader.then(handle => {
      if (searchGeneration.current !== generation) return [];
      return gitApi.getCommits(repoPath, COMMIT_PAGE, 0, { query: applied, rid: handle.rid }, searchRevs, (items) => {
        if (searchGeneration.current === generation) setSearch({ key, items, hasMore: false });
      });
    })
      .then((items) => {
        if (searchGeneration.current !== generation) return;
        setSearch({ key, items, hasMore: items.length === COMMIT_PAGE });
      })
      .catch((error) => {
        if (searchGeneration.current !== generation) return;
        toast.error(errorMessage(error));
        setSearch({ key, items: [], hasMore: false });
      });
    return () => {
      searchGeneration.current += 1;
      searchReader.current = null;
      void reader.then(handle => handle.close()).catch(() => {});
    };
  }, [applied, repoPath, searchKey, searchRevs]);

  async function loadMoreSearch() {
    if (!repoPath || !applied || searching || !searchHasMore || !results) return;
    const key = searchKey;
    const generation = searchGeneration.current;
    if (pendingPage.current === generation) return;
    pendingPage.current = generation;
    setLoadingPageFor(key);
    try {
      const handle = await searchReader.current;
      if (!handle || generation !== searchGeneration.current) return;
      const more = await gitApi.getCommits(
        repoPath,
        COMMIT_PAGE,
        results.length,
        { query: applied, rid: handle.rid },
        searchRevs,
      );
      if (searchGeneration.current !== generation) return;
      setSearch((current) =>
        current?.key === key && current.items.length === results.length
          ? { key, items: [...current.items, ...more], hasMore: more.length === COMMIT_PAGE }
          : current,
      );
    } catch (error) {
      if (searchGeneration.current === generation) toast.error(errorMessage(error));
    } finally {
      if (pendingPage.current === generation) {
        pendingPage.current = null;
        setLoadingPageFor(null);
      }
    }
  }

  return { setApplied, searchingMode, searching, results, searchHasMore, loadMoreSearch };
}
