import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { createLatestRequest } from "@/lib/async-scope";
import { errorMessage, gitApi } from "@/lib/git";
import type { RepoInfo, StatusSnapshot, WorkspaceSnapshot } from "@/types/git";

type Entry = { path: string };

// Keep the index proportional to the configured submodules, even in a large
// working directory. Staging a gitlink can change its recorded commit.
function moduleEdits(items: Entry[], status?: StatusSnapshot) {
  const paths = new Set<string>();
  const changes: string[] = [];
  if (status) {
    const watched = new Set(items.map(item => item.path)).add(".gitmodules");
    for (const files of [status.staged, status.unstaged]) {
      for (const file of files) {
        const renamedFrom = file.kind === "renamed" ? file.oldPath : null;
        const source = renamedFrom && watched.has(renamedFrom);
        const destination = watched.has(file.path);
        if (!source && !destination) continue;
        if (source) paths.add(renamedFrom);
        if (destination) paths.add(file.path);
        changes.push(file.path, renamedFrom ?? "", file.kind);
      }
      changes.push("");
    }
  }
  return { paths, key: changes.join("\0") };
}

function useStructureList<T extends Entry>(
  repo: RepoInfo | undefined,
  list: (path: string) => Promise<T[]>,
  status?: StatusSnapshot,
) {
  const [request] = useState(createLatestRequest);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    repo: RepoInfo; attempt: number; key: string; items: T[]; error: string | null;
  } | null>(null);
  const current = result?.repo.path === repo?.path ? result : null;
  const edits = useMemo(() => moduleEdits(current?.items ?? [], status), [current?.items, status]);
  const inspect = useEffectEvent(() => {
    if (!repo?.path) return;
    // Discovering a dirty module in a response is not a new edit. Compare the
    // returned paths with the status captured when this request began.
    if (current?.repo === repo && current.attempt === attempt && current.key === edits.key) return;
    return request.run(
      () => list(repo.path),
      items => setResult({ repo, attempt, key: moduleEdits(items, status).key, items, error: null }),
      error => setResult({ repo, attempt, key: edits.key, items: current?.items ?? [], error: errorMessage(error) }),
    );
  });
  useEffect(() => inspect(), [repo, attempt, edits.key]);
  const reload = useCallback(() => setAttempt(value => value + 1), []);
  return {
    ready: current !== null,
    items: current?.items ?? [],
    error: current?.error,
    changedPaths: edits.paths,
    reload,
  };
}

export function useRepoStructure(snapshot: WorkspaceSnapshot | null | undefined) {
  const modules = useStructureList(snapshot?.repo, gitApi.listSubmodules, snapshot?.status);
  const trees = useStructureList(snapshot?.repo, gitApi.listWorktrees);
  return { modules, trees, ready: modules.ready && trees.ready };
}
