import { foldRepoPath, pathsIgnoreCase } from "@/lib/format";

/** Normalize the root once for a batch of absolute watcher paths. */
export function relativeToRepo(repoPath: string, ignoreCase = pathsIgnoreCase()) {
  if (!repoPath || (repoPath.includes("..") && repoPath.split(ignoreCase ? /[\\/]/ : "/").includes(".."))) {
    return () => null;
  }
  const root = foldRepoPath(repoPath, ignoreCase);
  const separator = ignoreCase ? "\\" : "/";
  const prefix = root.endsWith(separator) ? root : `${root}${separator}`;
  return (changed: string): string | null => {
    const norm = foldRepoPath(changed, ignoreCase);
    if (norm === root) return "";
    if (!norm.startsWith(prefix)) return null;
    const suffix = norm.slice(prefix.length);
    const relative = ignoreCase ? suffix.replace(/\\/g, "/") : suffix;
    return relative.includes("..") && /(?:^|\/)\.\.(?:\/|$)/.test(relative) ? null : relative;
  };
}

function parentDir(rel: string) {
  const slash = rel.lastIndexOf("/");
  return slash < 0 ? "" : rel.slice(0, slash);
}

function insideGitDir(rel: string) {
  return rel === ".git" || rel.startsWith(".git/");
}

/**
 * Expanded folders whose listing may have changed. `changed` is null when the
 * watcher overflowed and could not say which paths moved.
 */
export function dirsToReload(repoPath: string, changed: string[] | null, loaded: string[]): string[] {
  if (changed === null || changed.length === 0) return loaded;
  const ignoreCase = pathsIgnoreCase();
  const relative = relativeToRepo(repoPath, ignoreCase);
  const changes = new Set<string>();
  const parents = new Set<string>();
  let shortestChange = Infinity;
  for (const path of changed) {
    const rel = relative(path);
    if (rel === "") return loaded;
    if (rel === null || insideGitDir(rel)) continue;
    changes.add(rel);
    parents.add(parentDir(rel));
    shortestChange = Math.min(shortestChange, rel.length);
  }
  if (!changes.size) return [];
  // A single event can replace a whole subtree. Search can open a nested
  // listing without loading its parents, so check even unlisted ancestors.
  return loaded.filter(dir => {
    const key = ignoreCase ? dir.toLowerCase() : dir;
    if (parents.has(key)) return true;
    for (let current = key; current.length >= shortestChange; current = parentDir(current)) {
      if (changes.has(current)) return true;
    }
    return false;
  });
}

/** A file, its containing directory, or the repository's Git metadata changed. */
export function touchesFile(repoPath: string, changed: string[] | null, file: string): boolean {
  if (changed === null || changed.length === 0) return true;
  const ignoreCase = pathsIgnoreCase();
  const relative = relativeToRepo(repoPath, ignoreCase);
  const target = ignoreCase ? file.replace(/\\/g, "/").toLowerCase() : file;
  return changed.some((path) => {
    const rel = relative(path);
    return rel !== null && (rel === "" || rel === target || target.startsWith(`${rel}/`) || insideGitDir(rel));
  });
}
