import { expect, it } from "vitest";
import { buildBranchTree, indexBranchTree, markTagNodes } from "./branch-tree";

it("follows display order for ranges and prefers a visible remote over a collapsed local name", () => {
  const local = { name: "origin/main", fullRef: "refs/heads/origin/main", isHead: false, isRemote: false, upstream: null };
  const remote = { ...local, fullRef: "refs/remotes/origin/main", isRemote: true };
  const tree = [
    ...buildBranchTree([local], item => item.name.split("/"), "local"),
    ...buildBranchTree([remote], () => ["main"], "remote:origin"),
    ...markTagNodes(buildBranchTree([local], () => ["tag"], "tag")),
  ];
  const collapsed = indexBranchTree(tree, new Set(), false);
  expect(collapsed.visibleNames).toEqual(["origin/main"]);
  expect(collapsed.byName.get("origin/main")).toBe(remote);
  const filtered = indexBranchTree(tree, new Set(), true);
  expect(filtered.visibleNames).toEqual(["origin/main", "origin/main"]);
  expect(filtered.byName.get("origin/main")).toBe(local);
  expect(indexBranchTree(tree.slice(0, 1), new Set(), false).byName.get(local.name)).toBe(local);
});
