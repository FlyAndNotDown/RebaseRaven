import { withCancellableRead } from "./activity";
import { joinRoot } from "./file-search";
import { compareP4Text } from "./compare-p4-text";
import type { P4Comparison } from "@/lib/p4-comparison";
import { Channel, Resource, invoke } from "@tauri-apps/api/core";
import { t } from "@/i18n";
import type {
  P4File,
  P4FileApproval,
  P4CleanRequest,
  P4CleanPreview,
  P4UnshelvePreview,
  P4UnshelveRequest,
  P4StreamRequest,
  P4StreamPreview,
  P4ReconcilePreview,
  P4ManualResolve,
  P4Auth,
  P4Account,
  P4WorkspaceEdit,
  P4SwitchRequest,
  P4WorkspaceSettings,
  P4ChangePage,
  P4Changelist,
  P4RevertFile,
  P4SubmitSelection,
  P4CheckedConnection,
  P4Connection,
  P4CreateRequest,
  P4DepotEntry,
  P4StreamOption,
  P4Describe,
  P4DirEntry,
  P4EntryStatus,
  P4FileSearch,
  P4GetRevision,
  P4IntegrateRequest,
  P4UndoRequest,
  P4OperationPreview,
  P4Location,
  P4Executables,
  P4OpenResult,
  P4OpenedDiff,
  P4ResolveView,
  P4SyncResult,
  P4SyncSummary,
  P4CompareRequest,
  P4BlameLine,
  P4FileSource,
  P4RevisionPage,
  P4HistoryCursor,
  P4HistoryRequest,
} from "@/types/p4";
import type { FileDiff, ImagePair } from "@/types/diff";
import { reportP4Availability, reportP4Error } from "./executable-availability";
import { pathsIgnoreCase, stripWindowsPrefix } from "@/lib/format";
import type { P4IntegrationRequest, P4IntegrationPreview } from "@/types/p4-integration";
import type { P4SpecKind, P4SpecEdit, P4Spec, P4SpecPage, P4LabelFiles, P4LabelTagRequest, P4LabelTagPreview } from "@/types/p4-specs";
import type { P4StreamWork, P4StreamWorkRequest, P4StreamWorkPreview, P4StreamDiffRequest, P4StreamSetup, P4StreamSpec, P4StreamSpecEdit } from "@/types/p4-stream-specs";

export { P4_LOGIN, P4_MISSING } from "./native-error";

export { isP4Missing, subscribeP4Availability } from "./executable-availability";

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args).then((result) => {
    if (command === "p4_open") reportP4Availability(true);
    return result;
  }).catch(reportP4Error);
}

async function readWithPreview<T, P>(command: string, args: Record<string, unknown>, onPreview?: (partial: P) => void) {
  const preview = onPreview ? new Channel(onPreview) : null;
  try {
    return await call<T>(command, { ...args, preview });
  } finally {
    if (preview) preview.onmessage = () => {};
  }
}

