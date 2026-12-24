import { describe, expect, it } from "vitest";
import type { BranchInfo } from "@/types/git";
import { emptyBinaryDiff, errorMessage, expandHistoryRevs, isCancelled, isRemoteTrackingBranch } from "./git";

function branch(name: string, upstream: string | null): BranchInfo {
  return { name, fullRef: `refs/heads/${name}`, isHead: false, isRemote: false, upstream };
}

describe("isRemoteTrackingBranch", () => {
  it("accepts remote-qualified names and rejects HEAD or a remote itself", () => {
    expect(isRemoteTrackingBranch("origin/main")).toBe(true);
    expect(isRemoteTrackingBranch("  origin/main  ")).toBe(true);
    expect(isRemoteTrackingBranch("main")).toBe(false);
    expect(isRemoteTrackingBranch("origin/HEAD")).toBe(false);
    expect(isRemoteTrackingBranch("HEAD")).toBe(false);
    expect(isRemoteTrackingBranch("origin/main", ["origin/main"])).toBe(false);
    expect(isRemoteTrackingBranch("Origin", ["origin"])).toBe(false);
    expect(isRemoteTrackingBranch("Origin/Main", ["origin"])).toBe(true);
  });
});

describe("expandHistoryRevs", () => {
  const catalog = { current: null, isDetached: false, remote: [], tags: [],
    local: [branch("main", "origin/main"), branch("topic", null), branch("other", "fork/other")] };

  it("does not recursively expand an upstream matching another local name", () => {
    const local = [{ ...branch("topic", "main"), upstreamRef: "refs/heads/main" }, branch("main", "origin/main")];
    expect(expandHistoryRevs(["topic", "topic"], { ...catalog, local })).toEqual(["refs/heads/topic", "refs/heads/main"]);
  });

  it("preserves branch, remote and tag namespaces for current and legacy selections", () => {
    const local = [{ ...branch("main", "origin/main"), upstreamRef: "refs/remotes/origin/main" }];
    const refs = { ...catalog, local, tags: [{ name: "main" }] };
    expect(expandHistoryRevs(["refs/tags/main"], refs)).toEqual(["refs/tags/main"]);
    expect(expandHistoryRevs(["heads/main", "main"], refs)).toEqual([
      "refs/heads/main", "refs/tags/main", "refs/remotes/origin/main",
    ]);
    expect(expandHistoryRevs(["refs/heads/main"], refs)).toEqual(["refs/heads/main", "refs/remotes/origin/main"]);
  });

  it("adds the upstream of each selected local branch once", () => {
    expect(expandHistoryRevs(null)).toEqual([]);
    expect(expandHistoryRevs(["main", "topic"], catalog)).toEqual(["refs/heads/main", "refs/heads/topic", "origin/main"]);
    expect(expandHistoryRevs(["main", "origin/main"], catalog)).toEqual(["refs/heads/main", "origin/main"]);
    expect(expandHistoryRevs(["absent"], catalog)).toEqual(["absent"]);
  });
});

describe("errors and empty diffs", () => {
  it("reads a message from a string or an Error", () => {
    expect(errorMessage("missing")).toBe("missing");
    expect(errorMessage(new Error("broken"))).toBe("broken");
    expect(errorMessage(404)).toBe("404");
  });

  it("matches only the backend cancellation string", () => {
    expect(isCancelled(new Error("Cancelled"))).toBe(true);
    expect(isCancelled("Cancelled")).toBe(true);
    expect(isCancelled(new Error("cancelled"))).toBe(false);
    expect(isCancelled(new Error("not fully merged"))).toBe(false);
  });

  it("builds a binary diff with no lines", () => {
    expect(emptyBinaryDiff("pic.png")).toEqual({
      path: "pic.png",
      oldPath: null,
      binary: true,
      truncated: false,
      lines: [],
    });
    expect(emptyBinaryDiff("pic.png", "old.png").oldPath).toBe("old.png");
  });
});
