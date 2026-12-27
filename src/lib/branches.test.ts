import { describe, expect, it } from "vitest";
import { indexRemoteBranches, shortRemoteName } from "./branches";

const branch = (name: string) => ({ name, fullRef: `refs/remotes/${name}`, isHead: false, isRemote: true, upstream: null });

describe("indexRemoteBranches", () => {
  it("accepts qualified names but excludes HEAD and names of configured remotes", () => {
    const input = [
      "origin/main", "  origin/main  ", "main", "origin/HEAD", "HEAD", "ORIGIN/head",
      "origin", "team/NESTED", "Origin/Main", "other/feature/HEAD", "other/HEAD/topic",
    ].map(branch);
    const index = indexRemoteBranches(input, ["origin", "team/nested"]);
    expect(index.items).toEqual([input[0], input[1], input[8], input[10]]);
    expect(index.remoteFor("standalone")).toBe("standalone");
    expect(indexRemoteBranches([input[0]], ["origin/main"]).items).toEqual([]);
  });

  it("groups by the longest configured prefix and keeps the rest of the branch path", () => {
    const input = ["team/core/review/topic", "team/core/main", "team/core2/main", "unknown/a/b"].map(branch);
    const index = indexRemoteBranches(input, ["team/core", "team", "unused"]);
    expect(index.remoteFor(input[0].name)).toBe("team/core");
    expect(index.remoteFor(input[2].name)).toBe("team");
    expect(index.groups()).toEqual([
      ["team", [input[2]]],
      ["team/core", [input[1], input[0]]],
      ["unknown", [input[3]]],
    ]);
    expect(index.groups({ query: "review", includeEmpty: true })).toEqual([["team/core", [input[0]]]]);
    expect(shortRemoteName(input[0].name, index.remoteFor(input[0].name))).toBe("review/topic");
  });

  it("keeps the best matches across the whole list, including late default branches", () => {
    const names = ["backup", "origin", "team/core"];
    const items = Array.from({ length: 300 }, (_, i) => branch(`${names[i % 3]}/review/${300 - i}`));
    items.push(...["backup/review/main", "origin/review/develop", "origin/review/main",
      "origin/review/master", "origin/unrelated"].map(branch));
    const index = indexRemoteBranches(items, names);
    expect(index.search("review", 3).map(item => item.name)).toEqual([
      "origin/review/main", "origin/review/master", "origin/review/develop",
    ]);
    const first = index.search("review", 80);
    expect(first).toHaveLength(80);
    expect(first.every(item => item.name.startsWith("origin/review/"))).toBe(true);
    expect(index.search("core/review/1", 80).every(item => item.name.startsWith("team/core/review/1"))).toBe(true);
    expect(index.search("", 80)).toEqual([]);
    expect(index.search("review", 0)).toEqual([]);
    expect(index.search("unrelated", 80)).toEqual([items.at(-1)]);
  });

  it("preserves the order of matching names that compare equally at the limit", () => {
    const items = ["backup/z", "backup/a", "backup/a", "backup/m", "backup/a"].map(branch);
    const index = indexRemoteBranches(items, ["backup"]);
    const results = index.search("backup", 2);
    expect(results[0]).toBe(items[1]);
    expect(results[1]).toBe(items[2]);
  });

  it("puts origin first and default branches first within a remote", () => {
    const groups = indexRemoteBranches(
      [branch("upstream/zeta"), branch("origin/feature"), branch("origin/main"), branch("origin/develop")],
      ["backup"],
    ).groups({ includeEmpty: true });
    expect(groups.map(([remote, list]) => [remote, list.map((item) => item.name)])).toEqual([
      ["origin", ["origin/main", "origin/develop", "origin/feature"]],
      ["backup", []],
      ["upstream", ["upstream/zeta"]],
    ]);
  });

  it("strips the remote prefix only when it matches", () => {
    expect(shortRemoteName("origin/feat/x", "origin")).toBe("feat/x");
    expect(shortRemoteName("fork/main", "origin")).toBe("fork/main");
  });

  it("ranks nested defaults by their last segment without reordering the input", () => {
    const names = ["team/a", "team/feature/develop", "team/feature/master", "team/z/main", "team/a/main", "team/Main"];
    const input = names.map(branch);
    const groups = indexRemoteBranches(input, ["team", "origin"]).groups({ includeEmpty: true });
    expect(groups[0]).toEqual(["origin", []]);
    expect(groups[1][1].map(item => item.name)).toEqual([
      "team/a/main", "team/z/main", "team/feature/master", "team/feature/develop", "team/a", "team/Main",
    ]);
    expect(groups[1][1][0]).toBe(input[4]);
    expect(input.map(item => item.name)).toEqual(names);
  });
});
