import { expect, it, vi } from "vitest";
import { DirectoryQueue, refreshDirectories } from "./directory-queue";

it("coalesces reads, drops stale work, and counts obsolete native calls until they settle", async () => {
  const queue = new DirectoryQueue<string>(1);
  let finish!: (value: string) => void;
  const first = queue.run("a", () => new Promise(resolve => { finish = resolve; }));
  const read = vi.fn(async () => "new");
  expect(queue.run("a", read)).toBe(first);
  const skipped = queue.run("b", read);
  queue.reset();
  const next = queue.run("a", read);
  await expect(skipped).rejects.toMatchObject({ name: "AbortError" });
  expect(read).not.toHaveBeenCalled();
  finish("old");
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(await next).toBe("new");
  expect(read).toHaveBeenCalledTimes(1);
});

it("releases a slot after a failed listing", async () => {
  const queue = new DirectoryQueue<string>(1);
  const failed = queue.run("", async () => { throw new Error("offline"); });
  const next = queue.run("child", async () => "ready");
  await expect(failed).rejects.toThrow("offline");
  expect(await next).toBe("ready");
});

it("refreshes open ancestors of touched files and falls back for unknown mappings", () => {
  const open = new Set(["/root/a", "/root/a/sub", "/root/ab"]);
  expect(refreshDirectories("/root", open, ["/root/a/sub/file"])).toEqual(["", "/root/a", "/root/a/sub"]);
  expect(refreshDirectories("/root", open, ["/root/a/..."])).toEqual(["", ...open]);
  expect(refreshDirectories("/root", open, ["/root/a/file", "//depot/other"])).toEqual(["", ...open]);
});
