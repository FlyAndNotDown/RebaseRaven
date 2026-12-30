import type { FileDiff } from "@/types/diff";

export type P4OpenedDiff = FileDiff | { unavailable: "missing" | "permissionDenied" | "unreadable" };

export interface P4Connection {
  root: string;
  port: string;
  user: string;
  client: string;
  charset: string;
  stream: string | null;
  server: string;
}

export interface P4File {
  depotPath: string;
  localPath: string;
  action: string;
  rev: string;
  digest?: string;
  fileSize?: string;
  shelved: boolean;
  binary: boolean;
  status: string;
  detail: string;
}

export interface P4RevertFile {
  change: string;
  path: string;
  action: string;
  rev: string;
}

export interface P4SubmitSelection {
  files: Pick<P4File, "depotPath" | "action" | "rev" | "digest" | "fileSize">[];
  total: number;
  stream: boolean;
}

export interface P4StreamChange { path: string; baseChange: string }

export interface P4Changelist {
  id: string;
  user: string;
  client: string;
  status: string;
  description: string;
  time: number;
  shelved: boolean;
  files: P4File[];
  stream?: P4StreamChange | null;
  shelvedStream?: P4StreamChange | null;
}

export interface P4ChangePage {
  changes: P4Changelist[];
  hasMore: boolean;
  scannedThrough: number | null;
}

export interface P4Describe {
  change: P4Changelist;
  diffs: FileDiff[];
}

export interface P4ResolveView {
  path: string;
  summary: string;
  content: boolean;
  autoMergeable: boolean;
  comparable: boolean;
  workingCopy: boolean;
  pendingResolves: number;
  diff: FileDiff;
}

export interface P4Revision {
  depotPath: string;
  rev: string;
  change: string;
  action: string;
  user: string;
  time: number;
  description: string;
}

export interface P4Location {
  depot: string;
  local: string;
}

export interface P4DirEntry {
  ignored: boolean;
  name: string;
  path: string;
  dir: boolean;
  status: string;
  detail: string;
}

export interface P4EntryStatus {
  path: string;
  status: string;
  detail: string;
}

export interface P4FileSearch {
  hits: P4DirEntry[];
  truncated: boolean;
  scope: string;
}

export type P4RevisionMode = "latest" | "revision" | "changelist" | "beforeChangelist" | "datetime" | "label" | "workspace";

export interface P4RevisionPath { path: string; recursive: boolean }

export interface P4GetRevision {
  paths: string[];
  changeId?: string;
  recursive?: boolean;
  targets?: P4RevisionPath[];
  mode: P4RevisionMode;
  value: string;
  force: boolean;
  safe: boolean;
  changelistFilesOnly: boolean;
  removeNotInLabel: boolean;
  preview: boolean;
}

export interface P4RevisionRange {
  from: string;
  to: string;
}

export interface P4IntegrateRequest {
  source: string;
  target: string;
  range: P4RevisionRange | null;
  changeId: string;
}

export type P4UndoSelector =
  | { mode: "revision"; revision: string }
  | { mode: "range"; from: string; to: string }
  | { mode: "changelist"; change: string };

export interface P4UndoRequest {
  path: string;
  selector: P4UndoSelector;
  changeId: string;
}

export interface P4OperationPreview {
  output: string;
  fingerprint: string;
  target: string;
}

export interface P4Account {
  port: string;
  user: string;
}

export interface P4Auth extends P4Account {
  password: string;
  charset: string;
}

export interface P4ClientOption {
  name: string;
  root: string;
  stream: string;
  description: string;
}

export interface P4StreamOption {
  parent?: string;
  path: string;
  kind: string;
}

export interface P4DepotEntry {
  path: string;
  dir: boolean;
}

export interface P4CheckedConnection {
  server: string;
  clients: P4ClientOption[];
}

export interface P4CreateRequest {
  port: string;
  user: string;
  password: string;
  client: string;
  root: string;
  stream: string;
  depotPath: string;
  charset: string;
}

export type P4OpenResult =
  | { status: "ready"; connection: P4Connection; pending: P4Changelist[] }
  | { status: "login"; connection: P4Connection };

export interface P4Executables {
  pathP4: string | null;
  active: string | null;
}

export interface P4ManualResolve {
  base: string;
  yours: string;
  theirs: string;
  fingerprint: string;
}

export interface P4ChangePreview {
  files: { path: string; depotPath: string; action: string }[];
  fingerprint: string;
}

export interface P4StreamRequest {
  mode: "merge" | "copy";
  source: string;
  changeId: string;
}
export type P4StreamPreview = P4ChangePreview;
export interface P4FileApproval { path: string; fingerprint: string }
export interface P4ReconcilePreview {
  files: (P4ChangePreview["files"][number] & P4FileApproval)[];
  fingerprint: string;
}

export interface P4UnshelveRequest {
  changeId: string;
  target: string;
  files: string[];
  stream: string;
}

export interface P4UnshelvePreview extends P4OperationPreview {
  needsResolve: boolean;
}

export interface P4HistoryCursor { depotPath: string; beforeRevision: number }
export interface P4HistoryRequest { user: string; client: string; query: string; before: number | null; limit: number; scanLimit: number }
export interface P4RevisionPage { revisions: P4Revision[]; next: P4HistoryCursor | null }

export type P4FileVersion = { kind: "revision"; depotPath: string; revision: string } | { kind: "workspace" };
export interface P4CompareRequest { path: string; base: P4FileVersion; head: P4FileVersion }

export interface P4BlameLine { line: number; change: string; user: string; time: string; content: string }

export type P4FileSource =
  | { kind: "opened"; path: string }
  | { kind: "shelf"; path: string; changeId: string }
  | { kind: "revision"; path: string; revision: string }
  | { kind: "compare"; request: P4CompareRequest }
  | { kind: "resolve"; path: string }
  | { kind: "stream"; request: import("./p4-stream-specs").P4StreamDiffRequest };

export interface P4WorkspaceEdit { root: string; view: string[]; limitView: string[]; lineEnd: "local" | "unix" | "mac" | "win" | "share" }
export interface P4WorkspaceSettings extends P4WorkspaceEdit { stream: string; limitViewSupported: boolean; fingerprint: string }

export interface P4SwitchRequest { target: string }

export interface P4CleanRequest {
  scopes: string[];
  restoreModified: boolean;
  restoreMissing: boolean;
  removeUntracked: boolean;
  includeIgnored: boolean;
}
export interface P4CleanFile extends P4FileApproval { depotPath: string; action: "restoreModified" | "restoreMissing" | "removeUntracked"; revision: string | null}
export interface P4CleanPreview {files: P4CleanFile[]; fingerprint: string}

export interface P4AutoResolveSummary { resolved: number; remaining: number; failed: boolean }
export interface P4SyncSummary {
  failed: boolean;
  updated: number;
  added: number;
  deleted: number;
  unchanged: boolean;
  warnings: Partial<Record<"inUse" | "targetExists" | "writable" | "modified" | "opened" | "resolve" | "outsideView", number>>;
  diagnostics: number;
  firstDiagnostic: string;
}

export interface P4SyncResult { output: P4SyncSummary; autoResolve: P4AutoResolveSummary | null }
