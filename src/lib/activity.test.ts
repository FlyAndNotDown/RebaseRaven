import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "@/test/deferred";
import { activityApi, runAbortableActivity, withActivityReservation, withCancellableRead } from "./activity";

afterEach(() => { vi.restoreAllMocks(); });

it("reserves before dispatch and releases once after an accepted write", async () => {
  const close = vi.fn(async () => { throw new Error("Already closed"); });
  const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const write = vi.fn(async () => {
    expect(reserve).toHaveBeenCalledExactlyOnceWith("operation");
    expect(close).not.toHaveBeenCalled();
    return "accepted";
  });
  await expect(withActivityReservation("operation", write)).resolves.toBe("accepted");
  expect(write).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it("never dispatches a cancellable operation without a reservation", async () => {
  const failure = new Error("Reservation failed");
  const reserve = vi.spyOn(activityApi, "reserve").mockRejectedValue(failure);
  const run = vi.fn(async () => "complete");
  await expect(withActivityReservation("operation", run)).rejects.toBe(failure);
  expect(run).not.toHaveBeenCalled();
  await expect(withActivityReservation(null, run)).resolves.toBe("complete");
  expect(reserve).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledOnce();
});

it("cancels an active native read once and leaves completion to its owner", async () => {
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  const controller = new AbortController();
  const result = deferred<void>();
  const read = runAbortableActivity(controller.signal, "test-scan", () => result.promise);
  controller.abort();
  controller.abort();
  result.resolve();
  await read;
  expect(cancel).toHaveBeenCalledExactlyOnceWith("test-scan");
});

it("detaches the native cancellation listener after success or failure", async () => {
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  const controller = new AbortController();
  const run = (id: string, read: () => Promise<number>) => runAbortableActivity(controller.signal, id, read);
  await expect(run("first", async () => 3)).resolves.toBe(3);
  await expect(run("second", async () => { throw new Error("Failed"); })).rejects.toThrow("Failed");
  controller.abort();
  expect(cancel).not.toHaveBeenCalled();
});

it("does not allocate native resources when already cancelled", async () => {
  const reserve = vi.spyOn(activityApi, "reserve");
  const read = vi.fn(async () => 1);
  const controller = new AbortController();
  controller.abort();
  await expect(withCancellableRead(controller.signal, read)).rejects.toMatchObject({ name: "AbortError" });
  expect(reserve).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("releases a reservation cancelled before the native read starts", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => "unused");
  const close = vi.fn(async () => {});
  const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const pending = withCancellableRead(controller.signal, read);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(reserve).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});

it("preserves the native read error when releasing its reservation also fails", async () => {
  const error = new Error("Read failed");
  const close = vi.fn(async () => { throw new Error("Already closed"); });
  vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const pending = withCancellableRead(new AbortController().signal, async () => { throw error; });
  await expect(pending).rejects.toBe(error);
  expect(close).toHaveBeenCalledOnce();
});

it("honors cancellation while releasing the reservation", async () => {
  const controller = new AbortController();
  const close = vi.fn(async () => {
    controller.abort();
    throw new Error("Already closed");
  });
  vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const pending = withCancellableRead(controller.signal, async () => "stale");
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(close).toHaveBeenCalledOnce();
});

it("discards a read that resolves after native cancellation", async () => {
  const controller = new AbortController();
  const close = vi.fn(async () => {});
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const pending = withCancellableRead(controller.signal, async () => {
    controller.abort();
    return "stale";
  });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(reserve.mock.calls[0][0]);
  expect(close).toHaveBeenCalledOnce();
});

it("keeps the caller's cancellation reason when a native read rejects late", async () => {
  const controller = new AbortController();
  const reason = new Error("View replaced");
  const close = vi.fn(async () => {});
  vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  const pending = withCancellableRead(controller.signal, async () => {
    controller.abort(reason);
    throw new Error("Disconnected");
  });
  await expect(pending).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
