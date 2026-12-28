import type { P4Changelist, P4Connection, P4File, P4OpenedDiff } from "@/types/p4";
import { sameRepoPath } from "@/lib/format";

export type P4View = "pending" | "submitted" | "workspace" | "shelves";

export function canDeletePendingChange(change: P4Changelist | undefined) {
  return !!change && change.id !== "default" && !change.shelved && !change.stream &&
    !change.shelvedStream && change.files.length === 0;
}

export interface P4ResolveRequest {
  id: number;
  change: string;
  path: string;
}

export type PendingShelf =
  | { status: "loading" }
  | { status: "ready"; detail: P4Changelist }
  | { status: "error"; message: string };

export interface P4Session {
  tabId: string;
  connection: P4Connection;
  pending: P4Changelist[];
  filesEpoch?: number;
  changedFiles?: string[];
  pendingEnriching?: boolean;
  pendingRefreshedAt?: number;
  pendingShelves?: Record<string, PendingShelf>;
  selectedChange: string;
  selectedFile: string | null;
  selectedShelved: boolean;
  description: string;
  diff: P4OpenedDiff | null;
  diffFor: string;
  diffError?: string;
  submitted: P4Changelist[];
  submittedHasMore: boolean;
  selectedSubmitted: string | null;
  submittedError?: string | null;
  submittedDetail: P4Changelist | null;
  submittedCursor: number | null;
  submittedUser: string;
  submittedClient: string;
  view: P4View;
  resolveRequest?: P4ResolveRequest | null;
}

/** Operation results select only their own target; unrelated conflicts stay untouched. */
export function showP4OperationResult(current: P4Session, target: string, changeId: string, resolveId: number): P4Session {
  const change = current.pending.find((item) => item.id === changeId);
  if (!change) return { ...current, view: "pending", resolveRequest: null };
  const file = change.files.find((item) => !item.shelved && sameRepoPath(item.localPath, target));
  const shown = file ? { path: file.depotPath, shelved: false } : shownFile(change.files);
  return {
    ...current,
    view: "pending",
    selectedChange: changeId,
    selectedFile: shown.path,
    selectedShelved: shown.shelved,
    description: current.selectedChange === changeId ? current.description : change.description,
    diff: null,
    diffFor: "", diffError: undefined,
    resolveRequest: file?.status === "conflict" ? { id: resolveId, change: changeId, path: file.depotPath } : null,
  };
}

export function sameP4Connection(left: P4Connection, right: P4Connection) {
  return sameRepoPath(left.root, right.root) && left.port === right.port && left.user === right.user &&
    left.client === right.client && left.charset === right.charset && left.stream === right.stream;
}

export function usableP4Session(session: P4Session | null, tabId: string, loading: boolean, error: string | null) {
  return !loading && !error && session?.tabId === tabId ? session : null;
}

export function updateP4Session(
  sessions: Map<string, P4Session>,
  tabId: string,
  update: (current: P4Session) => P4Session,
) {
  const current = sessions.get(tabId);
  if (!current) return null;
  const next = update(current);
  sessions.set(tabId, next);
  return next;
}

export function pendingChangeDescription(current: Pick<P4Session, "pending" | "selectedChange" | "description">, changeId: string) {
  return current.selectedChange === changeId
    ? current.description
    : current.pending.find((change) => change.id === changeId)?.description ?? "";
}

/** A saved modal draft belongs to its target, even if selection changed while saving. */
export function savePendingDescription(
  current: P4Session,
  changeId: string,
  description: string,
  descriptionAtStart: string,
): P4Session {
  return {
    ...current,
    pending: current.pending.map((change) => change.id === changeId ? { ...change, description } : change),
    description: current.selectedChange === changeId && current.description === descriptionAtStart
      ? description
      : current.description,
  };
}

function pendingSortKey(file: P4File) {
  const path = file.depotPath.toLowerCase();
  return `${path.slice(path.lastIndexOf("/") + 1)}\0${path}`;
}

