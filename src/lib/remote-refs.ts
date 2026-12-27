import type { BranchList, CompareRevision, WorkspaceSnapshot } from "@/types/git";
import { folderIdsForPath } from "./branch-tree";

export const DEFAULT_HISTORY_EXPANDED = ["section:local", "section:remotes", "remote:origin", "section:tags"];

/** Fetch refspecs can overlap or map to a different namespace. Use Git's
 * result to distinguish removed tracking refs from ones it kept. */
export function removedRemoteViews(
  name: string,
  revs: string[],
  expanded: string[] | null,
  previous: BranchList | undefined,
  snapshot: WorkspaceSnapshot,
) {
  const prefix = name + "/";
  const folder = "remote:" + name;
  const nested = snapshot.remotes.filter(remote => remote.name.startsWith(prefix));
  const folders = expanded?.filter(id => {
    if (id === folder) return false;
    if (!id.startsWith(folder + "/")) return true;
    return nested.some(remote => id === "remote:" + remote.name || id.startsWith(`remote:${remote.name}/`));
  }) ?? null;
  if (!revs.length) return { revs, expanded: folders };

  const tracked = new Set(previous?.remote.map(branch => branch.fullRef));
  const remaining = new Set(snapshot.branches.remote.map(branch => branch.fullRef));
  const kept = revs.filter(rev => {
    if (rev.startsWith("refs/")) {
      return remaining.has(rev) || (!tracked.has(rev) && !rev.startsWith("refs/remotes/" + prefix));
    }
    if (rev === name) return false;
    if (!rev.startsWith(prefix)) return true;
    return remaining.has("refs/remotes/" + rev) || nested.some(remote => remote.name === rev);
  });
  return { revs: kept, expanded: folders };
}

/** Retain history filters and expanded folders after Git renames tracking refs.
 * Unqualified names that also identify a local branch keep their local meaning.
 */
export function renamedRemoteViews(
  oldName: string,
  newName: string,
  revs: readonly string[],
  expanded: readonly string[],
  previous: BranchList | undefined,
  snapshot: WorkspaceSnapshot,
) {
  const prefix = oldName + "/";
  const fullPrefix = "refs/remotes/" + prefix;
  const folder = "remote:" + oldName;
  const kept = new Set<string>();
  const keptFolders = new Set<string>();
  for (const branch of snapshot.branches.remote) {
    if (!branch.name.startsWith(prefix)) continue;
    kept.add(branch.name);
    keptFolders.add(folder);
    const path = branch.name.slice(prefix.length).split("/");
    for (const id of folderIdsForPath(folder, path)) keptFolders.add(id);
  }

  const knownRemote = new Set(previous?.remote.map(branch => branch.name));
  const knownLocal = new Set(previous?.local.map(branch => branch.name));
  function renameRef(rev: string) {
    if (rev.startsWith(fullPrefix)) {
      if (kept.has(rev.slice("refs/remotes/".length))) return rev;
      return `refs/remotes/${newName}/${rev.slice(fullPrefix.length)}`;
    }
    if (knownLocal.has(rev) || kept.has(rev)) return rev;
    if (rev === oldName) return newName;
    return rev.startsWith(prefix) && knownRemote.has(rev) ? `${newName}/${rev.slice(prefix.length)}` : rev;
  }

  function renameRevision(side: CompareRevision) {
    const rev = renameRef(side.rev);
    if (rev === side.rev) return side;
    const label = side.rev === "refs/remotes/" + side.label ? rev.slice("refs/remotes/".length) : renameRef(side.label);
    return { rev, label };
  }

  const folders = new Set<string>();
  for (const id of expanded) {
    if (id !== folder && !id.startsWith(folder + "/")) {
      folders.add(id);
      continue;
    }
    if (keptFolders.has(id)) folders.add(id);
    folders.add("remote:" + newName + id.slice(folder.length));
  }
  return { renameRevision, revs: [...new Set(revs.map(renameRef))], expanded: [...folders] };
}
