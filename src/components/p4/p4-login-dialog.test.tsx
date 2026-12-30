// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { fillText } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { P4LoginDialog } from "./p4-login-dialog";

let root: Root;
const finish = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  stubResizeObserver();
  finish.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

function show(id: number, client = "example", port = "example.invalid:1666", user = "") {
  return act(async () => root.render(
    <TooltipProvider><P4LoginDialog id={id} client={client} user={user} port={port} open finish={finish} /></TooltipProvider>,
  ));
}
const input = () => document.querySelector<HTMLInputElement>("#p4-password")!;
const submit = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const remember = () => document.querySelector<HTMLButtonElement>('[role="checkbox"]')!;

it("only remembers an explicit choice for the current SSL login", async () => {
  await show(1, "sample", "ssl:server.example.com:1666", "alice");
  expect(remember().getAttribute("aria-checked")).toBe("false");
  expect(document.body.textContent).toContain("alice @ ssl:server.example.com:1666");
  await fillText(input(), " sample ");
  await act(async () => remember().click());
  await act(async () => submit().click());
  expect(finish).toHaveBeenCalledExactlyOnceWith(" sample ", true);
  await show(2, "sample", "server.example.com:1666", "alice");
  expect(remember().disabled).toBe(true);
  expect(remember().getAttribute("aria-checked")).toBe("false");
});

it("does not carry an answer or the submitting state into a replacement prompt", async () => {
  await show(1);
  expect(input().type).toBe("password");
  expect(submit().disabled).toBe(true);
  await fillText(input(), "sample");
  await show(1);
  expect(input().value).toBe("sample");
  await act(async () => submit().click());
  expect(finish).toHaveBeenCalledExactlyOnceWith("sample", false);
  expect(submit().disabled).toBe(true);
  await show(2);
  expect(input().value).toBe("");
  await fillText(input(), "second");
  expect(submit().disabled).toBe(false);
  await show(3, "other");
  expect(input().value).toBe("");
  expect(document.body.textContent).toContain("other @ example.invalid:1666");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-slot=dialog-footer] button[type="button"]')!.click());
  expect(finish.mock.calls).toEqual([["sample", false], [null]]);
});
