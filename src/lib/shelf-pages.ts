import type { P4ChangePage } from "@/types/p4";

const PAGE_SIZE = 50;
const MAX_AGE_MS = 60_000;

/** One browser and filter pair own at most one unread batch. */
export class ShelfPages {
  private unread?: { before: number; expires: number; page: P4ChangePage };

  async next(
    before: number | null,
    read: () => Promise<P4ChangePage>,
    signal: AbortSignal,
    filtering: boolean,
  ): Promise<P4ChangePage> {
    signal.throwIfAborted();
    const cached = this.unread;
    const now = Date.now();
    const hit = cached && cached.before === before && cached.expires > now ? cached : null;
    const page = hit?.page ?? await read();
    signal.throwIfAborted();
    this.unread = undefined;
    // A keyword filter should see the whole batch, including sparse matches.
    if (filtering || page.changes.length <= PAGE_SIZE) return page;
    const changes = page.changes.slice(0, PAGE_SIZE);
    const cursor = Number(changes[PAGE_SIZE - 1].id);
    this.unread = {
      before: cursor,
      expires: hit?.expires ?? now + MAX_AGE_MS,
      page: { ...page, changes: page.changes.slice(PAGE_SIZE) },
    };
    return { changes, scannedThrough: cursor, hasMore: true };
  }
}