function sortedFiles(files: P4File[]) {
  return files.map(file => ({ file, key: pendingSortKey(file) }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

// Native pending lists are sorted by lowercase file name, then depot path. Keep existing
// rows first on ties, including shelves that share a path with an opened file.
function mergePendingFiles(original: P4File[], paths: Set<string>, added: P4File[]) {
  const updates = sortedFiles(added);
  const files: P4File[] = [];
  let index = 0;
  let previous = "";
  let sorted = true;
  for (const file of original) {
    if (!file.shelved && paths.has(file.depotPath)) {
      if (file.action.startsWith("move/")) return null;
      continue;
    }
    if (!sorted) continue;
    const key = pendingSortKey(file);
    if (key < previous) { sorted = false; continue; }
    while (index < updates.length && updates[index].key < key) files.push(updates[index++].file);
    files.push(file);
    previous = key;
  }
  // Rust and JavaScript may order Unicode paths differently.
  if (!sorted) {
    const kept = original.filter(row => row.shelved || !paths.has(row.depotPath));
    return sortedFiles(kept.concat(added)).map(entry => entry.file);
  }
  while (index < updates.length) files.push(updates[index++].file);
  return files;
}

/** Apply authoritative rows for exact paths. Move pairs and new changelists need a full read. */
export function mergeOpenedFiles(pending: P4Changelist[], paths: Set<string>, rows: { change: string; file: P4File }[]) {
  const replacements = new Map<string, P4File[]>();
  const ids = new Set(pending.map(change => change.id));
  const seen = new Set<string>();
  for (const { change, file } of rows) {
    if (!ids.has(change) || !paths.has(file.depotPath) || file.shelved || file.action.startsWith("move/")) return null;
    if (seen.has(file.depotPath)) return null;
    seen.add(file.depotPath);
    const group = replacements.get(change) ?? [];
    group.push(file);
    replacements.set(change, group);
  }
  const result: P4Changelist[] = [];
  for (const change of pending) {
    const added = replacements.get(change.id);
    if (!added && !change.files.some(file => !file.shelved && paths.has(file.depotPath))) {
      result.push(change);
      continue;
    }
    const files = mergePendingFiles(change.files, paths, added ?? []);
    if (!files) return null;
    result.push({ ...change, files });
  }
  return result;
}

export function refreshPendingSession(
  current: P4Session,
  pending: P4Changelist[],
  selectId?: string,
  selectionAtStart = current.selectedChange,
  enriching = false,
): P4Session {
  if (enriching && current.pending.length > 0) {
    const previous = new Map(current.pending.map(change => [change.id, change]));
    pending = pending.map(change => {
      const prior = previous.get(change.id);
      if (!prior?.files.length) return change;
      const files = new Map(prior.files.map(file => [file.depotPath, file]));
      return {
        ...change,
        files: change.files.map(file => {
          const existing = files.get(file.depotPath);
          return existing && existing.rev === file.rev && existing.action === file.action
            ? { ...file, localPath: existing.localPath || file.localPath, status: existing.status, detail: existing.detail }
            : file;
        }),
      };
    });
  }
  const preferred = current.selectedChange === selectionAtStart ? selectId : undefined;
  const selected = preferred && pending.some((change) => change.id === preferred)
    ? preferred
    : pending.some((change) => change.id === current.selectedChange)
      ? current.selectedChange
      : defaultChange(pending);
  const change = pending.find((item) => item.id === selected);
  const preferredFile = { path: current.selectedFile, shelved: current.selectedShelved };
  const keepShelf = selected === current.selectedChange && change?.shelved && preferredFile.shelved && preferredFile.path;
  const shown = keepShelf ? preferredFile : shownFile(change?.files ?? [], preferredFile);
  const previousDescription = current.pending.find((item) => item.id === current.selectedChange)?.description ?? "";
  const edited = current.description !== previousDescription;
  const sameSelection = selected === current.selectedChange &&
    shown.path === current.selectedFile && shown.shelved === current.selectedShelved;
  return {
    ...current,
    pending,
    pendingEnriching: enriching,
    pendingShelves: enriching ? current.pendingShelves : {},
    selectedChange: selected,
    selectedFile: shown.path,
    selectedShelved: shown.shelved,
    description: selected === current.selectedChange && edited ? current.description : change?.description ?? "",
    diff: sameSelection ? current.diff : null,
    diffFor: enriching && sameSelection ? current.diffFor : "",
    diffError: enriching && sameSelection ? current.diffError : undefined,
  };
}

export function finishPendingShelf(
  current: P4Session, changeId: string, request: PendingShelf, result: PendingShelf,
): P4Session {
  if (current.pendingShelves?.[changeId] !== request) return current;
  const next = { ...current, pendingShelves: { ...current.pendingShelves, [changeId]: result } };
  if (result.status !== "ready" || current.selectedChange !== changeId) return next;
  const opened = current.pending.find(change => change.id === changeId)?.files ?? [];
  const shown = shownFile([...opened, ...result.detail.files], { path: current.selectedFile, shelved: current.selectedShelved });
  if (shown.path === current.selectedFile && shown.shelved === current.selectedShelved) return next;
  return { ...next, selectedFile: shown.path, selectedShelved: shown.shelved, diff: null, diffFor: "", diffError: undefined };
}

export function fileKey(change: string, file: string | null, shelved: boolean, ignoreWhitespace = false) {
  return `${change}\n${file ?? ""}\n${shelved ? "shelf" : "open"}${ignoreWhitespace ? "\nignoreWhitespace" : ""}`;
}

export function shownFile(files: P4File[], preferred?: { path: string | null; shelved: boolean }) {
  if (
    preferred?.path &&
    files.some((file) => file.depotPath === preferred.path && file.shelved === preferred.shelved)
  ) {
    return { path: preferred.path, shelved: preferred.shelved };
  }
  const opened = files.find((file) => !file.shelved);
  if (opened) return { path: opened.depotPath, shelved: false };
  const shelf = files.find((file) => file.shelved);
  if (shelf) return { path: shelf.depotPath, shelved: true };
  return { path: null, shelved: false };
}

export function defaultChange(pending: P4Changelist[]) {
  const defaultList = pending.find((change) => change.id === "default");
  const hasContent = (change: P4Changelist) => change.files.length > 0 || Boolean(change.stream) || change.shelved;
  if (defaultList && hasContent(defaultList)) return defaultList.id;
  return pending.find(hasContent)?.id ?? defaultList?.id ?? pending[0]?.id ?? "default";
}
