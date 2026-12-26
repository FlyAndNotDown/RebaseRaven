import { afterEach, expect, it, vi } from "vitest";
import { addScanFolders, abortableScan, withP4Read } from "./p4-workspace-scan";
import { activityApi } from "./activity";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("folds Windows scopes by path component and preserves sibling names", () => {
  vi.stubGlobal("navigator", {userAgent: "Windows"});
  const root = "W:\\project";
  const folders = addScanFolders(root, ["W:\\project\\Art\\models"], ["w:/PROJECT/art", "W:\\project\\Artist"]);
  expect(folders).toEqual(["w:/PROJECT/art", "W:\\project\\Artist"]);
  expect(addScanFolders(root, [], ["W:\\project-other", "W:\\project\\art"])).toBeNull();
  expect(addScanFolders(root, [], ["w:/project/../outside"])).toBeNull();
});

it("stops a native scan once when closing the scan dialog", async () => {
  vi.useFakeTimers();
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  const controller = new AbortController();
  let finish!: () => void;
  const read = abortableScan(controller.signal, "test-scan", () => new Promise<void>(resolve => {finish = resolve;}));
  controller.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(cancel.mock.calls).toEqual([["test-scan"]]);
  finish();
  await read;
  await vi.advanceTimersByTimeAsync(250);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("releases a reservation cancelled before the native read starts", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => "unused");
  const close = vi.fn(async () => {});
  const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const pending = withP4Read(controller.signal, read);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(reserve).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});

it("discards a read that resolves after native cancellation", async () => {
  const controller = new AbortController();
  const close = vi.fn(async () => {});
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  const reserve = vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const pending = withP4Read(controller.signal, async () => {
    controller.abort();
    return "stale";
  });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(reserve.mock.calls[0][0]);
  expect(close).toHaveBeenCalledOnce();
});
