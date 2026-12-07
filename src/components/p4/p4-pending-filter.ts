import type { PendingFile } from "@/components/p4/p4-pending-files";
import type { PendingShelf } from "@/state/p4-session";
import type { P4Changelist } from "@/types/p4";

export interface PendingMatch {
  change: string;
  path: string;
  shelved: boolean;
}

/** One pending changelist as seen by the file search, with matched files only. */
export interface PendingSearchChange {
  change: P4Changelist;
  /** Matched opened files in their original order. */
  opened: PendingFile[];
  /** Matched shelved files in their original order; empty until the shelf loads. */
  shelved: PendingFile[];
  /** The change claims shelved content but its shelf detail has not loaded yet. */
  shelfPending: boolean;
  /** Show the shelved section while searching (it holds matches or is loading). */
  showShelf: boolean;
}

export interface PendingSearchView {
  /** False when the trimmed query is empty; the pane renders normally then. */
  active: boolean;
  /** Matching changelists in pending order; empty when not active. */
  changes: PendingSearchChange[];
  /** Matches in visual order: changelist by changelist, opened then shelved. */
  matches: PendingMatch[];
}

export function matchesDepotPath(path: string, query: string, matchCase: boolean) {
  if (matchCase) return path.includes(query);
  return path.toLowerCase().includes(query.toLowerCase());
}

export function searchPendingChanges(
  pending: P4Changelist[],
  shelves: Record<string, PendingShelf> | undefined,
  query: string,
  matchCase: boolean,
): PendingSearchView {
  const needle = query.trim();
  if (!needle) return { active: false, changes: [], matches: [] };
  const changes: PendingSearchChange[] = [];
  const matches: PendingMatch[] = [];
  for (const change of pending) {
    const opened = change.files.filter((file) => !file.shelved && matchesDepotPath(file.depotPath, needle, matchCase));
    const shelf = shelves?.[change.id];
    const shelved = shelf?.status === "ready"
      ? shelf.detail.files.filter((file) => matchesDepotPath(file.depotPath, needle, matchCase))
      : [];
    const shelfPending = change.shelved && shelf?.status !== "ready";
    if (opened.length === 0 && shelved.length === 0 && !shelfPending) continue;
    for (const file of opened) matches.push({ change: change.id, path: file.depotPath, shelved: false });
    for (const file of shelved) matches.push({ change: change.id, path: file.depotPath, shelved: true });
    changes.push({ change, opened, shelved, shelfPending, showShelf: shelved.length > 0 || shelfPending });
  }
  return { active: true, changes, matches };
}

/** Fixed row heights of the pending tree, used to approximate scroll targets. */
export const PENDING_ROW_HEIGHTS = {
  listPadding: 4,
  change: 28,
  stream: 28,
  file: 24,
  shelfHeader: 28,
  shelfLoading: 20,
} as const;

/**
 * Approximate scroll offset of a match inside the shared pending scroller.
 * Only meaningful while a search is active, when matched changelists render
 * fully expanded; the caller refines with scrollIntoView once the row renders.
 */
export function estimatePendingMatchOffset(view: PendingSearchView, target: PendingMatch) {
  const heights = PENDING_ROW_HEIGHTS;
  let offset = heights.listPadding;
  for (const entry of view.changes) {
    const { change } = entry;
    if (change.id === target.change) {
      offset += heights.change;
      if (change.stream) offset += heights.stream;
      if (!target.shelved) {
        const index = entry.opened.findIndex((file) => file.depotPath === target.path);
        return offset + Math.max(0, index) * heights.file;
      }
      offset += entry.opened.length * heights.file;
      if (entry.showShelf) {
        offset += heights.shelfHeader;
        if (entry.shelfPending) return offset;
        offset += change.shelvedStream ? heights.stream : 0;
        const index = entry.shelved.findIndex((file) => file.depotPath === target.path);
        return offset + Math.max(0, index) * heights.file;
      }
      return offset;
    }
    offset += heights.change;
    if (change.stream) offset += heights.stream;
    offset += entry.opened.length * heights.file;
    if (entry.showShelf) {
      offset += heights.shelfHeader;
      offset += entry.shelfPending ? heights.shelfLoading : (change.shelvedStream ? heights.stream : 0) + entry.shelved.length * heights.file;
    }
  }
  return offset;
}
