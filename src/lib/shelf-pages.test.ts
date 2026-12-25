import { expect, it, vi } from "vitest";
import type { P4Changelist } from "@/types/p4";
import { ShelfPages } from "./shelf-pages";

function batch() {
  const changes = Array.from({ length: 120 }, (_, index) => ({ id: String(200 - index) } as P4Changelist));
  return { changes, hasMore: false, scannedThrough: 81 };
}

it("reuses a batch without changing the 50-row cursor or losing the last partial page", async () => {
  const pages = new ShelfPages();
  const read = vi.fn(async () => batch());
  const { signal } = new AbortController();
  const first = await pages.next(201, read, signal, false);
  const second = await pages.next(first.scannedThrough, read, signal, false);
  const last = await pages.next(second.scannedThrough, read, signal, false);
  expect(read).toHaveBeenCalledOnce();
  expect([first, second, last].map(page => page.scannedThrough)).toEqual([151, 101, 81]);
  expect([first, second, last].map(page => page.hasMore)).toEqual([true, true, false]);
  expect([...first.changes, ...second.changes, ...last.changes]).toEqual(batch().changes);
});

it("expires unread rows and lets filters consume all remaining cached matches", async () => {
  vi.useFakeTimers();
  try {
    const pages = new ShelfPages();
    const read = vi.fn(async () => batch());
    const { signal } = new AbortController();
    await pages.next(201, read, signal, false);
    vi.advanceTimersByTime(61_000);
    await pages.next(151, read, signal, false);
    const matches = await pages.next(151, read, signal, true);
    expect(matches.changes).toHaveLength(70);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
