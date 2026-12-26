import { act } from "react";

// Use the native setter so React observes the same value change as a user edit.
export function dispatchText(field: HTMLElement, value: string) {
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
    throw new Error("Expected an input or textarea");
  }
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function fillText(field: HTMLElement, value: string) {
  await act(async () => dispatchText(field, value));
}

export async function pressKey(target: EventTarget, key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}
