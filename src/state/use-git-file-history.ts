import { useEffect, useState } from "react";
import { t } from "@/i18n";
import { errorMessage, gitApi } from "@/lib/git";
import type { BlameHunk, CommitSummary } from "@/types/git";
import { useActivityActions } from "./activity-context";

const PAGE = 80;
type History = {
  commits: CommitSummary[];
  loading: boolean;
  error?: string;
  next?: () => void;
};

/** The pane remounts on a new file or blame pin. The cursor counts only log rows. */
export function useGitFileHistory(repoPath: string, path: string, blame: Pick<BlameHunk, "commitId" | "path"> | null) {
  const pin = blame?.commitId ?? null;
  const { beginActivity, endActivity } = useActivityActions();
  const [history, setHistory] = useState<History>({ commits: [], loading: true });
  const [selectedId, setSelectedId] = useState(pin);

  useEffect(() => {
    let live = true;
    let activity: string | null = null;
    let reader: Awaited<ReturnType<typeof gitApi.openFileHistory>> | undefined;
    let fetched = 0;
    const commits = new Map<string, CommitSummary>();

    function finish() {
      if (activity !== null) endActivity(activity);
      activity = null;
    }

    async function next() {
      if (!live || activity !== null) return;
      activity = beginActivity(t("git-files.loadingFileHistory"), path);
      setHistory(current => ({ commits: current.commits, loading: true }));
      try {
        reader ??= await gitApi.openFileHistory(repoPath, path);
        if (!live) {
          void reader.close().catch(() => {});
          return;
        }
        const page = await reader.page(PAGE, fetched);
        if (!live) return;
        if (!fetched && pin && !page.some(commit => commit.id === pin)) {
          const details = await gitApi.getCommitDetails(repoPath, pin);
          if (!live) return;
          commits.set(pin, details.commit);
        }
        // A later page may supply the historical path of the pinned commit.
        for (const commit of page) commits.set(commit.id, commit);
        fetched += page.length;
        setHistory({ commits: [...commits.values()], loading: false, next: page.length === PAGE ? next : undefined });
        setSelectedId(current => current ?? page[0]?.id ?? null);
      } catch (error) {
        if (live) setHistory({ commits: [...commits.values()], loading: false, error: errorMessage(error), next });
      } finally {
        finish();
      }
    }

    queueMicrotask(() => void next());
    return () => {
      live = false;
      finish();
      void reader?.close().catch(() => {});
    };
  }, [beginActivity, endActivity, repoPath, path, pin]);

  // Blame knows the old name even before the pinned row arrives in the log.
  const pinnedPath = selectedId === pin ? blame?.path : undefined;
  const diffPath = history.commits.find(commit => commit.id === selectedId)?.path ?? pinnedPath ?? path;
  return { ...history, selectedId, setSelectedId, diffPath };
}
