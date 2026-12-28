import { snapshot } from "./snapshot-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileDiff } from "@/types/diff";
import {
  historyGraphChanged,
  isStatusRefresh,
  keepRemoteBranches,
  mergeRefreshHint,
  sameDiff,
  sameRevs,
  sameSnapshot,
  shouldReloadWorkdirDiff,
  shouldRefreshBinaryDiff,
} from "./snapshot-compare";

function diff(lines: string[]): FileDiff {
  return {
    path: "a.txt",
    oldPath: null,
    binary: false,
    truncated: false,
    lines: lines.map((content, index) => ({
      kind: "add",
      content,
      oldLineno: null,
      newLineno: index + 1,
    })),
  };
}

beforeEach(() => vi.stubGlobal("navigator", { userAgent: "Windows" }));
afterEach(() => vi.unstubAllGlobals());

describe("sameSnapshot", () => {
  it("treats a structurally equal snapshot as the same", () => {
    expect(sameSnapshot(snapshot(), snapshot())).toBe(true);
  });

  it("detects an upstream namespace change even when the short label stays the same", () => {
    const branch = { fullRef: "refs/heads/topic", name: "topic", isHead: false, isRemote: false, upstream: "origin/base" };
    const before = snapshot(), after = snapshot();
    before.branches.local.push({ ...branch, upstreamRef: "refs/heads/origin/base" });
    after.branches.local.push({ ...branch, upstreamRef: "refs/remotes/origin/base" });
    expect(sameSnapshot(before, after)).toBe(false);
  });

  it("distinguishes a replacement stash with the same commit, position and subject", () => {
    const stash = { index: 0, message: "review", id: "shared", entryId: "earlier" };
    const base = snapshot({ stashes: [stash] });
    expect(sameSnapshot(base, snapshot({ stashes: [{ ...stash }] }))).toBe(true);
    expect(sameSnapshot(base, snapshot({ stashes: [{ ...stash, entryId: "later" }] }))).toBe(false);
  });

  it("notices a new unstaged file, a moved HEAD, and a new stash", () => {
    const base = snapshot();
    const file = { path: "a.txt", oldPath: null, kind: "modified", staged: false };
    expect(sameSnapshot(base, snapshot({ status: { staged: [], unstaged: [file] } }))).toBe(false);
    expect(sameSnapshot(base, snapshot({ repo: { ...base.repo, headId: "b2" } }))).toBe(false);
    expect(sameSnapshot(base, snapshot({ stashes: [{ index: 0, message: "wip", id: "s1", entryId: "entry" }] }))).toBe(false);
  });

  it("is never the same as a missing snapshot", () => {
    expect(sameSnapshot(null, snapshot())).toBe(false);
  });

  it("detects operation head and detached state changes with an unchanged tip", () => {
    const base = snapshot();
    const operation = { kind: "rebase", headName: "topic", onto: "a1", step: 1, total: 3, message: null };
    const before = snapshot({ repo: { ...base.repo, operation } });
    const after = snapshot({ repo: { ...base.repo, operation: { ...operation, headName: "renamed" } } });
    expect(sameSnapshot(before, after)).toBe(false);
    expect(sameSnapshot(base, snapshot({ branches: { ...base.branches, isDetached: true } }))).toBe(false);
    expect(historyGraphChanged(base, snapshot({ repo: { ...base.repo, isDetached: true } }))).toBe(true);
  });

  it("refreshes the amended message and graph when a replacement keeps the HEAD id", () => {
    const head = {
      id: "a1", shortId: "a1", summary: "Original", body: "Details",
      authorName: "Example", authorEmail: "author@example.invalid", timestamp: 100,
      parents: ["p1"], refs: [], onCurrentBranch: true, onTrackingBranch: false,
    };
    const before = snapshot({ headCommit: head });
    expect(sameSnapshot(before, structuredClone(before))).toBe(true);
    for (const change of [{ summary: "Edited" }, { body: "Updated" }, { parents: ["p2"] }]) {
      const after = snapshot({ headCommit: { ...head, ...change } });
      expect(sameSnapshot(before, after)).toBe(false);
      expect(historyGraphChanged(before, after)).toBe(true);
    }
  });
});

