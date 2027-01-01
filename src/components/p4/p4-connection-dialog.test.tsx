// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { deferred } from "@/test/deferred";
import { fillText } from "@/test/input";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { P4Connection } from "@/types/p4";
import { P4ConnectionDialog } from "./p4-connection-dialog";

const api = vi.hoisted(() => ({
  connectionOpen: true, busy: false, saveConnection: vi.fn(), setConnectionOpen: vi.fn(),
}));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => api }));
const connection: P4Connection = {
  root: "/example", client: "sample", port: "example.invalid:1666", user: "example",
  stream: null, charset: "", server: "",
};

let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.resetAllMocks();
  api.connectionOpen = true;
  api.busy = false;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

async function show(current = connection) {
  await act(async () => root.render(<TooltipProvider><P4ConnectionDialog connection={current} /></TooltipProvider>));
}
const field = (name: string) => document.querySelector<HTMLInputElement>(`#edit-p4-${name}`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === text)!;

it.each(["close", "unmount"])("cancels pending caret corrections on %s", async (action) => {
  vi.useFakeTimers();
  await show();
  const input = field("port");
  input.select();
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(input.selectionStart).toBe(input.value.length);

  if (action === "close") {
    api.connectionOpen = false;
    await show();
  } else {
    await act(async () => root.render(null));
  }
  // Let the dialog finish its focus restoration before the delayed correction would run.
  await act(async () => vi.advanceTimersToNextFrame());
  expect(vi.getTimerCount()).toBe(0);
});

it("trims connection fields, preserves the optional input verbatim and submits just once", async () => {
  const pending = deferred<void>();
  api.saveConnection.mockReturnValueOnce(pending.promise);
  await show();
  expect(document.activeElement).toBe(field("port"));
  expect(field("password").type).toBe("password");
  for (const name of ["user", "client", "port"]) {
    await fillText(field(name), "  ");
    expect(button("Save").disabled).toBe(true);
    await fillText(field(name), `  ${name}  `);
  }
  await fillText(field("password"), "  sample  ");
  await act(async () => {
    button("Save").click();
    button("Save").click();
    button("Cancel").click();
  });
  expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith({
    port: "port", user: "user", password: "  sample  ", client: "client", charset: "",
  }, false);
  expect(api.setConnectionOpen).not.toHaveBeenCalled();
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => pending.resolve());
  expect(api.setConnectionOpen).toHaveBeenCalledExactlyOnceWith(false);
});

it("keeps a rejected edit for retry, then starts with a clean form after closing", async () => {
  api.saveConnection.mockRejectedValueOnce(new Error("Unavailable"));
  await show();
  await fillText(field("user"), "draft");
  await fillText(field("password"), "sample");
  await act(async () => button("Save").click());
  expect(api.setConnectionOpen).not.toHaveBeenCalled();
  expect(field("user").value).toBe("draft");
  expect(button("Save").disabled).toBe(false);
  await act(async () => button("Cancel").click());
  expect(api.setConnectionOpen).toHaveBeenCalledWith(false);
  api.connectionOpen = false;
  await show();
  api.connectionOpen = true;
  await show({ ...connection, user: "next", stream: "//example/main", charset: "utf16" });
  expect(document.body.textContent).toContain("//example/main");
  expect(button("utf16")).toBeDefined();
  expect(field("user").value).toBe("next");
  expect(field("password").value).toBe("");
});

it("cannot dismiss the new session from an old save", async () => {
  const pending = deferred<void>();
  api.saveConnection.mockReturnValueOnce(pending.promise);
  await show();
  await act(async () => button("Save").click());
  await act(async () => root.render(null));
  api.busy = true;
  await show({ ...connection });
  expect(button("Save").disabled).toBe(true);
  await act(async () => pending.resolve());
  expect(api.setConnectionOpen).not.toHaveBeenCalled();
});
