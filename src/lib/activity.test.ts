import { afterEach, expect, it, vi } from "vitest";
import { activityApi, withActivityReservation } from "./activity";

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
