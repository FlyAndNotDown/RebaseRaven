import { expect, it } from "vitest";
import { buildBranchTree, buildTagTree, indexBranches, visibleBranchRows } from "./branch-tree";

it("preserves nested folder ids and leaf order without changing the source list", () => {
  const names = ["team/z", "team/review/x/second", "team/a", "team/review/x/first"];
  const branches = names.map(name => ({ name, fullRef: `refs/heads/${name}`, isHead: false, isRemote: false, upstream: null }));
  const tree = buildBranchTree(branches, item => item.name.split("/"), "local");
  const { rows, visibleRefs } = visibleBranchRows(tree, new Set(), true);
  expect(rows.map(({ node }) => node.id)).toEqual([
    "local/team", "local/team/review", "local/team/review/x",
    "local/team/review/x:team/review/x/first", "local/team/review/x:team/review/x/second",
    "local/team:team/a", "local/team:team/z",
  ]);
  expect(visibleRefs).toEqual([3, 1, 2, 0].map(index => branches[index].fullRef));
  expect(branches.map(item => item.name)).toEqual(names);
});

it("orders tag folders before their siblings without exposing tag names as branches", () => {
  const tags = [{ name: "stable" }, { name: "release/z" }, { name: "release/a" }];
  const tree = buildTagTree(tags);
  const { rows, visibleRefs } = visibleBranchRows(tree, new Set(["tag/release"]), false);
  expect(rows.map(({ node }) => [node.id, node.label, node.tag])).toEqual([
    ["tag/release", "release", undefined],
    ["tag/release:release/a", "a", "release/a"],
    ["tag/release:release/z", "z", "release/z"],
    ["tag:stable", "stable", "stable"],
  ]);
  expect(tags.map(item => item.name)).toEqual(["stable", "release/z", "release/a"]);
  expect(visibleRefs).toEqual([]);
  expect(indexBranches(tree).size).toBe(0);
});

it("follows display order for ranges and keeps same-name branches independent across collapsed folders", () => {
  const local = { name: "origin/main", fullRef: "refs/heads/origin/main", isHead: false, isRemote: false, upstream: null };
  const remote = { ...local, fullRef: "refs/remotes/origin/main", isRemote: true };
  const tree = [
    ...buildBranchTree([local], item => item.name.split("/"), "local"),
    ...buildBranchTree([remote], () => ["main"], "remote:origin"),
    ...buildTagTree([{ name: local.name }]),
  ];
  const byRef = indexBranches(tree);
  expect(byRef.size).toBe(2);
  const collapsed = visibleBranchRows(tree, new Set(), false);
  expect(collapsed.visibleRefs).toEqual([remote.fullRef]);
  expect(byRef.get(remote.fullRef)).toBe(remote);
  const filtered = visibleBranchRows(tree, new Set(), true);
  expect(filtered.visibleRefs).toEqual([local.fullRef, remote.fullRef]);
  expect(byRef.get(local.fullRef)).toBe(local);
  expect(indexBranches(tree.slice(0, 1)).get(local.fullRef)).toBe(local);
});

it("flattens expanded folders in display order without losing off-screen selection targets", () => {
  const branches = Array.from({ length: 10000 }, (_, i) => {
    const name = "team/review/" + String(i).padStart(4, "0");
    return { name, fullRef: "refs/heads/" + name, isHead: false, isRemote: false, upstream: null };
  });
  const tree = buildBranchTree(branches, item => item.name.split("/"), "local");
  const collapsed = visibleBranchRows(tree, new Set(["local/team"]), false);
  expect(collapsed.rows.map(row => row.node.label)).toEqual(["team", "review"]);
  expect(indexBranches(tree).size).toBe(10000);
  const expanded = visibleBranchRows(tree, new Set(["local/team", "local/team/review"]), false);
  expect(expanded.rows).toHaveLength(10002);
  expect(expanded.rows.at(-1)).toMatchObject({ depth: 2, node: { label: "9999" } });
  expect(expanded.visibleRefs[9999]).toBe(branches[9999].fullRef);
});