export const p4Api = {
  streamWork: (connection: P4Connection) => call<P4StreamWork>("p4_stream_work", {connection}),
  previewStreamWork: (connection: P4Connection, request: P4StreamWorkRequest) => call<P4StreamWorkPreview>("p4_preview_stream_work", {connection, request}),
  applyStreamWork: (connection: P4Connection, request: P4StreamWorkRequest, fingerprint: string) => call<P4StreamWork>("p4_apply_stream_work", {connection, request, fingerprint}),
  streamChangeDiff: (connection: P4Connection, request: P4StreamDiffRequest, ignoreWhitespace = false) =>
    call<FileDiff>("p4_stream_change_diff", {connection, request, ignoreWhitespace}),

  newStreamSpec: (connection: P4Connection, setup: P4StreamSetup) => call<P4StreamSpec>("p4_new_stream_spec", {connection, setup}),
  readStreamSpec: (connection: P4Connection, path: string) => call<P4StreamSpec>("p4_read_stream_spec", {connection, path}),
  saveStreamSpec: (connection: P4Connection, edit: P4StreamSpecEdit, fingerprint: string | null) => call<P4StreamSpec>("p4_save_stream_spec", {connection, edit, fingerprint}),
  deleteStreamSpec: (connection: P4Connection, path: string, fingerprint: string) => call<void>("p4_delete_stream_spec", {connection, path, fingerprint}),
  previewIntegration: (connection: P4Connection, request: P4IntegrationRequest) => call<P4IntegrationPreview>("p4_preview_integration", {connection, request}),
  applyIntegration: (connection: P4Connection, request: P4IntegrationRequest, fingerprint: string) => call<string>("p4_apply_integration", {connection, request, fingerprint}),
  listSpecs: (connection: P4Connection, kind: P4SpecKind, query: string, owner: string) => call<P4SpecPage>("p4_list_specs", {connection, kind, query, owner}),
  readSpec: (connection: P4Connection, kind: P4SpecKind, name: string) => call<P4Spec>("p4_read_spec", {connection, kind, name}),
  saveSpec: (connection: P4Connection, edit: P4SpecEdit, fingerprint: string | null) => call<P4Spec>("p4_save_spec", {connection, edit, fingerprint}),
  deleteSpec: (connection: P4Connection, kind: P4SpecKind, name: string, fingerprint: string) => call<void>("p4_delete_spec", {connection, kind, name, fingerprint}),
  labelFiles: (connection: P4Connection, name: string) => call<P4LabelFiles>("p4_label_files", {connection, name}),
  previewLabelTag: (connection: P4Connection, request: P4LabelTagRequest) => call<P4LabelTagPreview>("p4_preview_label_tag", {connection, request}),
  applyLabelTag: (connection: P4Connection, request: P4LabelTagRequest, fingerprint: string) => call<string>("p4_apply_label_tag", {connection, request, fingerprint}),
  open: (path: string, onPreview?: (partial: Extract<P4OpenResult, {status: "ready"}>) => void) =>
    readWithPreview<P4OpenResult, Extract<P4OpenResult, {status: "ready"}>>("p4_open", { path }, onPreview),
  pendingFiles: (connection: P4Connection, paths: string[]) => call<{ change: string; file: P4File }[]>("p4_pending_files", { connection, paths }),
  refreshPending: (connection: P4Connection, onPreview?: (partial: P4Changelist[]) => void, activityId?: string, fresh = false) =>
    readWithPreview<P4Changelist[], P4Changelist[]>("p4_refresh_pending", { connection, fresh, activityId: activityId ?? null }, onPreview),
  submitted: (connection: P4Connection, path: string | null, request: P4HistoryRequest, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<P4ChangePage>("p4_submitted", { connection, path, request, activityId })),
  listUsers: (connection: P4Connection) => call<string[]>("p4_list_users", { connection }),
  listClients: (connection: P4Connection, user: string) =>
    call<string[]>("p4_list_clients", { connection, user }),
  describe: (connection: P4Connection, changeId: string, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<P4Describe>("p4_describe", { connection, changeId, activityId })),
  openedDiff: (connection: P4Connection, path: string, ignoreWhitespace: boolean, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<P4OpenedDiff>("p4_opened_diff", { connection, path, ignoreWhitespace, activityId })),
  revisionTargets: (connection: P4Connection, changeId: string) => call<string[]>("p4_revision_targets", { connection, changeId }),
  shelfDiff: (connection: P4Connection, depotPath: string, changeId: string, ignoreWhitespace: boolean, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<FileDiff>("p4_shelf_diff", { connection, depotPath, changeId, ignoreWhitespace, activityId })),
  imagePair: (connection: P4Connection, source: P4FileSource) => call<ImagePair>("p4_image_pair", {connection, source}),
  annotate: (connection: P4Connection, depotPath: string, revision: string, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<P4BlameLine[]>("p4_annotate", { connection, depotPath, revision, activityId })),
  compareFiles: (connection: P4Connection, request: P4CompareRequest, ignoreWhitespace = false) =>
    call<P4Comparison>("p4_compare_files", { connection, request, ignoreWhitespace })
      .then((result) => compareP4Text(result, ignoreWhitespace)),
  revisionDiff: (connection: P4Connection, depotPath: string, rev: string, ignoreWhitespace: boolean, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<FileDiff>("p4_revision_diff", { connection, depotPath, rev, ignoreWhitespace, activityId })),
  filelog: (connection: P4Connection, path: string, cursor: P4HistoryCursor | null, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<P4RevisionPage>("p4_filelog", { connection, path, cursor, activityId })),
  locate: (connection: P4Connection, path: string) =>
    call<P4Location>("p4_locate", { connection, path }),
  listDir: (connection: P4Connection, relative: string, onNames?: (entries: P4DirEntry[]) => void) =>
    readWithPreview<P4DirEntry[], P4DirEntry[]>("p4_list_dir", { connection, relative }, onNames),
  listDepot: (connection: P4Connection, path: string) =>
    call<P4DirEntry[]>("p4_list_depot", { connection, path }),
  listingStatus: (connection: P4Connection, directory: string, depot: boolean) =>
    call<P4EntryStatus[]>("p4_listing_status", { connection, directory, depot }),
  searchDepot: (connection: P4Connection, query: string, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<P4FileSearch>("p4_search_depot", { connection, query, activityId })),
  openWorkspaceSearch: async (connection: P4Connection, query: string) => {
    const rid = await call<number>("p4_open_workspace_search", {connection, query});
    const resource = new Resource(rid);
    return {
      close: () => resource.close(),
      page: async (onNames: (page: P4FileSearch) => void) => {
        const names = new Channel<P4FileSearch>();
        let pending = true;
        names.onmessage = page => { if (pending) onNames(page); };
        try { return await call<P4FileSearch>("p4_search_files", {rid, names}); }
        finally { pending = false; }
      },
    };
  },
  applySwitch: (connection: P4Connection, request: P4SwitchRequest) => call<P4Connection>("p4_apply_switch", {connection, request}),
  workspaceSettings: (connection: P4Connection) => call<P4WorkspaceSettings>("p4_workspace_settings", {connection}),
  saveWorkspace: (connection: P4Connection, edit: P4WorkspaceEdit, fingerprint: string) =>
    call<P4Connection>("p4_save_workspace", { connection, edit, fingerprint }),
  submit: (connection: P4Connection, changeId: string, description: string, selection: P4SubmitSelection) =>
    call<void>("p4_submit", { connection, changeId, description, selection }),
  saveChange: (connection: P4Connection, changeId: string, description: string) =>
    call<string>("p4_save_change", { connection, changeId, description }),
  newChange: (connection: P4Connection, description: string) =>
    call<string>("p4_new_change", { connection, description }),
  deleteChange: (connection: P4Connection, changeId: string) =>
    call<void>("p4_delete_change", { connection, changeId }),
  moveFile: (connection: P4Connection, source: string, destination: string) =>
    call<void>("p4_move_file", { connection, source, destination }),
  reopen: (connection: P4Connection, changeId: string, files: string[]) =>
    call<void>("p4_reopen", { connection, changeId, files }),
  revert: (connection: P4Connection, files: P4RevertFile[], deleteAdded: boolean) =>
    call<void>("p4_revert", { connection, files, deleteAdded }),
  revertUnchanged: (connection: P4Connection, scope: {changeId?:string; paths?:string[]} = {}) => call<void>("p4_revert_unchanged", { connection, changeId:scope.changeId ?? null, paths:scope.paths ?? [] }),
  submitShelf: (connection: P4Connection, changeId: string, description: string, selection: P4SubmitSelection) => call<void>("p4_submit_shelf", {connection, changeId, description, selection}),
  shelve: (connection: P4Connection, changeId: string, files?: string[]) =>
    call<void>("p4_shelve", { connection, changeId, files: files ?? null }),
  deleteShelf: (connection: P4Connection, changeId: string) =>
    call<void>("p4_delete_shelf", { connection, changeId }),
  manualResolveView: (connection: P4Connection, path: string) =>
    call<P4ManualResolve>("p4_manual_resolve_view", { connection, path }),
  manualResolveExternal: (connection: P4Connection, path: string, text: string, fingerprint: string, tool: string) => call<string>("p4_manual_resolve_external", { connection, path, text, fingerprint, tool }),
  manualResolveApply: (connection: P4Connection, path: string, text: string, fingerprint: string) =>
    call<void>("p4_manual_resolve_apply", { connection, path, text, fingerprint }),
  resolveView: (connection: P4Connection, path: string, ignoreWhitespace = false) =>
    call<P4ResolveView>("p4_resolve_view", { connection, path, ignoreWhitespace }),
  resolveAccept: (connection: P4Connection, path: string, mode: "yours" | "theirs" | "merge") =>
    call<void>("p4_resolve_accept", { connection, path, mode }),
  sync: (connection: P4Connection, paths: string[], activityId?: string, autoResolve = false) =>
    call<P4SyncResult>("p4_sync", { connection, paths, autoResolve, activityId: activityId ?? null }),
  getRevision: (connection: P4Connection, request: P4GetRevision, activityId?: string) =>
    call<string | P4SyncSummary>("p4_get_revision", { connection, request, activityId: activityId ?? null }),
  listShelves: (connection: P4Connection, user: string, client: string, before: number | null, loaded: number, activityId: string) =>
    call<P4ChangePage>("p4_list_shelves", { connection, user, client, before, loaded, activityId }),
  shelfDetail: (connection: P4Connection, changeId: string, pending = false) => call<P4Changelist>("p4_shelf_detail", { connection, changeId, pending }),
  previewUnshelve: (connection: P4Connection, request: P4UnshelveRequest) => call<P4UnshelvePreview>("p4_preview_unshelve", { connection, request }),
  restoreShelf: (connection: P4Connection, request: P4UnshelveRequest, fingerprint?: string) =>
    call<string[]>("p4_restore_shelf", { connection, request, fingerprint: fingerprint ?? null }),
  previewStream: (connection: P4Connection, request: P4StreamRequest) => call<P4StreamPreview>("p4_preview_stream", { connection, request }),
  applyStream: (connection: P4Connection, request: P4StreamRequest, fingerprint: string) => call<string>("p4_apply_stream", { connection, request, fingerprint }),
  previewIntegrate: (connection: P4Connection, request: P4IntegrateRequest) =>
    call<P4OperationPreview>("p4_preview_integrate", { connection, request }),
  applyIntegrate: (connection: P4Connection, request: P4IntegrateRequest, fingerprint: string) =>
    call<string>("p4_apply_integrate", { connection, request, fingerprint }),
  previewUndo: (connection: P4Connection, request: P4UndoRequest) =>
    call<P4OperationPreview>("p4_preview_undo", { connection, request }),
  applyUndo: (connection: P4Connection, request: P4UndoRequest, fingerprint: string) =>
    call<string>("p4_apply_undo", { connection, request, fingerprint }),
  previewClean: (connection: P4Connection, request: P4CleanRequest, activityId: string, onFolder: (path: string) => void) => call<P4CleanPreview>("p4_preview_clean", {connection, request, activityId, folder: new Channel(onFolder)}),
  applyClean: (connection: P4Connection, request: P4CleanRequest, files: P4FileApproval[], fingerprint: string) => call<string>("p4_apply_clean", {connection,request,files,fingerprint}),
  previewReconcile: (connection: P4Connection, scopes: string[], activityId: string, onFolder: (path: string) => void) => call<P4ReconcilePreview>("p4_preview_reconcile", { connection, scopes, activityId, folder: new Channel(onFolder) }),
  applyReconcile: (connection: P4Connection, files: P4FileApproval[], changeId: string, fingerprint: string, scopes: string[]) =>
    call<string>("p4_apply_reconcile", { connection, files, changeId, fingerprint, scopes }),
  fileAction: (connection: P4Connection, action: "edit" | "add" | "delete" | "lock" | "unlock", paths: string[], changeId?: string) =>
    call<void>("p4_file_action", { connection, action, paths, changeId: changeId ?? null }),
  login: (connection: P4Connection, password: string) =>
    call<void>("p4_login", { connection, password }),
  rememberLogin: (auth: P4Auth) => call<boolean>("p4_remember_login", { auth }),
  trySavedLogin: ({ port, user, charset }: P4Account & { charset: string }) =>
    call<boolean>("p4_try_saved_login", { account: { port, user }, charset }),
  savedLogins: () => call<P4Account[]>("p4_saved_logins"),
  forgetLogin: (account: P4Account) => call<void>("p4_forget_login", { account }),
  checkConnection: (auth: P4Auth) => call<P4CheckedConnection>("p4_check_connection", { auth }),
  listStreams: (auth: P4Auth) => call<P4StreamOption[]>("p4_list_streams", { auth }),
  listDepotDirs: (auth: P4Auth, path: string) =>
    call<P4DepotEntry[]>("p4_list_depot_dirs", { auth, path }),
  prepareClient: (auth: P4Auth, client: string) =>
    call<string>("p4_prepare_client", { auth, client }),
  createWorkspace: (request: P4CreateRequest, activityId?: string) =>
    call<P4Connection>("p4_create_workspace", { request, activityId: activityId ?? null }),
  executables: async () => {
    const executables = await call<P4Executables>("p4_executables");
    if (executables.active !== null) reportP4Availability(true);
    return executables;
  },
  checkExecutable: (path: string) => call<void>("check_p4_executable", { path }),
};

