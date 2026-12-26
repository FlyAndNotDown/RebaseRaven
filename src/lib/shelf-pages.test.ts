import { expect, it, vi } from "vitest";
import type { P4Changelist } from "@/types/p4";
import { ShelfPages } from "./shelf-pages";

function batch() {
  const changes = Array.from({ length: 120 }, (_, index) => ({ id: String(200 - index) } as P4Changelist));
  return { changes, hasMore: false, scannedThrough: 81 };
}

it("does not dispatch a cancelled page or consume its cached continuation", async () => {
  const pages = new ShelfPages();
  const read = vi.fn(async () => batch());
  const cancelled = AbortSignal.abort();
  await expect(pages.next(201, read, cancelled, false)).rejects.toMatchObject({ name: "AbortError" });
  expect(read).not.toHaveBeenCalled();
  const { signal } = new AbortController();
  await pages.next(201, read, signal, false);
  await expect(pages.next(151, read, cancelled, false)).rejects.toMatchObject({ name: "AbortError" });
  const next = await pages.next(151, read, signal, false);
  expect(next.changes[0].id).toBe("150");
  expect(read).toHaveBeenCalledOnce();
});

it("keeps the latest unread batch when a cancelled scan finishes late", async () => {
  const pages = new ShelfPages();
  const old = new AbortController();
  let finish!: (value: ReturnType<typeof batch>) => void;
  const pending = pages.next(201, () => new Promise(resolve => { finish = resolve; }), old.signal, false);
  old.abort();
  const read = vi.fn(async () => batch());
  const { signal } = new AbortController();
  await pages.next(201, read, signal, false);
  finish({ ...batch(), changes: [] });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect((await pages.next(151, read, signal, false)).changes[0].id).toBe("150");
  expect(read).toHaveBeenCalledOnce();
});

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
