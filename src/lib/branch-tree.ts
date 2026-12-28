import type { BranchInfo, TagInfo } from "@/types/git";
import { branchBaseName } from "./branches";

export type BranchTreeNode = {
  id: string;
  label: string;
  branch?: BranchInfo;
  tag?: string;
  remote?: string;
  children: BranchTreeNode[];
};

export type BranchTreeRow = { node: BranchTreeNode; depth: number };

/** Multi-selection includes branches inside collapsed folders, but excludes filtered refs. */
export function indexBranches(nodes: BranchTreeNode[]) {
  const byRef = new Map<string, BranchInfo>();
  function visit(items: BranchTreeNode[]) {
    for (const node of items) {
      if (node.branch) byRef.set(node.branch.fullRef, node.branch);
      if (node.children.length) visit(node.children);
    }
  }
  visit(nodes);
  return byRef;
}

/** Only visible branches participate in Shift selection. */
export function visibleBranchRows(nodes: BranchTreeNode[], expanded: ReadonlySet<string>, forceOpen: boolean) {
  const rows: BranchTreeRow[] = [];
  const visibleRefs: string[] = [];
  function visit(items: BranchTreeNode[], depth: number) {
    for (const node of items) {
      rows.push({ node, depth });
      if (node.branch) visibleRefs.push(node.branch.fullRef);
      if (node.children.length && (forceOpen || expanded.has(node.id))) visit(node.children, depth + 1);
    }
  }
  visit(nodes, 0);
  return { rows, visibleRefs };
}

export function buildTagTree(tags: TagInfo[]) {
  return buildTree(tags, tag => tag.name.split("/"), "tag", (tag, id, label) => ({
    id, label, tag: tag.name, children: [],
  }));
}

export function buildBranchTree(
  branches: BranchInfo[],
  segmentsOf: (branch: BranchInfo) => string[],
  prefix: string,
) {
  return buildTree(branches, segmentsOf, prefix, (branch, id, label) => ({
    id, label, branch, children: [],
  }));
}

type Folder<T> = {
  folders: Map<string, Folder<T>>;
  items: T[];
};

function buildTree<T extends { name: string }>(
  items: T[],
  segmentsOf: (item: T) => string[],
  prefix: string,
  leaf: (item: T, id: string, label: string) => BranchTreeNode,
) {
  const root: Folder<T> = { folders: new Map(), items: [] };
  for (const item of items) {
    const segments = segmentsOf(item).filter(Boolean);
    if (segments.length === 0) continue;
    let folder = root;
    for (let index = 0; index < segments.length - 1; index++) {
      const name = segments[index];
      let child = folder.folders.get(name);
      if (!child) {
        child = { folders: new Map(), items: [] };
        folder.folders.set(name, child);
      }
      folder = child;
    }
    folder.items.push(item);
  }

  function toNodes(folder: Folder<T>, path: string): BranchTreeNode[] {
    const nodes: BranchTreeNode[] = [];
    const folders = [...folder.folders].sort(([left], [right]) => left.localeCompare(right));
    for (const [name, child] of folders) {
      const id = `${path}/${name}`;
      nodes.push({ id, label: name, children: toNodes(child, id) });
    }
    folder.items.sort((left, right) => left.name.localeCompare(right.name));
    for (const item of folder.items) {
      nodes.push(leaf(item, `${path}:${item.name}`, branchBaseName(item.name)));
    }
    return nodes;
  }
  return toNodes(root, prefix);
}

export function folderIdsForPath(prefix: string, segments: string[]) {
  const ids: string[] = [];
  let current = prefix;
  for (const segment of segments.slice(0, -1)) {
    current = `${current}/${segment}`;
    ids.push(current);
  }
  return ids;
}
