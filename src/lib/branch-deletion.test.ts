import { expect, it, vi } from "vitest";
import { deleteBranchBatch } from "./branch-deletion";
import type { BranchInfo } from "@/types/git";
const branch = (name: string, isHead = false): BranchInfo => ({ name, fullRef: `refs/heads/${name}`, isHead, isRemote: false, upstream: null });

it("deletes every reviewed branch in order while skipping HEAD and duplicates", async () => {
  const remove = vi.fn(async () => true);
  expect(await deleteBranchBatch([branch("first"), branch("main", true), branch("second"), branch("first"), branch("third")], remove)).toEqual({ kind: "complete" });
  expect(remove.mock.calls).toEqual([["refs/heads/first", false], ["refs/heads/second", false], ["refs/heads/third", false]]);
});

it("retains the entire remaining queue across each unmerged confirmation", async () => {
  const remove = vi.fn(async (name: string, force: boolean) => name === "refs/heads/first" || force ? true : "unmerged" as const);
  const first = await deleteBranchBatch([branch("first"), branch("second"), branch("third"), branch("last")], remove);
  expect(first.kind).toBe("unmerged"); if (first.kind !== "unmerged") throw new Error("Expected confirmation");
  expect(first.remaining.map(item => item.name)).toEqual(["second", "third", "last"]);
  const second = await deleteBranchBatch(first.remaining, remove, true);
  expect(second.kind).toBe("unmerged"); if (second.kind !== "unmerged") throw new Error("Expected confirmation");
  const third = await deleteBranchBatch(second.remaining, remove, true);
  expect(third.kind).toBe("unmerged"); if (third.kind !== "unmerged") throw new Error("Expected confirmation");
  expect(await deleteBranchBatch(third.remaining, remove, true)).toEqual({ kind: "complete" });
  expect(remove.mock.calls).toEqual([["refs/heads/first", false], ["refs/heads/second", false], ["refs/heads/second", true], ["refs/heads/third", false], ["refs/heads/third", true], ["refs/heads/last", false], ["refs/heads/last", true]]);
});

it("stops on a native failure without forcing or discarding the unprocessed selection", async () => {
  const remove = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const result = await deleteBranchBatch([branch("first"), branch("failed"), branch("last")], remove);
  expect(result).toEqual({ kind: "failed", remaining: [branch("failed"), branch("last")] }); expect(remove).toHaveBeenCalledTimes(2);
});

it("waits for each native deletion before starting the next", async () => {
  let finish!: (result: boolean) => void;
  const remove = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(true);
  const result = deleteBranchBatch([branch("first"), branch("second")], remove);
  expect(remove).toHaveBeenCalledOnce(); finish(true); await result; expect(remove).toHaveBeenCalledTimes(2);
});

it("keeps a local and remote with the same display name distinct", async () => {
  const local = branch("origin/topic");
  const remote = { ...local, fullRef: "refs/remotes/origin/topic", isRemote: true };
  const remove = vi.fn(async () => true);
  await deleteBranchBatch([remote, local, remote], remove);
  expect(remove.mock.calls).toEqual([[remote.fullRef, false], [local.fullRef, false]]);
});
