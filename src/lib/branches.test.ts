import { describe, expect, it } from "vitest";
import { groupRemoteBranches, shortRemoteName } from "./branches";

const branch = (name: string) => ({ name, fullRef: `refs/remotes/${name}`, isHead: false, isRemote: true, upstream: null });

describe("groupRemoteBranches", () => {
  it("puts origin first and default branches first within a remote", () => {
    const groups = groupRemoteBranches(
      [branch("upstream/zeta"), branch("origin/feature"), branch("origin/main"), branch("origin/develop")],
      ["backup"],
    );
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
    const groups = groupRemoteBranches(input, ["team", "origin"]);
    expect(groups[0]).toEqual(["origin", []]);
    expect(groups[1][1].map(item => item.name)).toEqual([
      "team/a/main", "team/z/main", "team/feature/master", "team/feature/develop", "team/a", "team/Main",
    ]);
    expect(groups[1][1][0]).toBe(input[4]);
    expect(input.map(item => item.name)).toEqual(names);
  });
});
