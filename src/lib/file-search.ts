import type { GitFileKind } from "@/types/git";
import { parentPath } from "@/lib/format";

export interface SearchNode {
  kind?: GitFileKind;
  relative: string;
  dir: boolean;
  ignored?: boolean;
  status?: string;
  detail?: string;
}

const byName = new Intl.Collator(undefined, { sensitivity: "base" }).compare;

/** Builds the ancestor folders for a filtered file list and expands those folders. */
export function nestSearchNodes(nodes: SearchNode[]): {
  entries: Record<string, SearchNode[]>;
  open: string[];
} {
  const buckets = new Map<string, Map<string, SearchNode>>();
  const open = new Set<string>();

  function bucket(parent: string) {
    let map = buckets.get(parent);
    if (!map) {
      map = new Map();
      buckets.set(parent, map);
    }
    return map;
  }

  function directory(parent: string, relative: string) {
    const children = bucket(parent);
    let entry = children.get(relative);
    if (!entry) {
      entry = { relative, dir: true };
      children.set(relative, entry);
    }
    return entry;
  }

  function expandParents(parent: string) {
    if (!parent || open.has(parent)) return;
    // Sibling hits share the whole chain above their first open ancestor.
    const missing = [];
    while (parent && !open.has(parent)) {
      missing.push(parent);
      parent = parentPath(parent);
    }
    for (let index = missing.length - 1; index >= 0; index -= 1) {
      const relative = missing[index];
      directory(parent, relative);
      open.add(relative);
      parent = relative;
    }
  }

  for (const node of nodes) {
    let relative = node.relative;
    if (relative.includes("//")) relative = relative.replace(/\/{2,}/g, "/");
    if (relative.startsWith("/")) relative = relative.slice(1);
    if (relative.endsWith("/")) relative = relative.slice(0, -1);
    if (!relative || /(^|\/)\.\.(\/|$)/.test(relative)) continue;
    const parent = parentPath(relative);
    expandParents(parent);
    if (node.dir) {
      const entry = directory(parent, relative);
      if (node.kind) entry.kind = node.kind;
      if (node.ignored !== undefined) entry.ignored = node.ignored;
      continue;
    }
    bucket(parent).set(relative, {
      relative,
      kind: node.kind,
      dir: false,
      ignored: node.ignored,
      status: node.status ?? "",
      detail: node.detail ?? "",
    });
  }

  const entries: Record<string, SearchNode[]> = Object.create(null);
  for (const [parent, map] of buckets) {
    const prefixLength = parent ? parent.length + 1 : 0;
    entries[parent] = [...map.values()].sort((left, right) => {
      if (left.dir !== right.dir) return left.dir ? -1 : 1;
      return byName(left.relative.slice(prefixLength), right.relative.slice(prefixLength));
    });
  }
  return { entries, open: [...open] };
}

// A POSIX absolute root may contain backslashes, even as its final character.
export function trimRootSeparators(root: string) {
  return root.replace(root.startsWith("/") ? /\/+$/ : /[/\\]+$/, "");
}

export function rootFolderName(root: string) {
  const path = trimRootSeparators(root);
  const separator = path.startsWith("/") ? path.lastIndexOf("/") : Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(separator + 1);
}

export function joinRoot(root: string, relative: string) {
  if (!relative) return root;
  const base = trimRootSeparators(root);
  if (!root.startsWith("/") && root.includes("\\")) return `${base}\\${relative.replace(/\//g, "\\")}`;
  return `${base}/${relative}`;
}
