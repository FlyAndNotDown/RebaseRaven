import { expect, it, vi } from "vitest";
import { runWorkerTask } from "./worker-task";

it("interrupts active work and never falls back after cancellation", async () => {
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onerror: vi.fn() };
  const fallback = vi.fn();
  const controller = new AbortController();
  const result = runWorkerTask(() => worker as unknown as Worker, "document", fallback, controller.signal);
  controller.abort();
  worker.onerror();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(fallback).not.toHaveBeenCalled();
});

it("supports a webview without module workers", async () => {
  const result = runWorkerTask(() => { throw new Error("Unsupported"); }, "text", text => text.length);
  await expect(result).resolves.toBe(4);
});
