import { expect, it, vi } from "vitest";
import { RepositoryOperations } from "./repository-operations";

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
