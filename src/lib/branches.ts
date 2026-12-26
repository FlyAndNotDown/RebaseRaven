import type { BranchInfo } from "@/types/git";

export function shortRemoteName(fullName: string, remoteName: string) {
  const prefix = `${remoteName}/`;
  return fullName.startsWith(prefix) ? fullName.slice(prefix.length) : fullName;
}

export function remoteGroupRank(name: string) {
  return name === "origin" ? 0 : 1;
}

export function branchBaseName(name: string) {
  return name.slice(name.lastIndexOf("/") + 1);
}

export function defaultBranchRank(shortName: string) {
  const base = branchBaseName(shortName);
  if (base === "main") return 0;
  if (base === "master") return 1;
  if (base === "develop") return 2;
  return 3;
}

/**
 * Remote branches grouped by remote: origin first, then by name. Within a
 * remote, main, master, and develop come first. `extraNames` adds remotes that
 * have no branches yet so they still get a group.
 */
export function groupRemoteBranches(
  branches: BranchInfo[],
  extraNames: string[] = [],
): [string, BranchInfo[]][] {
  const groups = new Map<string, { branch: BranchInfo; name: string; rank: number }[]>();
  for (const name of extraNames) groups.set(name, []);
  for (const branch of branches) {
    const slash = branch.name.indexOf("/");
    const remote = slash === -1 ? branch.name : branch.name.slice(0, slash);
    const name = branch.name.slice(slash + 1);
    const list = groups.get(remote) ?? [];
    list.push({ branch, name, rank: defaultBranchRank(name) });
    groups.set(remote, list);
  }
  return [...groups.entries()].sort(([left], [right]) => {
    const rank = remoteGroupRank(left) - remoteGroupRank(right);
    return rank !== 0 ? rank : left.localeCompare(right);
  }).map(([remote, list]) => {
    list.sort((left, right) => left.rank - right.rank || left.name.localeCompare(right.name));
    return [remote, list.map(item => item.branch)];
  });
}
