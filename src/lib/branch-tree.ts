import type { BranchInfo } from "@/types/git";

export type BranchTreeNode = {
  id: string;
  label: string;
  branch?: BranchInfo;
  tag?: string;
  children: BranchTreeNode[];
};

/** Keep hidden selections, preferring the first visible match for ambiguous short names. */
export function indexBranchTree(nodes: BranchTreeNode[], expanded: ReadonlySet<string>, forceOpen: boolean) {
  const visibleNames: string[] = [];
  const byName = new Map<string, BranchInfo>();
  const visible = new Set<string>();
  function visit(items: BranchTreeNode[], shown: boolean) {
    for (const node of items) {
      if (node.branch) {
        const { name } = node.branch;
        if (!byName.has(name) || (shown && !visible.has(name))) byName.set(name, node.branch);
        if (shown) {
          visible.add(name);
          visibleNames.push(name);
        }
      }
      if (node.children.length) {
        visit(node.children, shown && (forceOpen || !!node.branch || !!node.tag || expanded.has(node.id)));
      }
    }
  }
  visit(nodes, true);
  return { visibleNames, byName };
}

export function markTagNodes(nodes: BranchTreeNode[]): BranchTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    tag: node.branch?.name,
    branch: undefined,
    children: markTagNodes(node.children),
  }));
}

export function buildBranchTree(
  branches: BranchInfo[],
  segmentsOf: (branch: BranchInfo) => string[],
  prefix: string,
): BranchTreeNode[] {
  const root: Folder = { folders: new Map(), branches: [] };
  for (const branch of branches) {
    const segments = segmentsOf(branch).filter(Boolean);
    if (segments.length === 0) continue;
    insertFolder(root, segments, branch);
  }
  return folderToNodes(root, prefix);
}

type Folder = {
  folders: Map<string, Folder>;
  branches: BranchInfo[];
};

function insertFolder(node: Folder, segments: string[], branch: BranchInfo) {
  if (segments.length === 1) {
    node.branches.push(branch);
    return;
  }
  const [head, ...rest] = segments;
  let child = node.folders.get(head);
  if (!child) {
    child = { folders: new Map(), branches: [] };
    node.folders.set(head, child);
  }
  insertFolder(child, rest, branch);
}

function folderToNodes(folder: Folder, prefix: string): BranchTreeNode[] {
  const nodes: BranchTreeNode[] = [];
  const folderNames = [...folder.folders.keys()].sort((left, right) => left.localeCompare(right));
  for (const name of folderNames) {
    const id = `${prefix}/${name}`;
    nodes.push({
      id,
      label: name,
      children: folderToNodes(folder.folders.get(name)!, id),
    });
  }
  const leaves = [...folder.branches].sort((left, right) => left.name.localeCompare(right.name));
  for (const branch of leaves) {
    const label = branch.name.split("/").pop() ?? branch.name;
    nodes.push({
      id: `${prefix}:${branch.name}`,
      label,
      branch,
      children: [],
    });
  }
  return nodes;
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

export function remoteFolderName(id: string) {
  if (!id.startsWith("remote:") || id.includes("/")) return null;
  return id.slice("remote:".length);
}
