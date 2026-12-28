import { expect, it } from "vitest";
import { queueProgress, type ProgressEvent } from "./activity-progress";

it("retains the latest percentage per activity when more detail arrives in the same frame", () => {
  const batch = new Map<string, ProgressEvent>();
  queueProgress(batch, { id: "clone", line: "Receiving objects:  42% (420/1000)" });
  queueProgress(batch, { id: "lfs", line: "Downloading LFS objects:  25% (1/4), 1 MB" });
  queueProgress(batch, { id: "clone", line: "remote: Counting objects" });
  expect(batch.get("clone")).toMatchObject({ line: "remote: Counting objects", progress: 42 });
  expect(batch.get("lfs")?.progress).toBe(25);
  queueProgress(batch, { id: "clone", line: "Resolving deltas: 0% (0/12)" });
  expect(batch.get("clone")?.progress).toBe(0);
});

it("uses native counts even when a path contains a percentage and resets on auto resolve", () => {
  const batch = new Map<string, ProgressEvent>();
  queueProgress(batch, { id: "sync", line: "//depot/a#1 - updating /work/100% complete", progress: 7 });
  expect(batch.get("sync")?.progress).toBe(7);
  queueProgress(batch, { id: "sync", line: "resolving", progress: null });
  expect(batch.get("sync")?.progress).toBeNull();
});

it("counts completed rebase steps without inferring progress from unrelated numbers", () => {
  const batch = new Map<string, ProgressEvent>();
  queueProgress(batch, { id: "pull", line: "Rebasing (3/5)" });
  queueProgress(batch, { id: "file", line: "file 10%.bin (3/5)" });
  expect(batch.get("pull")?.progress).toBe(40);
  expect(batch.get("file")?.progress).toBeUndefined();
});
