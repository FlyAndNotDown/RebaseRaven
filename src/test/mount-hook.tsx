import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";

/** Capture committed hook values without mounting the surrounding application. */
export async function mountHook<T>(useValue: () => T, capture: (value: T) => void) {
  function Probe() {
    const value = useValue();
    useLayoutEffect(() => { capture(value); });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  return async () => { await act(async () => root.unmount()); };
}
