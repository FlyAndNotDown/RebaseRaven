// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { fillText } from "@/test/input";
import { P4LoginDialog } from "./p4-login-dialog";

let root: Root;
const finish = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  finish.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); });

function show(id: number, client = "example") {
  return act(async () => root.render(
    <P4LoginDialog id={id} client={client} port="example.invalid:1666" open finish={finish} />,
  ));
}
const input = () => document.querySelector<HTMLInputElement>("#p4-password")!;
const submit = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;

it("does not carry an answer or the submitting state into a replacement prompt", async () => {
  await show(1);
  expect(input().type).toBe("password");
  expect(submit().disabled).toBe(true);
  await fillText(input(), "sample");
  await show(1);
  expect(input().value).toBe("sample");
  await act(async () => submit().click());
  expect(finish).toHaveBeenCalledExactlyOnceWith("sample");
  expect(submit().disabled).toBe(true);
  await show(2);
  expect(input().value).toBe("");
  await fillText(input(), "second");
  expect(submit().disabled).toBe(false);
  await show(3, "other");
  expect(input().value).toBe("");
  expect(document.body.textContent).toContain("other @ example.invalid:1666");
  await act(async () => document.querySelector<HTMLButtonElement>('form button[type="button"]')!.click());
  expect(finish.mock.calls).toEqual([["sample"], [null]]);
});
