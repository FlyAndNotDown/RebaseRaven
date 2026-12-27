import { pathsIgnoreCase } from "@/lib/format";
import { relativeToRepo, touchesFile } from "@/lib/repo-paths";
import type { FileDiff } from "@/types/diff";
import type { FileStatus, WorkspaceSnapshot } from "@/types/git";

export function keepRemoteBranches(
  previous: WorkspaceSnapshot | null | undefined,
  next: WorkspaceSnapshot,
): WorkspaceSnapshot {
  if (next.branches.remoteLoaded || next.branches.remote.length > 0 ||
      !(previous?.branches.remoteLoaded || previous?.branches.remote.length)) return next;
  return {
    ...next,
    branches: {
      ...next.branches,
      remote: previous.branches.remote,
      remoteLoaded: previous.branches.remoteLoaded,
    },
  };
}

function sameHead(left: WorkspaceSnapshot["headCommit"], right: WorkspaceSnapshot["headCommit"]) {
  if (left === right) return true;
  if (!left || !right) return false;
  // Replacement objects can change the visible message and ancestry without
  // changing the object ID reported by Git.
  return left.id === right.id && left.summary === right.summary && left.body === right.body &&
    left.authorName === right.authorName && left.authorEmail === right.authorEmail &&
    left.timestamp === right.timestamp && left.parents.length === right.parents.length &&
    left.parents.every((parent, index) => parent === right.parents[index]);
}

export function historyGraphChanged(
  previous: WorkspaceSnapshot | null | undefined,
  next: WorkspaceSnapshot,
) {
  const before = previous?.repo;
  const after = next.repo;
  if (!before) return true;
  return (
    before.headId !== after.headId ||
    before.currentBranch !== after.currentBranch ||
    before.isDetached !== after.isDetached ||
    before.ahead !== after.ahead ||
    before.behind !== after.behind ||
    before.upstream !== after.upstream ||
    !sameHead(previous.headCommit, next.headCommit) ||
    !sameRefs(previous.branches, next.branches)
  );
}

export type RefreshHint = { paths: string[]; overflow: boolean };

const MAX_CHANGED_PATHS = 48;

function unknownPaths(hint: RefreshHint) {
  return hint.overflow || hint.paths.length === 0;
}

export function mergeRefreshHint(into: RefreshHint, extra: RefreshHint) {
  if (!unknownPaths(into) && !unknownPaths(extra)) {
    for (const path of extra.paths) {
      if (!into.paths.includes(path)) into.paths.push(path);
      if (into.paths.length > MAX_CHANGED_PATHS) break;
    }
    if (into.paths.length <= MAX_CHANGED_PATHS) return;
  }
  into.overflow = true;
  into.paths = [];
}

export function isStatusRefresh(hint: RefreshHint, repoPath: string): boolean {
  if (unknownPaths(hint)) return false;
  const relative = relativeToRepo(repoPath);
  return hint.paths.every((path) => {
    const changed = relative(path);
    return !!changed && (changed === ".git/index" || !changed.split("/").includes(".git"));
  });
}

export function shouldReloadWorkdirDiff(hint: RefreshHint, repoPath: string, filePath: string) {
  if (shouldRefreshBinaryDiff(hint, repoPath, filePath)) return true;
  // Linked worktrees can also receive metadata events outside their own root.
  const metadata = pathsIgnoreCase() ? /[\\/]\.git(?:[\\/]|$)/i : /\/\.git(?:\/|$)/;
  return hint.paths.some((path) => metadata.test(path));
}

/** Binary diff metadata cannot reveal byte changes in a selected file or its index. */
export function shouldRefreshBinaryDiff(hint: RefreshHint, repoPath: string, filePath: string) {
  return hint.overflow || touchesFile(repoPath, hint.paths, filePath);
}

export function sameFiles(left: FileStatus[], right: FileStatus[]) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a.path !== b.path || a.oldPath !== b.oldPath || a.kind !== b.kind || a.staged !== b.staged) {
      return false;
    }
  }
  return true;
}

export function sameDiff(left: FileDiff | null, right: FileDiff | null) {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.fingerprint !== right.fingerprint ||
    left.path !== right.path ||
    left.oldPath !== right.oldPath ||
    left.binary !== right.binary ||
    left.truncated !== right.truncated ||
    left.lines.length !== right.lines.length
  ) {
    return false;
  }
  for (let index = 0; index < left.lines.length; index += 1) {
    const a = left.lines[index];
    const b = right.lines[index];
    if (a.kind !== b.kind || a.crlf !== b.crlf || a.content !== b.content || a.oldLineno !== b.oldLineno || a.newLineno !== b.newLineno) {
      return false;
    }
  }
  return true;
}

export function sameRefs(previous: WorkspaceSnapshot["branches"], next: WorkspaceSnapshot["branches"]) {
  if (previous === next) return true;
  if (previous.current !== next.current || previous.isDetached !== next.isDetached ||
      previous.remoteLoaded !== next.remoteLoaded) return false;
  for (const group of ["local", "remote"] as const) {
    const before = previous[group];
    const after = next[group];
    if (before === after) continue;
    if (before.length !== after.length || !before.every((ref, index) => {
      const other = after[index];
      return ref.name === other.name && ref.oid === other.oid && ref.fullRef === other.fullRef &&
        ref.isHead === other.isHead && ref.isRemote === other.isRemote &&
        ref.upstream === other.upstream && ref.upstreamRef === other.upstreamRef;
    })) return false;
  }
  if (previous.tags === next.tags) return true;
  return previous.tags.length === next.tags.length && previous.tags.every((tag, index) =>
    tag.name === next.tags[index].name && tag.oid === next.tags[index].oid,
  );
}

export function sameSnapshot(previous: WorkspaceSnapshot | null | undefined, next: WorkspaceSnapshot) {
  if (previous === next) return true;
  if (!previous || historyGraphChanged(previous, next)) return false;
  const before = previous.repo;
  const after = next.repo;
  if (
    before.path !== after.path ||
    before.name !== after.name ||
    before.rebase?.onto !== after.rebase?.onto ||
    before.rebase?.headName !== after.rebase?.headName ||
    before.rebase?.step !== after.rebase?.step ||
    before.rebase?.total !== after.rebase?.total ||
    before.operation?.kind !== after.operation?.kind ||
    before.operation?.headName !== after.operation?.headName ||
    before.operation?.onto !== after.operation?.onto ||
    before.operation?.step !== after.operation?.step ||
    before.operation?.total !== after.operation?.total ||
    before.operation?.message !== after.operation?.message
  ) {
    return false;
  }
  if (!sameFiles(previous.status.staged, next.status.staged) || !sameFiles(previous.status.unstaged, next.status.unstaged)) {
    return false;
  }
  if (previous.stashes.length !== next.stashes.length || previous.remotes.length !== next.remotes.length) return false;
  for (let index = 0; index < previous.stashes.length; index += 1) {
    const a = previous.stashes[index];
    const b = next.stashes[index];
    if (a.id !== b.id || a.entryId !== b.entryId || a.index !== b.index || a.message !== b.message) return false;
  }
  for (let index = 0; index < previous.remotes.length; index += 1) {
    const a = previous.remotes[index];
    const b = next.remotes[index];
    if (a.name !== b.name || a.url !== b.url || a.pushUrl !== b.pushUrl) return false;
  }
  return true;
}

export function sameRevs(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}
