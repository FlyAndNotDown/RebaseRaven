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

type BranchMatch = { branch: BranchInfo; name: string; remoteRank: number; rank: number };

function compareMatches(left: BranchMatch, right: BranchMatch) {
  return left.remoteRank - right.remoteRank || left.rank - right.rank || left.name.localeCompare(right.name);
}

/** Git can load remote names containing slashes. Match the longest configured
 * prefix, just like checkout, and retain stale refs of unconfigured remotes. */
export function indexRemoteBranches(branches: BranchInfo[], names: string[]) {
  const nested = new Set(names.filter(name => name.includes("/")));
  const aliases = new Set([...nested].map(name => name.toLowerCase()));
  const items = branches.filter(branch => {
    const name = branch.name.trim();
    return name.includes("/") && !/\/HEAD$/i.test(name) &&
      (!aliases.size || !aliases.has(name.toLowerCase()));
  });

  function remoteFor(name: string) {
    const first = name.indexOf("/");
    if (first < 0) return name;
    if (nested.size) {
      for (let end = name.lastIndexOf("/"); end > first; end = name.lastIndexOf("/", end - 1)) {
        const prefix = name.slice(0, end);
        if (nested.has(prefix)) return prefix;
      }
    }
    return name.slice(0, first);
  }

  function groups({ query = "", includeEmpty = false } = {}) {
    const filtered = query ? items.filter(branch => branch.name.toLowerCase().includes(query)) : items;
    return groupRemoteBranches(filtered, remoteFor, includeEmpty && !query ? names : []);
  }

  /** The menu only displays a small prefix. Insert after ties to preserve the
   * order of a stable full sort even when names compare identically. */
  function search(query: string, limit: number): BranchInfo[] {
    if (!query || limit <= 0) return [];
    const matches: BranchMatch[] = [];
    for (const branch of items) {
      const name = branch.name;
      if (!name.toLowerCase().includes(query)) continue;
      const match = { branch, name, remoteRank: remoteGroupRank(remoteFor(name)), rank: defaultBranchRank(name) };
      if (matches.length === limit && compareMatches(match, matches[limit - 1]) >= 0) continue;
      let low = 0;
      let high = matches.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (compareMatches(matches[mid], match) <= 0) low = mid + 1;
        else high = mid;
      }
      matches.splice(low, 0, match);
      if (matches.length > limit) matches.pop();
    }
    return matches.map(match => match.branch);
  }

  return { items, remoteFor, groups, search };
}

/**
 * Remote branches grouped by remote: origin first, then by name. Within a
 * remote, main, master, and develop come first. `extraNames` adds remotes that
 * have no branches yet so they still get a group.
 */
function groupRemoteBranches(
  branches: BranchInfo[],
  remoteFor: (name: string) => string,
  extraNames: string[],
): [string, BranchInfo[]][] {
  const groups = new Map<string, { branch: BranchInfo; name: string; rank: number }[]>();
  for (const name of extraNames) groups.set(name, []);
  for (const branch of branches) {
    const remote = remoteFor(branch.name);
    const name = branch.name.slice(remote.length + 1);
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
