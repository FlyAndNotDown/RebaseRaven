import { vi } from "vitest";

// For DOM tests that mount resizable controls without simulating layout.
export function stubResizeObserver() {
  vi.stubGlobal("ResizeObserver", class implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
}
