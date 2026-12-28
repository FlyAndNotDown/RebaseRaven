import { reportGitError } from "./executable-availability";
import { withCancellableRead } from "./activity";
import { Channel, Resource, invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { LfsState, LfsAction, LfsOutcome } from "@/types/lfs";
import type { SparseCheckoutState, SparseCheckoutRequest, SparseCheckoutPreview, SparseCheckoutOutcome } from "@/types/sparse-checkout";
import type { FileDiff, ImagePair } from "@/types/diff";
import type {
  BranchList,
  CommitDetails,
  GitRepositorySettings,
  GitRepositoryChange,
  CommitFile,
  CommitSummary,
  FileHistoryPage,
  DirEntry,
  FileSearch,
  FileSearchResume,
  FileText,
  BlameHunk,
  ConflictView,
  RebaseCommit,
  RebaseStep,

  StashDetails,
  StatusSnapshot,
  GitExecutables,
  GitIdentity,

  FileSource,
  LineAction,
  LineRef,
  PushOptions,
  ReflogEntry,
  ReplayAction,
  ReviewedChanges,
  ReviewedCheckout,
  ReviewedHead,
  RemoteProbe,
  RemotePushSettings,
  SubmoduleInfo,
  SubmoduleSettings,
  SubmoduleCatalog,
  SubmoduleAdd,
  SubmoduleRemovalKind,
  SubmoduleRemovalPreview,
  SubmoduleUpdateOptions,
  UndoneCommit,
  WorktreeInfo,
  WorktreeRequest,
  WorktreePreview,
  WorktreeChange,
  TerminalOption,
  ToolConfig,
  SshKeyInfo,
  SshKeyList,
  SshKeyPreview,
  WorkspaceSnapshot,
} from "@/types/git";

// Older preferences contain short names, including Git's disambiguated
// "heads/topic" form. New selections always store the exact ref.
export function historyRefs(revs: string[], branches?: BranchList): string[] {
  if (!branches || revs.every(rev => rev.startsWith("refs/"))) return revs;
  const names = new Map<string, string>();
  for (const group of [branches.remote, branches.local]) {
    for (const { name, fullRef } of group) names.set(name, fullRef);
  }
  for (const { name } of branches.tags) names.set(name, "refs/tags/" + name);
  return revs.map(rev => {
    if (rev.startsWith("refs/")) return rev;
    return names.get(rev) ?? (/^(heads|remotes|tags)\//.test(rev) ? "refs/" + rev : rev);
  });
}

export function expandHistoryRevs(revs: string[] | null | undefined, branches?: BranchList): string[] {
  if (!revs?.length) return [];
  const selected = new Set(historyRefs(revs, branches));
  const expanded = new Set(selected);
  for (const branch of branches?.local ?? []) {
    const upstream = branch.upstreamRef ?? branch.upstream;
    if (upstream && selected.has(branch.fullRef)) expanded.add(upstream);
  }
  return [...expanded];
}

export function emptyBinaryDiff(path: string, oldPath: string | null = null): FileDiff {
  return {
    path,
    oldPath,
    binary: true,
    truncated: false,
    lines: [],
  };
}

export { errorMessage, isCancelled, GIT_MISSING } from "./native-error";

export { subscribeGitMissing } from "./executable-availability";

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return tauriInvoke<T>(command, args).catch(reportGitError);
}

function readGitDiff(
  repoPath: string, source: FileSource, ignoreWhitespace: boolean, signal: AbortSignal, untrackedHint = false,
) {
  return withGitReader(signal, rid =>
    call<FileDiff>("get_git_diff", { repoPath, source, ignoreWhitespace, untrackedHint, rid }));
}

/** Release every Git process for this read, including when the view closes during startup. */
async function withGitReader<T>(signal: AbortSignal, read: (rid: number) => Promise<T>) {
  signal.throwIfAborted();
  const reader = new Resource(await call<number>("open_git_reader"));
  let closing: Promise<void> | undefined;
  const close = () => closing ??= reader.close().catch(() => {});
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    return await read(reader.rid);
  } finally {
    signal.removeEventListener("abort", close);
    await close();
    signal.throwIfAborted();
  }
}

