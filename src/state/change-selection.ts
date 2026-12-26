import type { FileStatus, WorkspaceSnapshot } from "@/types/git";
import type { ChangeSelection } from "./session";

type FilesByPath = Record<"staged" | "unstaged", ReadonlyMap<string, FileStatus>>;

export type ReviewedFile = { unstaged: FileStatus; staged: FileStatus | null };

/** Both discard and stash can change the index as well as the working tree. */
export function reviewFiles(paths: string[], byPath: FilesByPath) {
  if (!paths.length) return null;
  const files: ReviewedFile[] = [];
  for (const path of paths) {
    const unstaged = byPath.unstaged.get(path);
    if (!unstaged) return null;
    files.push({ unstaged, staged: byPath.staged.get(path) ?? null });
  }
  return files;
}

function sameStatus(file: FileStatus | null, current?: FileStatus) {
  return file ? current?.kind === file.kind && current.oldPath === file.oldPath : !current;
}

export function filesStillMatch(files: ReviewedFile[], byPath: FilesByPath) {
  return files.every(({ unstaged, staged }) =>
    sameStatus(unstaged, byPath.unstaged.get(unstaged.path)) && sameStatus(staged, byPath.staged.get(unstaged.path)));
}

/** Keep a selected file only in a scope that still exists after a mutation. */
export function reconcileChangeSelection(selection: ChangeSelection | null, status: WorkspaceSnapshot["status"]): ChangeSelection | null {
  if (!selection) return null;
  const same = selection.staged ? status.staged : status.unstaged;
  if (same.some((file) => file.path === selection.path)) return selection;
  const other = selection.staged ? status.unstaged : status.staged;
  return other.some((file) => file.path === selection.path) ? { ...selection, staged: !selection.staged } : null;
}

/** A rename moves two index entries. A copy leaves the source untouched. */
export function stagingPaths(paths: string[], files: ReadonlyMap<string, FileStatus>) {
  const targets = new Set(paths);
  for (const path of paths) {
    const file = files.get(path);
    if (file?.kind === "renamed" && file.oldPath) targets.add(file.oldPath);
  }
  return [...targets];
}
