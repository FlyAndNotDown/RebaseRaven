import type { P4ChangePage, P4Changelist } from "@/types/p4";

/** Preserve the server's scan cursor even when a filtered page has no new matches. */
export function mergeChangePage(current: P4Changelist[], page: P4ChangePage, before: number | null): P4ChangePage {
  const changes = before == null ? [] : current.slice();
  const seen = new Set(changes.map(change => change.id));
  for (const change of page.changes) {
    if (seen.has(change.id)) continue;
    seen.add(change.id);
    changes.push(change);
  }
  const cursor = page.scannedThrough;
  const hasMore = page.hasMore && cursor != null && cursor > 0 && (before == null || cursor < before);
  return { changes, hasMore, scannedThrough: cursor };
}
