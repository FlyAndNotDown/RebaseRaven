// @vitest-environment jsdom
import { listen } from "@tauri-apps/api/event";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { activityApi } from "@/lib/activity";
import { gitApi } from "@/lib/git";
import { ActivityProvider, useActivityActions } from "@/state/activity-context";
import { click, dialog } from "@/test/dialog";
import { fillText, pressKey } from "@/test/input";
import { AskpassDialog } from "./askpass-dialog";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/git", () => ({ gitApi: { answerAskpass: vi.fn(async () => {}) } }));
vi.mock("@/lib/activity", () => ({ activityApi: { cancel: vi.fn(async () => true) } }));

let root: Root;
let actions: ReturnType<typeof useActivityActions>;
function Capture() {
  const value = useActivityActions();
  useLayoutEffect(() => { actions = value; });
  return null;
}
beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(
    <ActivityProvider initialOwner="first"><Capture /><AskpassDialog /></ActivityProvider>,
  ));
});
afterEach(async () => { await act(async () => root.unmount()); });

function prompt(id: number, prompt: string, activityId: string | null = null) {
  const send = vi.mocked(listen).mock.calls.find(([name]) => name === "askpass-prompt")![1];
  send({ id, event: "askpass-prompt", payload: { id, prompt, activityId } });
}
const field = () => dialog().querySelector("input")!;

it("keeps pending input across progress, clears the next answer, and drops expired prompts", async () => {
  let owner!: string;
  await act(async () => {
    owner = actions.beginActivity("Fetch");
    prompt(1, "Username", owner);
    prompt(2, "Passphrase", owner);
    prompt(3, "Password", "finished");
  });
  expect(gitApi.answerAskpass).toHaveBeenCalledExactlyOnceWith(3, null);
  expect(field().type).toBe("text");
  await fillText(field(), "example");
  await act(async () => actions.patchActivity(owner, { label: "Fetching", progress: 30 }));
  expect(dialog().textContent).toContain("Fetching");
  expect(field().value).toBe("example");
  await click("Continue");
  expect(field().type).toBe("password");
  expect(field().value).toBe("");
  await act(async () => actions.endActivity(owner));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(vi.mocked(gitApi.answerAskpass).mock.calls).toEqual([[3, null], [1, "example"], [2, null]]);
  expect(activityApi.cancel).not.toHaveBeenCalled();
});

it("cancels only the originating operation and preserves a separate confirmation", async () => {
  let owner!: string;
  await act(async () => {
    owner = actions.beginActivity("Clone");
    prompt(1, "PIN", owner);
    prompt(2, "Password", owner);
    prompt(3, "Confirm connection (yes/no/[fingerprint])?");
  });
  expect(field().type).toBe("password");
  await pressKey(field(), "Escape");
  expect(activityApi.cancel).toHaveBeenCalledExactlyOnceWith(owner);
  expect(dialog().querySelector("input")).toBeNull();
  await click("No");
  expect(vi.mocked(gitApi.answerAskpass).mock.calls).toEqual([[1, null], [2, null], [3, "no"]]);
});

it("handles unowned prompts and releases the last waiter on unmount", async () => {
  await act(async () => {
    prompt(1, "Confirm (yes/no)?");
    prompt(2, "Username");
    prompt(3, "Password");
  });
  await click("Yes");
  await click("Cancel");
  await act(async () => root.render(null));
  expect(vi.mocked(gitApi.answerAskpass).mock.calls).toEqual([[1, "yes"], [2, null], [3, null]]);
  expect(activityApi.cancel).not.toHaveBeenCalled();
});
