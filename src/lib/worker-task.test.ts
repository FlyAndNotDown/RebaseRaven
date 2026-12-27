import { expect, it, vi } from "vitest";
import { runWorkerTask } from "./worker-task";

function fakeWorker() {
  return {
    postMessage: vi.fn(), terminate: vi.fn(),
    onmessage: vi.fn(), onerror: vi.fn(), onmessageerror: vi.fn(),
  };
}

it("interrupts active work and never falls back after cancellation", async () => {
  const worker = fakeWorker();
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

it("terminates a worker created during cancellation without sending the input", async () => {
  const controller = new AbortController();
  const worker = fakeWorker();
  const task = runWorkerTask(() => {
    controller.abort();
    return worker as unknown as Worker;
  }, "text", text => text.length, controller.signal);
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each([null, 42, { unrelated: true }])("handles an unreadable worker reply %j exactly once", async data => {
  const worker = fakeWorker();
  const local = vi.fn((text: string) => text.length);
  const task = runWorkerTask(() => worker as unknown as Worker, "text", local);
  worker.onmessage({ data });
  worker.onmessageerror();
  worker.onmessage({ data: { value: 80 } });
  await expect(task).resolves.toBe(4);
  expect(local).toHaveBeenCalledOnce();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("forwards an explicit worker failure without repeating the work locally", async () => {
  const worker = fakeWorker();
  const local = vi.fn();
  const task = runWorkerTask(() => worker as unknown as Worker, "text", local);
  worker.onmessage({ data: { error: "Comparison failed" } });
  await expect(task).rejects.toThrow("Comparison failed");
  expect(local).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("does not retry a completed job after a late abort or worker error", async () => {
  const worker = fakeWorker();
  const local = vi.fn();
  const controller = new AbortController();
  const task = runWorkerTask(() => worker as unknown as Worker, "text", local, controller.signal);
  worker.onmessage({ data: { value: 0 } });
  controller.abort();
  worker.onerror();
  await expect(task).resolves.toBe(0);
  expect(local).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledOnce();
});