describe("sameDiff", () => {
  it("compares line content, not identity", () => {
    expect(sameDiff(diff(["a", "b"]), diff(["a", "b"]))).toBe(true);
    expect(sameDiff(diff(["a", "b"]), diff(["a", "c"]))).toBe(false);
    expect(sameDiff(null, diff([]))).toBe(false);
    expect(sameDiff(null, null)).toBe(true);
  });
});

describe("keepRemoteBranches", () => {
  it("keeps previously loaded remote branches when the refresh skipped them", () => {
    const remote = [{ name: "origin/main", fullRef: "refs/remotes/origin/main", isHead: false, isRemote: true, upstream: null }];
    const previous = snapshot({ branches: { ...snapshot().branches, remote } });
    expect(keepRemoteBranches(previous, snapshot()).branches.remote).toBe(remote);
  });

  it("uses the new list when the refresh has one", () => {
    const fresh = [{ name: "origin/dev", fullRef: "refs/remotes/origin/dev", isHead: false, isRemote: true, upstream: null }];
    const next = snapshot({ branches: { ...snapshot().branches, remote: fresh } });
    expect(keepRemoteBranches(snapshot(), next)).toBe(next);
  });
});

describe("historyGraphChanged", () => {
  it("changes when HEAD or the upstream distance moves", () => {
    const base = snapshot();
    expect(historyGraphChanged(base, snapshot())).toBe(false);
    expect(historyGraphChanged(base, snapshot({ repo: { ...base.repo, behind: 2 } }))).toBe(true);
    expect(historyGraphChanged(undefined, base)).toBe(true);
  });
});

