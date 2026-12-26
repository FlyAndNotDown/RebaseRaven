/** Observe one press until release. A null release means the gesture was interrupted. */
export function trackPointer(
  pointerId: number,
  onMove: (event: PointerEvent) => void,
  onEnd: (release: PointerEvent | null) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const options = { capture: true, signal };
  const stop = () => controller.abort();
  function finish(release: PointerEvent | null) {
    stop();
    onEnd(release);
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerId !== pointerId) return;
    // The mouse may have been released outside the window.
    if (event.pointerType === "mouse" && !(event.buttons & 1)) finish(null);
    else onMove(event);
  }, options);
  window.addEventListener("pointerup", event => {
    if (event.pointerId === pointerId) finish(event);
  }, options);
  window.addEventListener("pointercancel", event => {
    if (event.pointerId === pointerId) finish(null);
  }, options);
  window.addEventListener("blur", () => finish(null), { signal });
  return stop;
}