export const gitApi = {
  getRepositorySettings: (repoPath: string) => call<GitRepositorySettings>("get_git_repository_settings", {repoPath}),
  setRepositorySettings: (repoPath: string, changes: GitRepositoryChange[], fingerprint: string) => call<GitRepositorySettings>("set_git_repository_settings", {repoPath, changes, fingerprint}),
  lfsState: (repoPath: string) => call<LfsState>("git_lfs_state", {repoPath}),
  lfsAction: (repoPath: string, action: LfsAction, fingerprint: string, activityId?: string) => call<LfsOutcome>("git_lfs_action", {repoPath, action, fingerprint, activityId:activityId || null}),
  sparseCheckoutState: (repoPath: string) => call<SparseCheckoutState>("sparse_checkout_state", {repoPath}),
  previewSparseCheckout: (repoPath: string, request: SparseCheckoutRequest, fingerprint: string) => call<SparseCheckoutPreview>("preview_sparse_checkout", {repoPath, request, fingerprint}),
  applySparseCheckout: (repoPath: string, request: SparseCheckoutRequest, fingerprint: string, allowIgnoredRemoval: boolean, activityId?: string) => call<SparseCheckoutOutcome>("apply_sparse_checkout", {repoPath, request, fingerprint, allowIgnoredRemoval, activityId:activityId || null}),
  openRepository: (path: string) =>
    call<WorkspaceSnapshot>("open_repository", { path }),
  initializeRepository: (path: string, branch = "main") =>
    call<string>("initialize_repository", { path, branch }),
  cloneRepository: (url: string, destination: string, activityId?: string) =>
    call<string>("clone_repository", {
      url,
      destination,
      activityId: activityId || null,
    }),
  answerAskpass: (id: number, answer: string | null) =>
    call<void>("answer_askpass", { id, answer }),
  refreshWorkspace: (repoPath: string, includeRemote = false) =>
    call<WorkspaceSnapshot>("refresh_workspace", { repoPath, includeRemote }),
  refreshStatus: (repoPath: string) => call<StatusSnapshot>("refresh_git_status", { repoPath }),
  openHistorySearch: async () => new Resource(await call<number>("open_git_history_search")),
  getCommits: async (repoPath: string, limit = 80, skip = 0, query?: string | {query: string; rid: number}, revs?: string[] | null, onPreview?: (items: CommitSummary[]) => void, onBranches?: (branches: BranchList) => void) => {
    const preview = onPreview || onBranches
      ? new Channel<{ kind: "commits"; value: CommitSummary[] } | { kind: "branches"; value: BranchList }>()
      : null;
    let pending = true;
    if (preview) preview.onmessage = ({ kind, value }) => {
      if (!pending) return;
      if (kind === "branches") onBranches?.(value);
      else onPreview?.(value.map(item => ({...item, onCurrentBranch: null, onTrackingBranch: null})));
    };
    try {
      return await call<CommitSummary[]>("get_commits", { repoPath, limit, skip, query: query || null, rev: revs?.length ? revs : null, preview });
    } finally {
      pending = false;
    }
  },
  getBranches: (repoPath: string) => call<BranchList>("get_branches", { repoPath }),
  getWorkdirDiff: (repoPath: string, path: string, staged: boolean, ignoreWhitespace: boolean, signal: AbortSignal, untrackedHint = false) =>
    readGitDiff(repoPath, { kind: "workdir", path, staged }, ignoreWhitespace, signal, untrackedHint),
  listDirectory: (repoPath: string, path: string) =>
    call<DirEntry[]>("list_directory", { repoPath, path }),
  openFileSearch: async (repoPath: string) => {
    const rid = await call<number>("open_git_file_search", { repoPath });
    const resource = new Resource(rid);
    return {
      page: (query: string, generation: number, resume?: FileSearchResume) =>
        call<FileSearch>("search_files", { rid, query, generation, resume }),
      close: () => resource.close(),
    };
  },
  openFilePreview: async (repoPath: string, path: string) => {
    const [file, rid] = await call<[FileText, number | null]>("read_file", { repoPath, path });
    const reader = rid === null ? null : new Resource(rid);
    return {
      file,
      blame: reader ? () => call<BlameHunk[]>("file_blame", { rid }) : null,
      close: () => reader?.close(),
    };
  },
  diffBlame: async (repoPath: string, source: FileSource, before: boolean, signal: AbortSignal) => {
    const rid = await call<number | null>("open_diff_blame", { repoPath, source, before });
    if (rid === null) return [];
    const reader = new Resource(rid);
    let closed = false;
    const close = () => {
      if (!closed) void reader.close().catch(() => {});
      closed = true;
    };
    signal.addEventListener("abort", close, { once: true });
    try {
      signal.throwIfAborted();
      return await call<BlameHunk[]>("file_blame", { rid });
    } finally {
      signal.removeEventListener("abort", close);
      close();
    }
  },
  openFileHistory: async (repoPath: string, path: string) => {
    const rid = await call<number>("open_git_file_history", { repoPath, path });
    const resource = new Resource(rid);
    return {
      page: (limit: number, skip: number, pin: string | null) =>
        call<FileHistoryPage>("file_commits", { rid, limit, skip, pin }),
      close: () => resource.close(),
    };
  },
  getCommitDetails: (repoPath: string, oid: string) =>
    call<CommitDetails>("get_commit_details", { repoPath, oid }),
  getCommitMessage: (repoPath: string, oid: string) =>
    call<string>("get_commit_message", {repoPath, oid}),
  getCommitDiff: (repoPath: string, oid: string, path: string, ignoreWhitespace: boolean, signal: AbortSignal) =>
    readGitDiff(repoPath, { kind: "commit", oid, path, oldPath: null }, ignoreWhitespace, signal),
  getImagePair: (repoPath: string, source: FileSource) =>
    call<ImagePair>("get_image_pair", { repoPath, source }),
  compareRevisions: (repoPath: string, base: string, head: string) =>
    call<CommitFile[]>("compare_revisions", { repoPath, base, head }),
  compareFileDiff: (repoPath: string, base: string, head: string, path: string, ignoreWhitespace: boolean, oldPath: string | null, signal: AbortSignal) =>
    readGitDiff(repoPath, { kind: "compare", base, head, path, oldPath }, ignoreWhitespace, signal),
  stagePaths: (repoPath: string, paths: string[]) =>
    call<StatusSnapshot>("stage_paths", { repoPath, paths }),
  unstagePaths: (repoPath: string, paths: string[]) =>
    call<StatusSnapshot>("unstage_paths", { repoPath, paths }),
  applyLines: (repoPath: string, path: string, staged: boolean, action: LineAction, lines: LineRef[], fingerprint: string) =>
    call<StatusSnapshot>("apply_lines", { repoPath, path, staged, action, lines, fingerprint }),
  discardPaths: (repoPath: string, expected: ReviewedChanges) =>
    call<StatusSnapshot>("discard_paths", { repoPath, expected }),
  commit: (repoPath: string, message: string, amend = false) =>
    call<WorkspaceSnapshot>("commit_changes", { repoPath, message, amend }),
  checkoutBranch: (repoPath: string, fullRef: string) =>
    call<WorkspaceSnapshot>("checkout_branch", { repoPath, fullRef }),
  checkoutDetached: (repoPath: string, oid: string) =>
    call<WorkspaceSnapshot>("checkout_detached", { repoPath, oid }),
  headReflog: (repoPath: string, limit = 200) => call<ReflogEntry[]>("head_reflog", { repoPath, limit }),
  listSubmodules: (repoPath: string) => call<SubmoduleInfo[]>("list_submodules", { repoPath }),
  submoduleSettings: (repoPath: string, path: string) => call<SubmoduleSettings>("submodule_settings", { repoPath, path }),
  submoduleCatalog: (repoPath: string) => call<SubmoduleCatalog>("submodule_catalog", { repoPath }),
  addSubmodule: (repoPath: string, request: SubmoduleAdd, fingerprint: string, activityId?: string) => call<WorkspaceSnapshot>("add_submodule", { repoPath, request, fingerprint, activityId: activityId || null }),
  editSubmodule: (repoPath: string, path: string, url: string, branch: string | null, fingerprint: string) => call<WorkspaceSnapshot>("edit_submodule", { repoPath, path, url, branch, fingerprint }),
  syncSubmodules: (repoPath: string, paths: string[], recursive: boolean) => call<WorkspaceSnapshot>("sync_submodules", { repoPath, paths, recursive }),
  previewSubmoduleRemoval: (repoPath: string, path: string, kind: SubmoduleRemovalKind, force: boolean) => call<SubmoduleRemovalPreview>("preview_submodule_removal", { repoPath, path, kind, force }),
  removeSubmodule: (repoPath: string, path: string, kind: SubmoduleRemovalKind, force: boolean, fingerprint: string) => call<WorkspaceSnapshot>("remove_submodule", { repoPath, path, kind, force, fingerprint }),
  updateSubmodules: (repoPath: string, paths: string[], activityId?: string, options?: SubmoduleUpdateOptions) =>
    call<WorkspaceSnapshot>("update_submodules", {
      repoPath,
      paths: paths.length ? paths : null,
      activityId: activityId || null,
      options: options ?? null,
    }),
  previewWorktreeChange: (repoPath: string, request: WorktreeRequest) => call<WorktreePreview>("preview_worktree_change", { repoPath, request }),
  changeWorktree: (repoPath: string, request: WorktreeRequest, fingerprint: string) => call<WorktreeChange>("change_worktree", { repoPath, request, fingerprint }),
  listWorktrees: (repoPath: string) => call<WorktreeInfo[]>("list_worktrees", { repoPath }),
  addWorktree: (
    repoPath: string,
    path: string,
    options: { branch?: string; newBranch?: string; start?: string },
  ) =>
    call<string>("add_worktree", {
      repoPath,
      path,
      branch: options.branch || null,
      newBranch: options.newBranch || null,
      start: options.start || null,
    }),
  removeWorktree: (repoPath: string, path: string, force: boolean, fingerprint: string) =>
    call<void>("remove_worktree", { repoPath, path, force, fingerprint }),
  pruneWorktrees: (repoPath: string) => call<void>("prune_worktrees", { repoPath }),
  undoLastCommit: (repoPath: string, expected: ReviewedHead) => call<UndoneCommit>("undo_last_commit", { repoPath, expected }),
  fetchRemote: (
    repoPath: string,
    activityId?: string,
    remote?: string,
    all = false,
    options?: { prune?: boolean },
  ) =>
    call<WorkspaceSnapshot>("fetch_remote", {
      repoPath,
      activityId,
      remote: remote || null,
      all,
      prune: options?.prune ?? false,
    }),
  fetchInBackground: (repoPath: string, activityId: string, prune: boolean) =>
    call<Pick<WorkspaceSnapshot, "repo" | "branches">>("fetch_in_background", { repoPath, activityId, prune }),
  deleteRemoteTag: (repoPath: string, remote: string, name: string, activityId?: string) =>
    call<WorkspaceSnapshot>("delete_remote_tag", { repoPath, remote, name, activityId: activityId || null }),
  addRemote: (repoPath: string, name: string, url: string) =>
    call<WorkspaceSnapshot>("add_remote", { repoPath, name, url }),
  deleteRemote: (repoPath: string, name: string) =>
    call<WorkspaceSnapshot>("delete_remote", { repoPath, name }),
  setRemoteUrl: (repoPath: string, name: string, url: string) =>
    call<WorkspaceSnapshot>("set_remote_url", { repoPath, name, url }),
  renameRemote: (repoPath: string, name: string, newName: string) =>
    call<WorkspaceSnapshot>("rename_remote", { repoPath, name, newName }),
  remotePushSettings: (repoPath: string, name: string) =>
    call<RemotePushSettings>("remote_push_settings", {repoPath, name}),
  setRemotePushUrls: (repoPath: string, name: string, urls: string[], fingerprint: string) =>
    call<WorkspaceSnapshot>("set_remote_push_urls", {repoPath, name, urls, fingerprint}),
  probeRemoteUrl: (repoPath: string, url: string, signal: AbortSignal) =>
    withCancellableRead(signal, activityId => call<RemoteProbe>("probe_remote_url", { repoPath, url, activityId })),
  pullRemote: (repoPath: string, activityId?: string, remote?: string, rebase = false) =>
    call<WorkspaceSnapshot>("pull_remote", {
      repoPath,
      activityId,
      remote: remote || null,
      rebase,
    }),
  pushRemote: (
    repoPath: string,
    activityId?: string,
    options?: PushOptions,
  ) =>
    call<WorkspaceSnapshot>("push_remote", {
      repoPath,
      activityId,
      remote: options?.remote || null,
      force: options?.force ?? false,
      setUpstream: options?.setUpstream ?? false,
      expectedBranch: options?.expectedBranch ?? null,
    }),
  createTag: (repoPath: string, name: string, message?: string, target?: string) =>
    call<WorkspaceSnapshot>("create_tag", {
      repoPath,
      name,
      message: message || null,
      target: target || null,
    }),
  deleteTag: (repoPath: string, name: string) =>
    call<WorkspaceSnapshot>("delete_tag", { repoPath, name }),
  pushTag: (repoPath: string, remote: string, name: string, activityId?: string) =>
    call<WorkspaceSnapshot>("push_tag", {
      repoPath,
      remote,
      name,
      activityId: activityId || null,
    }),
  createBranch: (repoPath: string, name: string, switchTo: boolean, start?: string) =>
    call<WorkspaceSnapshot>("create_branch", {
      repoPath,
      name,
      switch: switchTo,
      start: start || null,
    }),
  deleteBranch: (repoPath: string, fullRef: string, activityId?: string, force = false) =>
    call<WorkspaceSnapshot>("delete_branch", {
      repoPath,
      fullRef,
      force,
      activityId: activityId || null,
    }),
  renameBranch: (repoPath: string, name: string, newName: string) =>
    call<WorkspaceSnapshot>("rename_branch", { repoPath, name, newName }),
  setBranchUpstream: (repoPath: string, name: string, upstream: string | null) =>
    call<WorkspaceSnapshot>("set_branch_upstream", { repoPath, name, upstream }),
  replayCommit: (repoPath: string, oid: string, action: ReplayAction, expected: ReviewedCheckout) =>
    call<WorkspaceSnapshot>("replay_commit", { repoPath, oid, action, expected }),
  rebasePlan: (repoPath: string, onto: string, signal: AbortSignal) =>
    withGitReader(signal, rid => call<RebaseCommit[]>("rebase_plan", { repoPath, onto, rid })),
  rebaseOnto: (repoPath: string, onto: string, upstream: string | undefined, expected: ReviewedHead) =>
    call<WorkspaceSnapshot>("rebase_onto", { repoPath, onto, upstream, expected }),
  rebaseInteractive: (repoPath: string, onto: string, steps: RebaseStep[], expected: ReviewedHead) =>
    call<WorkspaceSnapshot>("rebase_interactive", { repoPath, onto, steps, expected }),
  rebaseContinue: (repoPath: string) =>
    call<WorkspaceSnapshot>("rebase_continue", { repoPath }),
  rebaseSkip: (repoPath: string) => call<WorkspaceSnapshot>("rebase_skip", { repoPath }),
  rebaseAbort: (repoPath: string) => call<WorkspaceSnapshot>("rebase_abort", { repoPath }),
  mergeRef: (repoPath: string, onto: string, expected: ReviewedHead) =>
    call<WorkspaceSnapshot>("merge_ref", { repoPath, onto, expected }),
  operationContinue: (repoPath: string, message?: string) =>
    call<WorkspaceSnapshot>("operation_continue", { repoPath, message: message || null }),
  operationAbort: (repoPath: string) =>
    call<WorkspaceSnapshot>("operation_abort", { repoPath }),
  resolveConflict: (repoPath: string, path: string, side: "ours" | "theirs" | "both") =>
    call<WorkspaceSnapshot>("resolve_conflict", { repoPath, path, side }),
  conflictView: (repoPath: string, path: string) =>
    call<ConflictView>("conflict_view", { repoPath, path }),
  saveConflict: (repoPath: string, path: string, text: string, fingerprint: string) =>
    call<WorkspaceSnapshot>("save_conflict", { repoPath, path, text, fingerprint }),
  resetToCommit: (repoPath: string, oid: string, mode: string, expected: ReviewedHead) =>
    call<WorkspaceSnapshot>("reset_to_commit", { repoPath, oid, mode, expected }),
  writeCommitPatch: (repoPath: string, oid: string, dest: string) =>
    call<void>("write_commit_patch", { repoPath, oid, dest }),
  applyPatch: (repoPath: string, patchPath: string) =>
    call<WorkspaceSnapshot>("apply_patch", { repoPath, patchPath }),
  stashSave: (repoPath: string, message: string, includeUntracked: boolean, expected?: ReviewedChanges) =>
    call<WorkspaceSnapshot>("stash_save", {
      repoPath,
      message,
      includeUntracked,
      scope: expected ? { kind: "selected", expected } : { kind: "all" },
    }),
  stashApply: (repoPath: string, entryId: string) =>
    call<WorkspaceSnapshot>("stash_apply", { repoPath, entryId }),
  stashPop: (repoPath: string, entryId: string) =>
    call<WorkspaceSnapshot>("stash_pop", { repoPath, entryId }),
  stashDrop: (repoPath: string, entryId: string) =>
    call<WorkspaceSnapshot>("stash_drop", { repoPath, entryId }),
  getStashDetails: (repoPath: string, oid: string) =>
    call<StashDetails>("get_stash_details", { repoPath, oid }),
  getStashDiff: (repoPath: string, oid: string, path: string, ignoreWhitespace: boolean, signal: AbortSignal) =>
    readGitDiff(repoPath, { kind: "stash", oid, path }, ignoreWhitespace, signal),
  getGitIdentity: () => call<GitIdentity>("get_git_identity"),
  setGitIdentity: (identity: GitIdentity) =>
    call<GitIdentity>("set_git_identity", { identity }),
  openInFileManager: (path: string) => call<void>("open_in_file_manager", { path }),
  openMailto: (email: string) => call<void>("open_mailto", { email }),
  openExternalUrl: (url: string) => call<void>("open_external_url", { url }),
  revealInFileManager: (path: string) => call<void>("reveal_in_file_manager", { path }),
  ignorePatterns: (repoPath: string, patterns: string[]) =>
    call<WorkspaceSnapshot>("ignore_patterns", { repoPath, patterns }),
  openInTerminal: (path: string) => call<void>("open_in_terminal", { path }),
  listTerminals: () => call<TerminalOption[]>("list_terminals"),
  listEditors: () => call<TerminalOption[]>("list_editors"),
  openInEditor: (path: string, line?: number | null) =>
    call<void>("open_in_editor", { path, line: line ?? null }),
  openFileInEditor: (repoPath: string, source: FileSource, line?: number | null) =>
    call<void>("open_git_file_in_editor", { repoPath, source, line: line ?? null }),
  getToolConfig: (repoPath?: string) => call<ToolConfig>("get_tool_config", { repoPath: repoPath ?? null }),
  setToolConfig: (config: ToolConfig) => call<ToolConfig>("set_tool_config", { config }),
  listGuiTools: () => call<{ id: string; name: string; installed: boolean }[]>("list_gui_tools"),
  guiToolFound: (value: string) => call<boolean>("gui_tool_found", { value }),
  openDifftool: (repoPath: string, source: FileSource) => call<void>("open_difftool", { repoPath, source }),
  runMergetool: (repoPath: string, path: string) =>
    call<WorkspaceSnapshot>("run_mergetool", { repoPath, path }),
  gitExecutables: () => call<GitExecutables>("git_executables"),
  checkGitExecutable: (path: string) => call<void>("check_git_executable", { path }),
  listSshKeys: () => call<SshKeyList>("list_ssh_keys"),
  previewSshKey: (path: string) => call<SshKeyPreview>("preview_ssh_key", { path }),
  generateSshKey: (name: string, algorithm: "ed25519" | "rsa", comment: string, passphrase: string) =>
    call<SshKeyInfo>("generate_ssh_key", { name, algorithm, comment, passphrase }),
  importSshKey: (path: string, passphrase: string) =>
    call<SshKeyInfo>("import_ssh_key", { path, passphrase }),
  deleteSshKey: (name: string) => call<void>("delete_ssh_key", { name }),
  syncWatches: (paths: string[]) => call<void>("sync_watches", { paths }),
};