describe("refresh hints", () => {
  it("reloads both previews when a selected file's parent is replaced", () => {
    for (const refresh of [shouldReloadWorkdirDiff, shouldRefreshBinaryDiff]) {
      const reload = (path: string) => refresh({ paths: [path], overflow: false }, "E:/repo/", "Assets/icon.png");
      expect(reload("e:\\Repo\\Assets")).toBe(true);
      expect(reload("E:/repo/Asset")).toBe(false);
      expect(reload("E:/repo/Assets2")).toBe(false);
      expect(reload("E:/repo")).toBe(true);
      expect(reload("E:/")).toBe(false);
    }
  });

  it("allows a linked worktree's external Git directory to trigger a diff read", () => {
    const hint = { paths: ["E:/main/.git/worktrees/topic/index"], overflow: false };
    expect(shouldReloadWorkdirDiff(hint, "E:/topic", "a.txt")).toBe(true);
    expect(shouldRefreshBinaryDiff(hint, "E:/topic", "a.txt")).toBe(false);
    expect(isStatusRefresh(hint, "E:/topic")).toBe(false);
  });

  it("uses a status-only refresh for worktree paths and the repository index", () => {
    const statusOnly = (...paths: string[]) => isStatusRefresh({ paths, overflow: false }, "E:/repo");
    expect(statusOnly("e:/REPO/.git/index", "E:/repo/src/thing")).toBe(true);
    expect(statusOnly("E:/repo/.git/HEAD")).toBe(false);
    expect(statusOnly("E:/repo/module/.git/index")).toBe(false);
    expect(statusOnly("E:/repo")).toBe(false);
    expect(statusOnly("E:/repo/.gitignore")).toBe(true);
    expect(statusOnly("E:/repo/other", "E:/other/file")).toBe(false);
  });

  it("refreshes unchanged binary metadata only for the selected file or owned Git metadata", () => {
    const only = (paths: string[]) => ({ paths, overflow: false });
    expect(shouldRefreshBinaryDiff(only(["E:/repo/pixel.png"]), "E:/repo", "pixel.png")).toBe(true);
    expect(shouldRefreshBinaryDiff(only(["E:/repo/.git/index"]), "E:/repo", "pixel.png")).toBe(true);
    expect(shouldRefreshBinaryDiff(only(["E:/repo/other.png"]), "E:/repo", "pixel.png")).toBe(false);
    expect(shouldRefreshBinaryDiff(only(["E:/other/pixel.png", "E:/other/.git/index"]), "E:/repo", "pixel.png")).toBe(false);
    expect(shouldRefreshBinaryDiff(only(["E:/repository/.git/index"]), "E:/repo", "pixel.png")).toBe(false);
    expect(shouldRefreshBinaryDiff({ paths: [], overflow: true }, "E:/repo", "pixel.png")).toBe(true);
  });

  it("detects POSIX metadata changes without treating backslashes as separators", () => {
    vi.stubGlobal("navigator", { userAgent: "Macintosh; Mac OS X" });
    const only = (paths: string[]) => ({ paths, overflow: false });
    expect(shouldReloadWorkdirDiff(only(["/work/client/.git/HEAD"]), "/work/client", "src/a.txt")).toBe(true);
    expect(shouldReloadWorkdirDiff(only(["/work/client/src/a\\b.txt"]), "/work/client", "src/a\\b.txt")).toBe(true);
    expect(shouldReloadWorkdirDiff(only(["/work/client/src/a/b.txt"]), "/work/client", "src/a\\b.txt")).toBe(false);
  });

  it("merges paths without duplicates and overflows past the cap", () => {
    const hint = { paths: ["a"], overflow: false };
    mergeRefreshHint(hint, { paths: ["a", "b"], overflow: false });
    expect(hint).toEqual({ paths: ["a", "b"], overflow: false });
    mergeRefreshHint(hint, { paths: Array.from({ length: 60 }, (_, n) => `f${n}`), overflow: false });
    expect(hint).toEqual({ paths: [], overflow: true });
  });

  it("keeps a refresh with unknown paths broad regardless of event order", () => {
    for (const paths of [[[], ["E:/repo/note"]], [["E:/repo/note"], []]]) {
      const hint = { paths: paths[0], overflow: false };
      mergeRefreshHint(hint, { paths: paths[1], overflow: false });
      expect(isStatusRefresh(hint, "E:/repo")).toBe(false);
      expect(shouldRefreshBinaryDiff(hint, "E:/repo", "icon.png")).toBe(true);
    }
  });

  it("keeps all 48 distinct paths until the next unique change", () => {
    const paths = Array.from({ length: 48 }, (_, n) => `file-${n}`);
    const hint = { paths: paths.slice(0, 30), overflow: false };
    mergeRefreshHint(hint, { paths: paths.slice(20), overflow: false });
    expect(hint).toEqual({ paths, overflow: false });
    mergeRefreshHint(hint, { paths: ["file-0", "file-48"], overflow: false });
    expect(hint).toEqual({ paths: [], overflow: true });
  });

  it("reloads the selected diff only when its file or .git changed", () => {
    const repo = "E:/repo";
    const only = (paths: string[]) => ({ paths, overflow: false });
    expect(shouldReloadWorkdirDiff(only(["E:\\repo\\src\\a.ts"]), repo, "src/a.ts")).toBe(true);
    expect(shouldReloadWorkdirDiff(only(["E:\\repo\\src\\b.ts"]), repo, "src/a.ts")).toBe(false);
    expect(shouldReloadWorkdirDiff(only(["E:\\repo\\.git\\index"]), repo, "src/a.ts")).toBe(true);
    expect(shouldReloadWorkdirDiff({ paths: [], overflow: true }, repo, "src/a.ts")).toBe(true);
  });
});

describe("small helpers", () => {
  it("compares rev lists ignoring order", () => {
    expect(sameRevs(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameRevs(["a"], ["a", "b"])).toBe(false);
  });
});
