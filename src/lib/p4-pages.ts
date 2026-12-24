import type { P4ChangePage, P4Changelist, P4Revision } from "@/types/p4";

/** Preserve the server's scan cursor even when a filtered page has no new matches. */
export function mergeChangePage(current: P4Changelist[], page: P4ChangePage, before: number | null): P4ChangePage {
  const changes = appendUnique(before == null ? [] : current, page.changes, change => change.id);
  const cursor = page.scannedThrough;
  const hasMore = page.hasMore && cursor != null && cursor > 0 && (before == null || cursor < before);
  return { changes, hasMore, scannedThrough: cursor };
}

export function appendRevisions(current: P4Revision[], page: P4Revision[]) {
  return appendUnique(current, page, revision => revision.depotPath + "\0" + revision.rev);
}

function appendUnique<T>(current: T[], page: T[], key: (item: T) => string) {
  if (!page.length) return current;
  const seen = new Set(current.map(key));
  let result = current;
  for (const item of page) {
    const id = key(item);
    if (seen.has(id)) continue;
    seen.add(id);
    if (result === current) result = current.slice();
    result.push(item);
  }
  return result;
}
