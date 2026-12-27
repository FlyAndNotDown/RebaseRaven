// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference, t } from "@/i18n";
import type { HttpProxy } from "@/lib/network";
import { deferred } from "@/test/deferred";
import { fillText, pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { NetworkSettings } from "./network-settings";
import { TooltipProvider } from "./ui/tooltip";

const saved: HttpProxy = { mode: "manual", url: "https://proxy.example.invalid/" };
const save = vi.fn<(value: HttpProxy) => Promise<boolean>>();
let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  save.mockReset().mockResolvedValue(true);
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render(saved);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function render(value: HttpProxy) {
  return act(async () => root.render(
    <TooltipProvider><NetworkSettings value={value} onSave={save} /></TooltipProvider>,
  ));
}
const input = () => host.querySelector("input")!;
const apply = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const status = () => host.querySelector('[role="status"]')!.textContent;

it("localizes an existing validation error and preserves the unsaved address", async () => {
  expect(apply().disabled).toBe(true);
  await fillText(input(), "example.invalid");
  await act(async () => apply().click());
  expect(save).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input());
  expect(input().getAttribute("aria-invalid")).toBe("true");
  const initial = status();
  expect(initial).toBe(t("validation.proxy.protocol"));
  await act(async () => setLanguagePreference("zh-CN"));
  expect(status()).toBe(t("validation.proxy.protocol"));
  expect(status()).not.toBe(initial);
  await render({ mode: "system", url: "" });
  expect(input().value).toBe("example.invalid");
});

it.each(["reject", "refuse"])("keeps a failed save for retry and translates its feedback (%s)", async mode => {
  if (mode === "reject") save.mockRejectedValueOnce(new Error("Unavailable"));
  else save.mockResolvedValueOnce(false);
  await fillText(input(), "https://other.example.invalid");
  await act(async () => apply().click());
  expect(apply().disabled).toBe(false);
  expect(input().value).toBe("https://other.example.invalid");
  expect(status()).toContain("Could not save");
  await act(async () => setLanguagePreference("zh-CN"));
  expect(status()).toBe(t("desktop.networkSettings.could_not_save_the_proxy_your_entries_are"));
  await act(async () => apply().click());
  expect(save).toHaveBeenCalledTimes(2);
  expect(status()).toBe(t("desktop.networkSettings.proxy_saved"));
  expect(input().value).toBe("https://other.example.invalid/");
  expect(apply().disabled).toBe(true);
});

it("submits one canonical address and ignores delayed copies of the old preference", async () => {
  const pending = deferred<boolean>();
  save.mockReturnValueOnce(pending.promise);
  await fillText(input(), "https://PROXY.example.invalid:8080");
  await act(async () => { apply().click(); apply().click(); });
  const next: HttpProxy = { mode: "manual", url: "https://proxy.example.invalid:8080/" };
  expect(save).toHaveBeenCalledExactlyOnceWith(next);
  expect(input().disabled).toBe(true);
  expect(apply().getAttribute("aria-busy")).toBe("true");
  await act(async () => pending.resolve(true));
  await render({ ...saved });
  expect(input().value).toBe(next.url);
  expect(apply().disabled).toBe(true);
  await fillText(input(), "https://draft.example.invalid/");
  await render(next);
  expect(input().value).toBe("https://draft.example.invalid/");
  expect(status()).toBe("");
});

it("clears the manual address when saving direct mode", async () => {
  await pressKey(host.querySelector('button[aria-haspopup="menu"]')!, "Enter");
  const direct = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent === "No proxy")!;
  await act(async () => direct.click());
  expect(input()).toBeNull();
  await act(async () => apply().click());
  expect(save).toHaveBeenCalledExactlyOnceWith({ mode: "none", url: "" });
});
