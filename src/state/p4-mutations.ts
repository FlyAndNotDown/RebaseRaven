/** A synchronous lease prevents duplicate clicks before React renders the busy state. */
export function acquireP4Mutation(owners: Set<string>, owner: string, publish?: (snapshot: ReadonlySet<string>) => void): (() => void) | null {
  if (owners.has(owner)) return null;
  owners.add(owner);
  publish?.(new Set(owners));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owners.delete(owner);
    publish?.(new Set(owners));
  };
}

/** Reconnecting an inactive owner must leave the current workspace usable. */
export function invalidateP4Session<T>(sessions: Map<string, T>, owner: string, active: string, reconnect: () => void) {
  sessions.delete(owner);
  if (owner === active) reconnect();
}

export type PendingDragFile = { change: string; path: string; shelved: boolean };

/** Highlight only destinations the command can use. Avoid allocating path lists on pointer moves. */
export function filePlacement(files: readonly PendingDragFile[] | null, target: string, shelf: boolean) {
  if (!files?.length || (shelf && target === "default")) return null;
  const shelved = files[0].shelved;
  if (files.some(file => file.shelved !== shelved)) return null;
  if (shelved === shelf && files.every(file => file.change === target)) return null;
  if (shelved) return shelf ? "reshelve" : "restore";
  return shelf ? "shelve" : "move";
}
