// @vitest-environment jsdom
import { listen } from "@tauri-apps/api/event";
import { act } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { mountHook } from "@/test/mount-hook";
import type { DirEntry } from "@/types/git";
import { useGitDirectories } from "./use-git-directories";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const invalidate = vi.fn();
const entry = (path: string): DirEntry => ({ path, name: path, kind: "regular", dir: false, ignored: false });
let tree: ReturnType<typeof useGitDirectories>;
let unmount: (() => Promise<void>) | undefined;

async function mount(...dirs: string[]) {
  const open = new Set(dirs);
  unmount = await mountHook(() => useGitDirectories("/project", open, invalidate), next => { tree = next; });
}

function changed(paths: string[], path = "/project") {
  vi.mocked(listen).mock.calls[0][1]({ event: "repo-changed", id: 1, payload: { path, paths } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("coalesces watcher events during the first root listing into a single follow-up", async () => {
  let finish!: (items: DirEntry[]) => void;
  const list = vi.spyOn(gitApi, "listDirectory")
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue([entry("new")]);
  await mount();
  expect(tree.loadingDirs.has("")).toBe(true);
  await act(async () => {
    changed(["/project/new"]);
    changed(["/project/other"]);
    changed([]);
  });
  expect(list).toHaveBeenCalledOnce();
  await act(async () => finish([]));
  expect(list).toHaveBeenCalledTimes(2);
  expect(tree.entries[""]).toEqual([entry("new")]);
  expect(tree.loadingDirs.size).toBe(0);
});

it("refreshes an expanded folder that disappeared and was recreated", async () => {
  const list = vi.spyOn(gitApi, "listDirectory").mockResolvedValue([]);
  await mount("src");
  list.mockRejectedValueOnce({ code: "folderMissing", message: "Missing" });
  await act(async () => changed(["/project/src/old"]));
  expect(tree.entries.src).toBeUndefined();
  list.mockImplementation(async (_, dir) => dir ? [entry("src/new")] : []);
  await act(async () => changed(["/project/src"]));
  expect(tree.entries.src).toEqual([entry("src/new")]);
  expect(toast.error).not.toHaveBeenCalled();
});

it("ignores other projects and preserves the listing on transient watcher read errors", async () => {
  const list = vi.spyOn(gitApi, "listDirectory").mockResolvedValue([entry("kept")]);
  await mount();
  await act(async () => changed(["/other/kept"], "/other"));
  expect(invalidate).not.toHaveBeenCalled();
  list.mockRejectedValueOnce(new Error("Busy"));
  await act(async () => changed(["/project/kept"]));
  expect(list).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledOnce();
  expect(tree.entries[""]).toEqual([entry("kept")]);
  expect(toast.error).not.toHaveBeenCalled();
});

it("does not start a queued refresh or report a late error after unmount", async () => {
  let fail!: (error: Error) => void;
  const list = vi.spyOn(gitApi, "listDirectory")
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await mount();
  await act(async () => changed(["/project/new"]));
  await unmount!();
  unmount = undefined;
  await act(async () => fail(new Error("Closed")));
  expect(list).toHaveBeenCalledOnce();
  expect(toast.error).not.toHaveBeenCalled();
});

it("keeps an explicit retry available after an initial read error", async () => {
  const list = vi.spyOn(gitApi, "listDirectory")
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue([entry("restored")]);
  await mount();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Unavailable");
  expect(tree.loadingDirs.size).toBe(0);
  expect(tree.entries[""]).toBeUndefined();
  await act(async () => { await Promise.all([tree.loadDir(""), tree.loadDir("")]); });
  expect(tree.entries[""]).toEqual([entry("restored")]);
  expect(list).toHaveBeenCalledTimes(2);
});

it("bounds native directory reads and ignores queued work after closing the tree", async () => {
  const folders = Array.from({ length: 120 }, (_, i) => "folder-" + i);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const list = vi.spyOn(gitApi, "listDirectory").mockImplementation(async () => {
    await pending;
    return [];
  });
  await mount(...folders);
  const started = list.mock.calls.length;
  await unmount!();
  unmount = undefined;
  await act(async () => release());
  expect(started).toBe(4);
  expect(list).toHaveBeenCalledTimes(started);
  expect(toast.error).not.toHaveBeenCalled();
});

it("does not repeat a queued listing for changes that precede its dispatch", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const list = vi.spyOn(gitApi, "listDirectory").mockImplementation(async (_, dir) => {
    await pending;
    return [entry(dir + "/new")];
  });
  await mount("a", "b", "c", "d", "e");
  await act(async () => changed(["/project/e/new"]));
  await act(async () => release());
  expect(list.mock.calls.map(call => call[1])).toEqual(["", "a", "b", "c", "d", "e"]);
  expect(tree.entries.e).toEqual([entry("e/new")]);
  expect(tree.loadingDirs.size).toBe(0);
});
