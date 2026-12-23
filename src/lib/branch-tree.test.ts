import { expect, it } from "vitest";
import { buildBranchTree, indexBranchTree, markTagNodes } from "./branch-tree";

it("follows display order for ranges and keeps same-name branches independent across collapsed folders", () => {
  const local = { name: "origin/main", fullRef: "refs/heads/origin/main", isHead: false, isRemote: false, upstream: null };
  const remote = { ...local, fullRef: "refs/remotes/origin/main", isRemote: true };
  const tree = [
    ...buildBranchTree([local], item => item.name.split("/"), "local"),
    ...buildBranchTree([remote], () => ["main"], "remote:origin"),
    ...markTagNodes(buildBranchTree([local], () => ["tag"], "tag")),
  ];
  const collapsed = indexBranchTree(tree, new Set(), false);
  expect(collapsed.visibleRefs).toEqual([remote.fullRef]);
  expect(collapsed.byRef.get(remote.fullRef)).toBe(remote);
  const filtered = indexBranchTree(tree, new Set(), true);
  expect(filtered.visibleRefs).toEqual([local.fullRef, remote.fullRef]);
  expect(filtered.byRef.get(local.fullRef)).toBe(local);
  expect(indexBranchTree(tree.slice(0, 1), new Set(), false).byRef.get(local.fullRef)).toBe(local);
});
