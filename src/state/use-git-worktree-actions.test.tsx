// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { gitApi } from "@/lib/git";
import { mountHook } from "@/test/mount-hook";
import type { WorktreePreview, WorktreeRequest } from "@/types/git";
import type { GitMutation } from "./git-mutations";
import { tabFromPath } from "./session";
import { snapshot } from "./snapshot-fixture";
import { useGitWorktreeActions } from "./use-git-worktree-actions";

const main = tabFromPath("/project");
const linked = tabFromPath("/linked");
const tabsRef = { current: [main, linked] };
const activeTabIdRef = { current: main.id };
const refreshRecents = vi.fn(async () => {});
const retargetRepoTab = vi.fn();
const runWithRecovery = vi.fn<GitMutation>();
const applySnapshot = vi.fn();
const onActivity = vi.fn();
vi.mock("./workspace-context", () => ({ useWorkspacePick: () => ({
  tabsRef, activeTabIdRef, refreshRecents,
}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

let actions: ReturnType<typeof useGitWorktreeActions>;
let unmount: () => Promise<void>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  tabsRef.current = [main, linked];
  activeTabIdRef.current = main.id;
  runWithRecovery.mockImplementation(async (_label, action, _success, options) => {
    const tab = tabsRef.current.find(tab => tab.id === options?.tabId)!;
    options?.onActivity?.("activity");
    try {
      applySnapshot(await action(tab.path, "activity"));
      return true;
    } catch {
      return false;
    }
  });
  unmount = await mountHook(() => useGitWorktreeActions({ runWithRecovery, retargetRepoTab }), value => { actions = value; });
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const move: WorktreeRequest = { kind: "move", path: linked.path, destination: "/moved", reason: "" };
const preview: WorktreePreview = {
  tree: {
    path: linked.path, bare: false, head: "abc", branch: "topic", detached: false, locked: false,
    lockReason: null, pruneReason: null, missing: false, fingerprint: "tree", prunable: false, current: false, main: false,
  },
  destination: move.destination,
  fingerprint: "preview",
};

it("retargets only the linked Git tab after a successful worktree move", async () => {
  tabsRef.current.push(tabFromPath(linked.path, "workspace", "perforce"));
  const result = { previousPath: linked.path, path: move.destination, snapshot: snapshot() };
  const change = vi.spyOn(gitApi, "changeWorktree").mockResolvedValue(result);
  expect(await actions.changeWorktree(move, preview)).toBe(true);
  expect(change).toHaveBeenCalledExactlyOnceWith(main.path, move, preview.fingerprint);
  expect(applySnapshot).toHaveBeenCalledExactlyOnceWith(result.snapshot);
  expect(retargetRepoTab).toHaveBeenCalledExactlyOnceWith(linked.id, move.destination, "moved", true);
  expect(refreshRecents).toHaveBeenCalledOnce();
});

it("does not move a worktree onto a different open Git tab", async () => {
  tabsRef.current.push(tabFromPath(move.destination));
  const change = vi.spyOn(gitApi, "changeWorktree");
  expect(await actions.changeWorktree(move, preview)).toBe(false);
  expect(change).not.toHaveBeenCalled();
  expect(retargetRepoTab).not.toHaveBeenCalled();
  expect(refreshRecents).not.toHaveBeenCalled();
});

const url = "https://example.invalid/tools.git";
const request = { url, path: "tools", name: null, branch: null, depth: 1, force: false };
it.each([
  ["addSubmodule", { kind: "add", request, fingerprint: "new" }, [request, "new", "activity"]],
  ["editSubmodule", { kind: "edit", path: "tools", url, branch: "main", fingerprint: "updated" }, ["tools", url, "main", "updated"]],
  ["removeSubmodule", { kind: "remove", path: "tools", mode: "deinit", force: false, fingerprint: "old" }, ["tools", "deinit", false, "old"]],
] as const)("keeps the reviewed parameters for %s", async (method, change, args) => {
  const mutate = vi.spyOn(gitApi, method).mockResolvedValue(snapshot());
  expect(await actions.changeSubmodule(change)).toBe(true);
  expect(mutate).toHaveBeenCalledExactlyOnceWith(main.path, ...args);
  expect(runWithRecovery.mock.calls[0][3]).toEqual({ tabId: main.id, cancellable: change.kind === "add" });
});

it("applies the reviewed sparse rules and reports progress to their owner", async () => {
  const request = { kind: "set" as const, cone: true, sparseIndex: true, rules: ["src"] };
  const state = { enabled: true, cone: true, sparseIndex: true, rules: ["src"], patterns: [], fingerprint: "latest" };
  const update = { state, report: "Applied" };
  const next = snapshot();
  const apply = vi.spyOn(gitApi, "applySparseCheckout").mockResolvedValue({ ...update, snapshot: next });
  expect(await actions.changeSparseCheckout(main.path, request, "reviewed", true, onActivity)).toEqual(update);
  expect(apply).toHaveBeenCalledExactlyOnceWith(main.path, request, "reviewed", true, "activity");
  expect(onActivity).toHaveBeenCalledExactlyOnceWith("activity");
  expect(applySnapshot).toHaveBeenCalledExactlyOnceWith(next);
  expect(runWithRecovery.mock.calls[0][3]?.cancellable).toBe(true);
});

it("returns LFS lock data separately from the repository snapshot", async () => {
  const request = { kind: "locks", remote: "origin" } as const;
  const state = { version: "3", filtersConfigured: true, patterns: [], files: [], remotes: ["origin"], fingerprint: "latest" };
  const update = { state, report: "Ready", locks: { remote: "origin", locks: [], fingerprint: "checked" } };
  const next = snapshot();
  const lfs = vi.spyOn(gitApi, "lfsAction").mockResolvedValue({ ...update, snapshot: next });
  expect(await actions.changeLfs(main.path, request, "reviewed", onActivity)).toEqual(update);
  expect(lfs).toHaveBeenCalledExactlyOnceWith(main.path, request, "reviewed", "activity");
  expect(onActivity).toHaveBeenCalledExactlyOnceWith("activity");
  expect(applySnapshot).toHaveBeenCalledExactlyOnceWith(next);
  expect(runWithRecovery.mock.calls[0][3]?.cancellable).toBe(true);
  await actions.changeLfs(main.path, { kind: "untrack", pattern: "*.zip", source: ".gitattributes" }, "latest");
  expect(runWithRecovery.mock.calls[1][3]?.cancellable).toBe(false);
});

it.each(["sparse", "LFS"])("rejects a %s review from a different tab before starting an activity", async kind => {
  const sparse = vi.spyOn(gitApi, "applySparseCheckout");
  const lfs = vi.spyOn(gitApi, "lfsAction");
  activeTabIdRef.current = linked.id;
  const result = kind === "sparse"
    ? await actions.changeSparseCheckout(main.path, { kind: "disable" }, "reviewed", false, onActivity)
    : await actions.changeLfs(main.path, { kind: "install" }, "reviewed", onActivity);
  expect(result).toBeNull();
  expect(sparse).not.toHaveBeenCalled();
  expect(lfs).not.toHaveBeenCalled();
  expect(onActivity).not.toHaveBeenCalled();
  expect(runWithRecovery).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledOnce();
});