/** Counts `p4 sync` file lines into one short result. */
export function syncSummary(output: string): string {
  let updated = 0;
  let added = 0;
  let deleted = 0;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.includes(" - updating ") || line.includes(" - refreshing ") || line.includes(" - replacing ") || line.includes(" - moved ")) {
      updated += 1;
    } else if (line.includes(" - added ")) {
      added += 1;
    } else if (line.includes(" - deleted ")) {
      deleted += 1;
    }
  }
  return formatSyncCounts({updated, added, deleted});
}

export function formatSyncCounts({updated, added, deleted}: Pick<P4SyncSummary, "updated" | "added" | "deleted">): string {
  if (updated + added + deleted === 0) return t("p4.status.current");
  const parts: string[] = [];
  if (updated > 0) parts.push(t("p4.sync.updated", { count: updated }));
  if (added > 0) parts.push(t("p4.sync.added", { count: added }));
  if (deleted > 0) parts.push(t("p4.sync.deleted", { count: deleted }));
  const [first, ...rest] = parts;
  const head = first.charAt(0).toUpperCase() + first.slice(1);
  return [head, ...rest].join(t("p4.sync.separator")) + t("p4.sync.punctuation");
}

export function ownsChange(change: P4Changelist, connection: P4Connection | null) {
  return !!connection && change.user === connection.user && change.client === connection.client;
}

