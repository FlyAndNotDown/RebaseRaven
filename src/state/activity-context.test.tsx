// @vitest-environment jsdom
import { listen } from "@tauri-apps/api/event";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { activityApi } from "@/lib/activity";
import { deferred } from "@/test/deferred";
import type { Activity } from "@/types/git";
import { ActivityProvider, useActivityActions, useTabActivities } from "./activity-context";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));

let actions: ReturnType<typeof useActivityActions>;
const published = vi.fn<(items: Activity[]) => void>();
function CurrentTab() {
  const value = useActivityActions();
  const items = useTabActivities("active");
  useLayoutEffect(() => { actions = value; published(items); });
  return null;
}
const current = () => published.mock.lastCall![0];
let root: Root;
beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<ActivityProvider initialOwner="active"><CurrentTab /></ActivityProvider>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("skips unrelated tabs, missing activities, duplicate patches and late progress frames", async () => {
  let front!: string, back!: string, flush!: () => void;
  vi.stubGlobal("requestAnimationFrame", (update: () => void) => { flush = update; return 1; });
  const send = vi.mocked(listen).mock.calls.find(([name]) => name === "activity-progress")![1];
  function progress(id: string, line: string) {
    send({ event: "activity-progress", id: 1, payload: { id, line } });
  }
  await act(async () => {
    front = actions.beginActivity("Fetch");
    back = actions.beginActivity("Clone", undefined, 10, "other");
  });
  published.mockClear();
  await act(async () => {
    actions.patchActivity(back, { progress: 60 });
    actions.patchActivity(front, { label: "Fetch" });
    actions.patchActivity("unknown", { progress: 1 });
    progress(back, "Done");
    flush();
  });
  expect(published).not.toHaveBeenCalled();
  await act(async () => {
    progress(front, "Receiving objects: 50%");
    progress(front, "Processing");
    flush();
  });
  expect(published).toHaveBeenCalledOnce();
  expect(current()).toMatchObject([{ id: front, detail: "Processing", progress: 50 }]);
  await act(async () => actions.patchActivity(front, { progress: undefined }));
  expect(current()[0].progress).toBeUndefined();
  await act(async () => actions.endActivity(front));
  published.mockClear();
  await act(async () => { progress(front, "Late"); flush(); });
  expect(published).not.toHaveBeenCalled();
});

it("serializes cancellation, allows retry after rejection and ignores a late refusal", async () => {
  const close = vi.fn(async () => {});
  vi.spyOn(activityApi, "reserve").mockResolvedValue({ close });
  const first = deferred<boolean>(), late = deferred<boolean>(), work = deferred<void>();
  const stop = vi.spyOn(activityApi, "cancel").mockReturnValueOnce(first.promise).mockReturnValueOnce(late.promise);
  let running!: Promise<void>;
  await act(async () => { running = actions.runActivity("Fetch", undefined, () => work.promise, true); });
  const id = current()[0].id;
  await act(async () => { void actions.cancelActivity(id); void actions.cancelActivity(id); });
  expect(stop).toHaveBeenCalledExactlyOnceWith(id);
  expect(current()[0].cancelling).toBe(true);
  await act(async () => first.resolve(false));
  expect(current()[0].cancelling).toBe(false);
  await act(async () => { void actions.cancelActivity(id); });
  expect(stop).toHaveBeenCalledTimes(2);
  await act(async () => { work.resolve(); await running; late.resolve(false); });
  expect(toast.warning).toHaveBeenCalledOnce();
  expect(current()).toEqual([]);
  expect(close).toHaveBeenCalledOnce();
});
