import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { afterEach, expect, it, vi } from "vitest";
import { subscribeNativeEvent } from "./native-events";
import { reportError } from "./repository-error";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("./repository-error", () => ({ reportError: vi.fn() }));

afterEach(() => { vi.resetAllMocks(); });

it("stops delivery before registration resolves and releases the listener exactly once", async () => {
  const remove = vi.fn(async () => { throw new Error("Window closed"); });
  let finish!: (remove: UnlistenFn) => void;
  vi.mocked(listen).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const receive = vi.fn();
  const stop = subscribeNativeEvent("test-event", receive);
  const send = vi.mocked(listen).mock.calls[0][1];
  send({ id: 1, event: "test-event", payload: "current" });
  stop();
  stop();
  send({ id: 1, event: "test-event", payload: "stale" });
  expect(receive).toHaveBeenCalledExactlyOnceWith("current");
  expect(remove).not.toHaveBeenCalled();
  finish(remove);
  await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
  expect(reportError).not.toHaveBeenCalled();
});

it("reports only registration failures for live subscriptions", async () => {
  vi.mocked(listen).mockRejectedValueOnce(new Error("Stale")).mockRejectedValueOnce(new Error("Active"));
  subscribeNativeEvent("first", vi.fn())();
  const stop = subscribeNativeEvent("second", vi.fn());
  await vi.waitFor(() => expect(reportError).toHaveBeenCalledExactlyOnceWith(new Error("Active")));
  stop();
});
