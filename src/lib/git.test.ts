import { Resource, invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BranchInfo } from "@/types/git";
import { deferred } from "@/test/deferred";
import { emptyBinaryDiff, errorMessage, expandHistoryRevs, gitApi, isCancelled } from "./git";

vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));

describe("Git preview readers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(invoke).mockReset();
  });

  function read(signal: AbortSignal) {
    return gitApi.getWorkdirDiff("/project", "note.txt", true, false, signal);
  }

  it.each([
    ["stash_apply", gitApi.stashApply],
    ["stash_pop", gitApi.stashPop],
    ["stash_drop", gitApi.stashDrop],
  ] as const)("sends the selected reflog entry to %s", async (command, action) => {
    vi.mocked(invoke).mockResolvedValueOnce({});
    await action("/project", "entry");
    expect(invoke).toHaveBeenCalledExactlyOnceWith(command, { repoPath: "/project", entryId: "entry" });
  });

  it.each(["cherry-pick", "revert"] as const)("passes the reviewed detached tip to %s", async action => {
    const expected = { branch: null, headId: "a".repeat(40) };
    const oid = "b".repeat(40);
    vi.mocked(invoke).mockResolvedValueOnce({});
    await gitApi.replayCommit("/project", oid, action, expected);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("replay_commit", { repoPath: "/project", oid, action, expected });
  });

  it("keeps the checked-out branch distinct from the merge, rebase and old base refs", async () => {
    const expected = { branch: "topic", headId: "a".repeat(40) };
    const repoPath = "/project";
    const onto = "refs/heads/main";
    const upstream = "refs/heads/parent";
    const steps = [{ id: expected.headId, action: "pick" as const, message: "note" }];
    vi.mocked(invoke).mockResolvedValue({});
    await gitApi.mergeRef(repoPath, onto, expected);
    expect(invoke).toHaveBeenLastCalledWith("merge_ref", { repoPath, onto, expected });
    await gitApi.rebaseOnto(repoPath, onto, upstream, expected);
    expect(invoke).toHaveBeenLastCalledWith("rebase_onto", { repoPath, onto, upstream, expected });
    await gitApi.rebaseInteractive(repoPath, onto, steps, expected);
    expect(invoke).toHaveBeenLastCalledWith("rebase_interactive", { repoPath, onto, steps, expected });
  });

  it("passes the reviewed tip separately from the requested reset target", async () => {
    const expected = { branch: "review/main", headId: "a".repeat(40) };
    const oid = "b".repeat(40);
    vi.mocked(invoke).mockResolvedValueOnce({});
    await gitApi.resetToCommit("/project", oid, "hard", expected);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("reset_to_commit", {
      repoPath: "/project", oid, mode: "hard", expected,
    });
  });

  it("distinguishes a selected stash from stash all and sends both sides of reviewed files", async () => {
    const unstaged = { path: "new.txt", oldPath: null, kind: "modified", staged: false };
    const staged = { ...unstaged, kind: "renamed", oldPath: "old.txt", staged: true };
    const expected = { branch: null, headId: "b".repeat(40), files: [{ unstaged, staged }] };
    const repoPath = "/project";
    vi.mocked(invoke).mockResolvedValue({});
    await gitApi.discardPaths(repoPath, expected);
    expect(invoke).toHaveBeenLastCalledWith("discard_paths", { repoPath, expected });
    await gitApi.stashSave(repoPath, "one", false, expected);
    expect(invoke).toHaveBeenLastCalledWith("stash_save", {
      repoPath, message: "one", includeUntracked: false, scope: { kind: "selected", expected },
    });
    await gitApi.stashSave(repoPath, "everything", true);
    expect(invoke).toHaveBeenLastCalledWith("stash_save", {
      repoPath, message: "everything", includeUntracked: true, scope: { kind: "all" },
    });
  });

  it("sends the exact branch and commit to undo", async () => {
    const expected = { branch: "review/main", headId: "b".repeat(64) };
    vi.mocked(invoke).mockResolvedValueOnce({});
    await gitApi.undoLastCommit("/project", expected);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("undo_last_commit", { repoPath: "/project", expected });
  });

  it("passes the listed worktree path and fingerprint even for forced removal", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await gitApi.removeWorktree("/project", "/review tree ", true, "listed");
    expect(invoke).toHaveBeenCalledWith("remove_worktree", {
      repoPath: "/project", path: "/review tree ", force: true, fingerprint: "listed",
    });
  });

  it("passes the reviewed conflict fingerprint with the exact resolution text", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ path: "note.txt", text: "", binary: false, fingerprint: "review" })
      .mockResolvedValueOnce({});
    const view = await gitApi.conflictView("/project", "note.txt");
    if (view.binary) throw new Error("Expected an editable conflict");
    await gitApi.saveConflict("/project", view.path, "resolved\r\n", view.fingerprint);
    expect(invoke).toHaveBeenLastCalledWith("save_conflict", {
      repoPath: "/project", path: "note.txt", text: "resolved\r\n", fingerprint: "review",
    });
  });

  it("cancels the exact reservation used to probe a remote and ignores late success", async () => {
    const controller = new AbortController();
    const url = "https://git.example.invalid/team/project.git";
    const started = deferred<void>();
    const result = deferred<{ heads: number }>();
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "reserve_activity") return 41;
      if (command === "probe_remote_url") {
        started.resolve();
        return result.promise;
      }
      return true;
    });
    const close = vi.spyOn(Resource.prototype, "close").mockResolvedValue(undefined);
    const pending = gitApi.probeRemoteUrl("/project", url, controller.signal);
    await started.promise;
    controller.abort();
    result.resolve({ heads: 2 });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const id = (vi.mocked(invoke).mock.calls[0][1] as { id: string }).id;
    expect(id).toBeTruthy();
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["reserve_activity", { id }],
      ["probe_remote_url", { repoPath: "/project", url, activityId: id }],
      ["cancel_activity", { id }],
    ]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("requests a blame pin on the same native resource as its file history", async () => {
    const page = { commits: [], pinned: { id: "earlier" } };
    vi.mocked(invoke).mockResolvedValueOnce(19).mockResolvedValueOnce(page);
    const close = vi.spyOn(Resource.prototype, "close").mockResolvedValue(undefined);
    const reader = await gitApi.openFileHistory("/project", "notes.txt");
    await expect(reader.page(80, 0, "earlier")).resolves.toBe(page);
    expect(invoke).toHaveBeenLastCalledWith("file_commits", { rid: 19, limit: 80, skip: 0, pin: "earlier" });
    await reader.close();
    expect(close).toHaveBeenCalledOnce();
  });

  it("interrupts a rebase plan without closing a simultaneous diff", async () => {
    const plan = new AbortController();
    const pending = deferred<unknown>();
    const diff = deferred<unknown>();
    vi.mocked(invoke).mockResolvedValueOnce(12).mockResolvedValueOnce(34)
      .mockReturnValueOnce(pending.promise).mockReturnValueOnce(diff.promise);
    const close = vi.spyOn(Resource.prototype, "close").mockResolvedValue(undefined);
    const result = gitApi.rebasePlan("/project", "main", plan.signal);
    const other = read(new AbortController().signal);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("rebase_plan", {
      repoPath: "/project", onto: "main", rid: 12,
    }));
    expect(invoke).toHaveBeenNthCalledWith(1, "open_git_reader", undefined);
    plan.abort();
    expect(close.mock.contexts).toMatchObject([{ rid: 12 }]);
    pending.resolve([]);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    diff.resolve({ lines: [] });
    await expect(other).resolves.toEqual({ lines: [] });
    expect(close.mock.contexts).toMatchObject([{ rid: 12 }, { rid: 34 }]);
  });

  it("does not open a reader for an already cancelled request", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(read(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(["open", "read", "close"])("discards a result cancelled during %s and releases the reader once", async phase => {
    const controller = new AbortController();
    vi.mocked(invoke).mockImplementationOnce(async () => {
      if (phase === "open") controller.abort();
      return 18;
    }).mockImplementationOnce(async () => {
      if (phase === "read") controller.abort();
      return emptyBinaryDiff("note.txt");
    });
    const close = vi.spyOn(Resource.prototype, "close").mockImplementation(async () => {
      if (phase === "close") controller.abort();
    });
    await expect(read(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).toHaveBeenCalledTimes(phase === "open" ? 1 : 2);
    expect(close).toHaveBeenCalledOnce();
  });

  it("closes the matching reader without masking the original diff error", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(29).mockRejectedValueOnce(new Error("File changed"));
    const close = vi.spyOn(Resource.prototype, "close").mockRejectedValue(new Error("Already closed"));
    await expect(read(new AbortController().signal)).rejects.toThrow("File changed");
    expect(invoke).toHaveBeenLastCalledWith("get_git_diff", {
      repoPath: "/project", source: { kind: "workdir", path: "note.txt", staged: true },
      ignoreWhitespace: false, untrackedHint: false, rid: 29,
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    [{ kind: "commit", oid: "head", path: "new.txt", oldPath: null },
      (signal: AbortSignal) => gitApi.getCommitDiff("/project", "head", "new.txt", true, signal)],
    [{ kind: "compare", base: "base", head: "head", path: "new.txt", oldPath: "old.txt" },
      (signal: AbortSignal) => gitApi.compareFileDiff("/project", "base", "head", "new.txt", true, "old.txt", signal)],
    [{ kind: "stash", oid: "stash", path: "new.txt" },
      (signal: AbortSignal) => gitApi.getStashDiff("/project", "stash", "new.txt", true, signal)],
  ] as const)("passes the exact source and interrupts only its own %j reader", async (source, load) => {
    const controller = new AbortController();
    const pending = deferred<unknown>();
    vi.mocked(invoke).mockResolvedValueOnce(42).mockReturnValueOnce(pending.promise);
    const close = vi.spyOn(Resource.prototype, "close").mockResolvedValue(undefined);
    const result = load(controller.signal);
    await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("get_git_diff", {
      repoPath: "/project", source, ignoreWhitespace: true, untrackedHint: false, rid: 42,
    }));
    controller.abort();
    expect(close).toHaveBeenCalledOnce();
    expect(close.mock.contexts[0]).toMatchObject({ rid: 42 });
    pending.reject(new Error("Reader closed"));
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(close).toHaveBeenCalledOnce();
  });
});

function branch(name: string, upstream: string | null): BranchInfo {
  return { name, fullRef: `refs/heads/${name}`, isHead: false, isRemote: false, upstream };
}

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