export function changeSummary(description: string): string {
  return description
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";
}

export function p4FileStatus({ status, action, detail }: Partial<Pick<P4File, "status" | "action" | "detail">>): string {
  // The listing uses one status for both shared checkouts and exclusive locks.
  if (status === "other" && detail && /^Locked by (?!you$)/m.test(detail)) return "locked";
  if (status === "stale" && detail && /^Not synced$/m.test(detail)) return "notSynced";
  if (status) return status;
  // Submitted and shelved files describe an operation, not a live checkout.
  const value = action?.toLowerCase() ?? "";
  if (value === "move/add" || value === "move/delete" || value === "branch") return value;
  if (value.includes("delete")) return "deleted";
  if (value.includes("add")) return "added";
  if (value.includes("move") || value.includes("rename")) return "renamed";
  if (value.includes("integrate")) return "integrated";
  if (value.includes("edit")) return "modified";
  return "";
}

export function depotBase(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

export function sharedDepotDirectory(files: readonly { depotPath: string }[]): string {
  const first = files[0]?.depotPath ?? "";
  let prefix = first.slice(0, first.lastIndexOf("/") + 1);
  for (const { depotPath } of files) {
    while (prefix.length > 2 && !depotPath.startsWith(prefix)) {
      const parent = prefix.slice(0, -1);
      prefix = parent.slice(0, parent.lastIndexOf("/") + 1);
    }
    if (prefix.length <= 2) return "";
  }
  return prefix;
}

export function workspaceFilePath(root: string, relative: string) {
  return joinRoot(root, pathsIgnoreCase() ? relative.replace(/\\/g, "/") : relative);
}

export function relativeToRoot(root: string, path: string, ignoreCase = pathsIgnoreCase()): string {
  if (!root) return "";
  const parts = (value: string) => (ignoreCase ? stripWindowsPrefix(value).replace(/\\/g, "/") : value).replace(/\/+$/, "").split("/");
  const rootParts = parts(root);
  const pathParts = parts(path);
  if (rootParts.includes("..") || pathParts.includes("..")) return "";
  const fold = (part: string) => ignoreCase ? part.toLowerCase() : part;
  let index = 0;
  while (
    index < rootParts.length &&
    index < pathParts.length &&
    fold(rootParts[index]) === fold(pathParts[index])
  ) {
    index += 1;
  }
  if (index !== rootParts.length) return "";
  return pathParts.slice(index).join("/");
}
