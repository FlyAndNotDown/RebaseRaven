import { expect, it, vi } from "vitest";
import { RepositoryOperations } from "./repository-operations";

it("cancels only the replaced read and keeps reopened tabs independent", () => {
  const operations = new RepositoryOperations();
  const first = operations.latestRead("a", "history");
  const stash = operations.latestRead("a", "stash");
  const other = operations.latestRead("b", "history");
  const abort = vi.fn();
  first.addEventListener("abort", abort);
  const second = operations.latestRead("a", "history");
  expect(abort).toHaveBeenCalledOnce();
  expect(first.aborted).toBe(true);
  expect(stash.aborted).toBe(false);
  expect(second.aborted).toBe(false);
  operations.invalidateRead("a", "stash");
  expect(stash.aborted).toBe(true);
  expect(second.aborted).toBe(false);
  operations.close("a");
  const reopened = operations.latestRead("a", "history");
  expect(second.aborted).toBe(true);
  expect(other.aborted).toBe(false);
  expect(reopened.aborted).toBe(false);
  expect(abort).toHaveBeenCalledOnce();
});

it("distinguishes reads interrupted by a write from superseded and closed reads", async () => {
  const operations = new RepositoryOperations();
  const superseded = operations.read("repo");
  const current = operations.read("repo");
  expect(current.valid()).toBe(true);
  expect(superseded.valid()).toBe(false);
  await operations.write("repo", undefined, async () => {
    expect(current.valid()).toBe(false);
    expect(current.interrupted()).toBe(true);
  });
  expect(current.interrupted()).toBe(true);
  expect(superseded.interrupted()).toBe(false);
  operations.close("repo");
  expect(operations.read("repo").valid()).toBe(true);
  expect(current.valid()).toBe(false);
  expect(current.interrupted()).toBe(false);
});

it("preempts a background fetch, then waits for native cancellation before writing", async () => {
  const operations = new RepositoryOperations();
  let finish!: () => void;
  const native = new Promise<void>((resolve) => { finish = resolve; });
  const cancel = vi.fn();
  const stage = vi.fn(async () => true);
  const fetch = operations.backgroundWrite("repo", async (_owner, signal) => {
    signal.addEventListener("abort", cancel, { once: true });
    await native;
  });
  const staged = operations.write("repo", false, stage);
  expect(cancel).toHaveBeenCalledOnce();
  expect(stage).not.toHaveBeenCalled();
  finish();
  await fetch;
  expect(await staged).toBe(true);
});

it("leaves the next automatic fetch eligible when a foreground write owns the repository", async () => {
  const operations = new RepositoryOperations();
  let finish!: () => void;
  const write = operations.write("repo", undefined, () => new Promise<void>((resolve) => { finish = resolve; }));
  const fetch = vi.fn(async () => {});
  await operations.backgroundWrite("repo", fetch);
  expect(fetch).not.toHaveBeenCalled();
  finish();
  await write;
  await operations.backgroundWrite("repo", fetch);
  expect(fetch).toHaveBeenCalledOnce();
});
