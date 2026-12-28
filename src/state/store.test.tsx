// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createStore, usePublishedStore, useStorePick } from "./store";

it("tracks the selected fields even when switching between two unset fields", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const store = createStore({ left: undefined as number | undefined, right: undefined as number | undefined });
  const renders: object[] = [];
  function Subscriber({ field }: { field: "left" | "right" }) {
    const value = useStorePick(store, [field]);
    useLayoutEffect(() => { renders.push(value); });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(() => root.render(<Subscriber field="left" />));
    await act(() => root.render(<Subscriber field="right" />));
    await act(() => store.set({ left: 1, right: undefined }));
    await act(() => store.set({ left: 1, right: 2 }));
    expect(renders).toStrictEqual([{ left: undefined }, { right: undefined }, { right: 2 }]);
  } finally {
    await act(() => root.unmount());
  }
});

it("publishes one complete snapshot only when a field changes", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const updates: object[] = [];
  function Provider({ active }: { active: string }) {
    const store = usePublishedStore({ active, path: "/" + active });
    useLayoutEffect(() => store.subscribe(() => updates.push(store.get())), [store]);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    for (const active of ["one", "one", "two", "two"]) {
      await act(() => root.render(<Provider active={active} />));
    }
    expect(updates).toEqual([{ active: "two", path: "/two" }]);
  } finally {
    await act(() => root.unmount());
  }
});
