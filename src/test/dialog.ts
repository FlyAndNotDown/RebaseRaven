import { act } from "react";

// Nested dialogs are portalled outside the root and hide their parent.
export function dialog() {
  const element = document.querySelector<HTMLElement>('[role="dialog"][data-state="open"]:not([aria-hidden="true"])');
  if (!element) throw new Error("Missing open dialog");
  return element;
}

export function button(label: string) {
  const item = [...dialog().querySelectorAll("button")].find(
    item => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  );
  if (!item) throw new Error(`Missing button: ${label}`);
  return item;
}

export async function click(label: string) {
  await act(async () => button(label).click());
}

export function field(id: string) {
  const element = dialog().querySelector<HTMLInputElement>(`input[id="${id}"]`);
  if (!element) throw new Error(`Missing input: ${id}`);
  return element;
}

export async function input(id: string, value: string) {
  const element = field(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
