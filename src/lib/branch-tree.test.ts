import { expect, it } from "vitest";
import { buildBranchTree, indexBranchTree, markTagNodes } from "./branch-tree";

it("preserves nested folder ids and leaf order without changing the source list", () => {
  const names = ["team/z", "team/review/x/second", "team/a", "team/review/x/first"];
  const branches = names.map(name => ({ name, fullRef: `refs/heads/${name}`, isHead: false, isRemote: false, upstream: null }));
  const tree = buildBranchTree(branches, item => item.name.split("/"), "local");
  const { rows, visibleRefs } = indexBranchTree(tree, new Set(), true);
  expect(rows.map(({ node }) => node.id)).toEqual([
    "local/team", "local/team/review", "local/team/review/x",
    "local/team/review/x:team/review/x/first", "local/team/review/x:team/review/x/second",
    "local/team:team/a", "local/team:team/z",
  ]);
  expect(visibleRefs).toEqual([3, 1, 2, 0].map(index => branches[index].fullRef));
  expect(branches.map(item => item.name)).toEqual(names);
});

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

it("flattens expanded folders in display order without losing off-screen selection targets", () => {
  const branches = Array.from({ length: 10000 }, (_, i) => {
    const name = "team/review/" + String(i).padStart(4, "0");
    return { name, fullRef: "refs/heads/" + name, isHead: false, isRemote: false, upstream: null };
  });
  const tree = buildBranchTree(branches, item => item.name.split("/"), "local");
  const collapsed = indexBranchTree(tree, new Set(["local/team"]), false);
  expect(collapsed.rows.map(row => row.node.label)).toEqual(["team", "review"]);
  expect(collapsed.byRef.size).toBe(10000);
  const expanded = indexBranchTree(tree, new Set(["local/team", "local/team/review"]), false);
  expect(expanded.rows).toHaveLength(10002);
  expect(expanded.rows.at(-1)).toMatchObject({ depth: 2, node: { label: "9999" } });
  expect(expanded.visibleRefs[9999]).toBe(branches[9999].fullRef);
});
