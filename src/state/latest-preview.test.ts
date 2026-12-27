import { expect, it, vi } from "vitest";
import { LatestPreview } from "./latest-preview";

it("coalesces synchronous selections and stops a superseded read before starting the newest", async () => {
  const previews = new LatestPreview();
  let finish!: () => void;
  const abort = vi.fn();
  const first = previews.run(signal => new Promise<string>(resolve => {
    signal.addEventListener("abort", abort);
    finish = () => resolve("old");
  }));
  await Promise.resolve();
  const read = vi.fn(async () => "latest");
  const burst = Array.from({ length: 20 }, () => previews.run(read));
  await Promise.resolve();
  expect(abort).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  finish();
  expect(await first).toBeUndefined();
  expect((await Promise.all(burst)).filter(Boolean)).toEqual(["latest"]);
  expect(read).toHaveBeenCalledOnce();
});

it("cancels a queued preview and recovers after a failed read", async () => {
  const previews = new LatestPreview();
  const read = vi.fn(async () => "result");
  const queued = previews.run(read);
  previews.cancel();
  expect(await queued).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  await expect(previews.run(async () => { throw new Error("Offline"); })).rejects.toThrow("Offline");
  expect(await previews.run(read)).toBe("result");
});
