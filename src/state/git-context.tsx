import { useGitWorktreeActions } from "./use-git-worktree-actions";
import { useGitWorkspace } from "./use-git-workspace";
import { useGitRefs } from "./use-git-refs";
import { captureHead, reviewedHead, type HeadScope } from "./use-head-scope";
import { useGitRevisionDetails } from "./use-git-revision-details";
import { useGitRefresh } from "./use-git-refresh";
import { useGitRemotes } from "./use-git-remotes";
import { createGitFileActions, reviewedWrite, useGitMutations, useGitReplay, type GitMutation } from "./git-mutations";
import { useGitHistory } from "./use-git-history";
import { type Panel } from "./workspace-context";
import { reportError } from "./repository-error";
import { useActivityActions } from "./activity-context";
import { usePublishedStore, useStorePick, useStoreSelector, type Store } from "./store";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { subscribeNativeEvent } from "./native-events";
import { usePathPicker } from "./use-path-picker";
import { toast } from "sonner";
import { t } from "@/i18n";
import { gitApi, isCancelled } from "@/lib/git";
import type { SparseCheckoutRequest, SparseCheckoutUpdate } from "@/types/sparse-checkout";
import type { LfsAction, LfsUpdate } from "@/types/lfs";
import { repositoryUndoAction } from "@/state/repository-actions";
import { commitEditorSubmission, type CommitEditorState } from "@/state/commit-editor";
import type { RefDeletionOwner } from "@/lib/branch-deletion";
import {
  COMMIT_PAGE,
  WELCOME_TAB_ID,
  checkedOutBranch,
  defaultFetchRemote,
  primaryRemote,
  type AppTab,
  type ChangeSelection,
  type CommitDraft,
  type FileFocus,
  type HistorySelection,
  type PublishPrompt,
  type RepoTab,
  type ResetMode,
  type StashSelection,
  type VcsKind,
  type View,
} from "@/state/session";
import type { FileDiff } from "@/types/diff";
import type {
  AppPrefs,
  PanelLayout,
  PanelLayoutId,
  CommitDetails,
  CommitSummary,
  CompareRevision,
  RevisionComparison,
  FileSource,
  LineAction,
  LineRef,
  RecentRepo,
  PushOptions,
  RebaseStep,
  ReplayAction,
  ReviewedChanges,
  StashDetails,
  StashInfo,
  SubmoduleChange,
  SubmoduleUpdateOptions,
  WorkspaceSnapshot,
  WorktreeRequest,
  WorktreePreview,
} from "@/types/git";

export { COMMIT_PAGE, WELCOME_TAB_ID, defaultFetchRemote, primaryRemote };
export type { Panel } from "./workspace-context";
export type { AppTab, PublishPrompt, RepoTab, ResetMode, StashSelection, View };

interface GitContextValue {
  recents: RecentRepo[];
  tabs: AppTab[];
  activeTabId: string;
  activeTab: AppTab;
  snapshot: WorkspaceSnapshot | null;
  commits: CommitSummary[];
  commitsHasMore: boolean;
  commitsLoading: boolean;
  commitsError: string | undefined;
  historyRevs: string[];
  historyExpanded: string[] | null;
  view: View;
  changeSelection: ChangeSelection | null;
  historySelection: HistorySelection | null;
  changeDiff: FileDiff | null;
  changeDiffError: string | null;
  historyDiff: FileDiff | null;
  historyDiffError: string | null;
  commitDetails: CommitDetails | null;
  comparison: RevisionComparison | null;
  stashSelection: StashSelection | null;
  stashDetails: StashDetails | null;
  stashDiff: FileDiff | null;
  stashDiffError: string | null;
  stashes: StashInfo[];
  fileFocus: FileFocus | null;
  commitDraft: CommitDraft | null;
  commitEditor: CommitEditorState | null;
  setCommitEditor: (tabId: string, edit: CommitEditorState) => void;
  /** An app-wide overlay that any view or the command palette can open. */
  openPanel: Panel | null;
  prefs: AppPrefs;
  prefsReady: boolean;
  /** No usable Git executable is selected. */
  gitMissing: boolean;
  loading: boolean;
  setOpenPanel: (panel: Panel | null) => void;
  setView: (view: View) => void;
  showFile: (path: string, mode: FileFocus["mode"]) => void;
  openRepoFile: (path: string) => Promise<void>;
  revealRepoFile: (path: string) => Promise<void>;
  /** Opens a repository file, or the repository itself without a path, in the chosen editor. */
  openInEditor: (path?: string, line?: number | null) => Promise<void>;
  openDifftool: (source: FileSource) => Promise<void>;
  runMergetool: (path: string) => Promise<boolean>;
  ignorePaths: (patterns: string[]) => Promise<boolean>;
  runActivity: <T>(label: string, detail: string | undefined, run: (id: string) => Promise<T>, cancellable?: boolean, tabId?: string) => Promise<T>;
  cancelActivity: (id: string) => Promise<void>;
  beginActivity: (label: string, detail?: string, progress?: number, tabId?: string) => string;
  endActivity: (id: string) => void;
  loadGitTab: (path: string) => Promise<RepoTab>;
  setActiveTab: (id: string) => void;
  openWelcomeTab: () => void;
  closeTab: (id: string) => void;
  reorderTabs: (fromId: string, toId: string, place: "before" | "after") => void;
  setTabMeta: (id: string, name: string) => void;
  retargetRepoTab: (id: string, path: string, name: string, preserveSession?: boolean) => void;
  changeWorktree: (request: WorktreeRequest, preview: WorktreePreview) => Promise<boolean>;
  revealRepo: () => Promise<void>;
  openTerminal: () => Promise<void>;
  /** Reloads status, branches, and the open working-tree diff for the active repository. */
  refreshRepository: () => Promise<void>;
  ensureBranches: () => Promise<void>;
  ensureHistory: () => Promise<void>;
  loadMoreCommits: () => Promise<void>;
  setHistoryRevs: (revs: string[]) => void;
  setHistoryExpanded: (ids: string[]) => void;
  forgetRecent: (path: string, vcs: VcsKind) => Promise<void>;
  refreshRecents: () => Promise<void>;
  closeRepo: () => void;
  selectChange: (path: string, staged: boolean) => Promise<void>;
  selectCommit: (id: string) => Promise<void>;
  selectCommitFile: (id: string, path: string) => Promise<void>;
  openComparison: (base: CompareRevision, head: CompareRevision) => void;
  swapComparison: () => void;
  closeComparison: () => void;
  retryRevision: (source: "history" | "stash") => Promise<void>;
  selectCompareFile: (path: string) => Promise<void>;
  selectStash: (stash: StashInfo) => Promise<void>;
  selectStashFile: (entryId: string, path: string) => Promise<void>;
  /** Clears the file open in a diff or the Files view's counterpart panes. */
  closeFile: (source: "changes" | "history" | "stash") => void;
  /** Clears the open stash, including its file list. */
  closeStash: () => void;
  /** Clears the open commit, including its file list. */
  closeCommit: () => void;
  stage: (paths: string[]) => Promise<void>;
  unstage: (paths: string[]) => Promise<void>;
  discard: (expected: ReviewedChanges) => Promise<void>;
  applyLines: (path: string, staged: boolean, action: LineAction, lines: LineRef[], fingerprint: string) => Promise<boolean>;
  commit: (message: string, amend?: boolean) => Promise<boolean>;
  commitAndPush: (message: string, amend?: boolean) => Promise<boolean>;
  undoLastCommit: (scope?: HeadScope) => Promise<boolean>;
  checkoutDetached: (oid: string) => Promise<boolean>;
  updateSubmodules: (paths: string[], options?: SubmoduleUpdateOptions) => Promise<boolean>;
  changeSubmodule: (change: SubmoduleChange) => Promise<boolean>;
  checkoutBranch: (fullRef: string) => Promise<void>;
  fetchRemote: (remote?: string) => Promise<void>;
  fetchAllRemotes: () => Promise<void>;
  pullRemote: (remote?: string, rebase?: boolean) => Promise<void>;
  pushRemote: (options?: PushOptions, tabId?: string) => Promise<boolean>;
  publishPrompt: PublishPrompt | null;
  dismissPublish: () => void;
  confirmPublish: () => Promise<void>;
  createBranch: (name: string, switchTo: boolean, start?: string) => Promise<boolean>;
  renameBranch: (name: string, newName: string) => Promise<boolean>;
  setBranchUpstream: (name: string, upstream: string | null) => Promise<boolean>;
  createTag: (name: string, message?: string, target?: string) => Promise<boolean>;
  deleteTag: (name: string, remotes?: readonly string[], owner?: RefDeletionOwner) => Promise<boolean>;
  pushTag: (remote: string, name: string) => Promise<boolean>;
  deleteBranch: (fullRef: string, force?: boolean, owner?: RefDeletionOwner) => Promise<boolean | "unmerged">;
  replayCommits: (action: ReplayAction, commits: readonly { id: string }[], scope: HeadScope) => Promise<boolean>;
  rebaseOnto: (onto: string, label: string, upstream: string | undefined, scope: HeadScope) => Promise<boolean>;
  rebaseInteractive: (onto: string, steps: RebaseStep[], scope: HeadScope) => Promise<boolean>;
  rebaseContinue: () => Promise<boolean>;
  rebaseSkip: () => Promise<boolean>;
  rebaseAbort: () => Promise<boolean>;
  mergeRef: (onto: string, label: string, scope: HeadScope) => Promise<boolean>;
  operationContinue: (message?: string) => Promise<boolean>;
  operationAbort: () => Promise<boolean>;
  changeSparseCheckout: (repoPath: string, request: SparseCheckoutRequest, fingerprint: string, allowIgnoredRemoval: boolean, onActivity?: (id: string) => void) => Promise<SparseCheckoutUpdate | null>;
  changeLfs: (repoPath: string, action: LfsAction, fingerprint: string, onActivity?: (id: string) => void) => Promise<LfsUpdate | null>;
  resolveConflict: (path: string, side: "ours" | "theirs" | "both") => Promise<boolean>;
  saveConflict: (path: string, text: string, fingerprint: string) => Promise<boolean>;
  resetCommit: (oid: string, mode: ResetMode, scope: HeadScope) => Promise<boolean>;
  createPatch: (commit: CommitSummary) => Promise<void>;
  applyPatch: () => Promise<void>;
  addRemote: (name: string, url: string) => Promise<boolean>;
  setRemoteUrl: (name: string, url: string) => Promise<boolean>;
  renameRemote: (name: string, newName: string) => Promise<boolean>;
  setRemotePushUrls: (name: string, urls: string[], fingerprint: string) => Promise<boolean>;
  deleteRemote: (name: string, owner?: RefDeletionOwner) => Promise<boolean>;
  stashSave: (message: string, includeUntracked: boolean, expected?: ReviewedChanges) => Promise<boolean>;
  stashApply: (entryId: string) => Promise<void>;
  stashPop: (entryId: string) => Promise<void>;
  stashDrop: (entryId: string) => Promise<void>;
  updatePrefs: (prefs: AppPrefs) => Promise<AppPrefs>;
  setDiffOptions: (options: { split?: boolean; ignoreWhitespace?: boolean }) => Promise<void>;
  updatePanelLayout: (id: PanelLayoutId, layout: PanelLayout) => void;
}

type ActionKey = {
  [K in keyof GitContextValue]: GitContextValue[K] extends (...args: never[]) => unknown ? K : never;
}[keyof GitContextValue];
export type GitActions = Pick<GitContextValue, ActionKey>;
type GitState = Omit<GitContextValue, ActionKey>;

const NO_COMMITS: CommitSummary[] = [];
const NO_REVS: string[] = [];
const NO_STASHES: StashInfo[] = [];
// The value never changes after mount; components subscribe to the store for
// the fields they read, so an unrelated update does not re-render them.
const GitContext = createContext<Store<GitContextValue> | null>(null);
export { useActivities } from "./activity-context";

export function GitProvider({children}: {children: ReactNode}) {
  const {
    workspace,
    sessions, sessionsRef, operations, publishPrompt, setPublishPrompt, session, retargetRepoTab, patchSession,
    setCommitEditor, clearSubmittedEditor, activeRepoPath, setActiveTab, loadGitTab, reorderTabs, openWelcomeTab,
    closeTab, closeRepo, revealRepo, openTerminal,
  } = useGitWorkspace();
  const {
    activeTab, activeTabId, activeTabIdRef, tabs, tabsRef, prefs, prefsReady, updatePrefs,
    updatePanelLayout, setDiffOptions, openPanel, setOpenPanel, gitMissing, loading, recents,
    refreshRecents, forgetRecent, setTabMeta,
  } = workspace;
  const { runActivity, beginActivity, cancelActivity, endActivity } = useActivityActions();
  const history = useGitHistory({ operations, sessionsRef, patchSession });
  const {
    ensureBranches, loadHistoryPage, ensureHistory, refetchStaleHistory, invalidateHistory, loadMoreCommits, setHistoryRevs, setHistoryExpanded,
  } = history;

  const { refreshRepository, requestChangeDiff, refreshAfterReplay, applySnapshot } = useGitRefresh({
    sessions, operations, sessionsRef, patchSession, invalidateHistory, refetchStaleHistory,
  });

  const setView = useCallback(
    (view: View) => {
      const tabId = activeTabIdRef.current;
      const current = sessionsRef.current[tabId];
      patchSession(tabId, { view });
      if (view === "history" && current && !current.commitsLoaded && !current.commitsLoading) {
        void loadHistoryPage(tabId, true);
      }
    },
    [activeTabIdRef, loadHistoryPage, patchSession, sessionsRef],
  );

  const selectChange = useCallback(
    async (path: string, staged: boolean) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      const previous = sessionsRef.current[tabId]?.changeSelection;
      const samePath = previous?.path === path && previous.staged === staged;
      const selection: ChangeSelection = { type: "change", path, staged };
      patchSession(tabId, {
        view: "changes",
        changeSelection: selection,
        ...(samePath ? {} : { changeDiff: null, changeDiffError: null }),
      });
      await requestChangeDiff(tabId, repoPath, selection);
    },
    [activeRepoPath, activeTabIdRef, patchSession, requestChangeDiff, sessionsRef],
  );

  const {
    selectCommit, selectCommitFile, selectStash, selectStashFile,
    retryRevision, loadComparison, openComparison, swapComparison, closeComparison, selectCompareFile,
  } = useGitRevisionDetails({
    activeRepoPath, operations, sessionsRef, patchSession,
  });

  const closeFile = useCallback(
    (source: "changes" | "history" | "stash") => {
      const tabId = activeTabIdRef.current;
      const current = sessionsRef.current[tabId];
      if (source === "changes") {
        operations.invalidateRead(tabId, "change");
        patchSession(tabId, { changeSelection: null, changeDiff: null, changeDiffError: null });
        return;
      }
      if (source === "stash") {
        const selected = current?.stashSelection;
        if (!selected?.path) return;
        operations.invalidateRead(tabId, "stash");
        patchSession(tabId, {
          stashSelection: { ...selected, path: undefined },
          stashDiff: null, stashDiffError: null,
        });
        return;
      }
      operations.invalidateRead(tabId, "history");

      if (current?.comparison) {
        patchSession(tabId, {
          comparison: { ...current.comparison, path: null },
          historyDiff: null, historyDiffError: null,
        });
        return;
      }
      const selected = current?.historySelection;
      if (!selected?.path) return;
      patchSession(tabId, {
        historySelection: { type: "commit", id: selected.id },
        historyDiff: null, historyDiffError: null,
      });
    },
    [activeTabIdRef, operations, patchSession, sessionsRef],
  );

  const closeStash = useCallback(() => {
    const tabId = activeTabIdRef.current;
    operations.invalidateRead(tabId, "stash");
    patchSession(tabId, { stashSelection: null, stashDetails: null, stashDiff: null, stashDiffError: null });
  }, [activeTabIdRef, operations, patchSession]);

  const closeCommit = useCallback(() => {
    const tabId = activeTabIdRef.current;
    operations.invalidateRead(tabId, "history");

    patchSession(tabId, {
      historySelection: null,
      historyDiff: null, historyDiffError: null,
      commitDetails: null,
      comparison: null,
    });
  }, [activeTabIdRef, operations, patchSession]);

  const runMutation = useCallback<GitMutation>(
    async (label, action, success, options) => {
      const tabId = options?.tabId ?? activeTabIdRef.current;
      const tab = tabsRef.current.find((item) => item.id === tabId);
      const repoPath = tab?.kind === "repo" ? tab.path : null;
      if (!repoPath) return false;
      return operations.write(tabId, false, async (ownsSession) => {
        const current = sessionsRef.current[tabId];
        try {
          const result = await runActivity(label, current?.snapshot?.repo.name, async (activityId) => {
            // Reserving a cancellable activity can outlive the queued write's tab.
            if (!ownsSession()) return null;
            options?.onActivity?.(activityId);
            return action(repoPath, activityId);
          }, options?.cancellable, tabId);
          if (!result) return false;
          if (!ownsSession()) return true;
          applySnapshot(tabId, repoPath, result, { kind: "mutation", paths: options?.paths });
          if (success) toast.success(success);
          return true;
        } catch (error) {
          if (isCancelled(error)) toast.info(t("operations.cancelled", { value: label }));
          else reportError(error);
          return false;
        }
      });
    },
    [activeTabIdRef, applySnapshot, operations, runActivity, sessionsRef, tabsRef],
  );

  const discard = useCallback(
    async (expected: ReviewedChanges) => {
      const paths = expected.files.map(file => file.unstaged.path);
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(
        t("operations.discarding_changes"),
        (repoPath) => reviewedWrite(gitApi.discardPaths(repoPath, expected)),
        t("operations.discarded_changes"),
        { paths },
      );
      if (!ok || !ownsSession()) return;
      const selected = sessionsRef.current[tabId]?.changeSelection;
      if (selected && paths.includes(selected.path)) {
        patchSession(tabId, { changeSelection: null, changeDiff: null, changeDiffError: null });
      }
    },
    [activeTabIdRef, operations, patchSession, runMutation, sessionsRef],
  );

  const mutations = useGitMutations(runMutation);

  const commitDraftNonce = useRef(0);
  const undoLastCommit = useCallback(async (scope?: HeadScope) => {
    const tabId = scope?.tabId ?? activeTabIdRef.current;
    const snapshot = sessionsRef.current[tabId]?.snapshot;
    const expected = reviewedHead(scope ?? captureHead(tabId, snapshot), tabId, snapshot);
    if (!expected) {
      toast.error(t("operations.undo_unavailable"));
      return false;
    }
    const ownsSession = operations.owner(tabId);
    let message = "";
    const ok = await runMutation(
      t("operations.undoing_the_last_commit"),
      async repoPath => {
        const undone = await gitApi.undoLastCommit(repoPath, expected);
        message = undone.message;
        return undone.snapshot;
      },
      t("operations.undid_the_last_commit_its_changes_are_staged"),
      { tabId },
    );
    if (ok && ownsSession()) {
      commitDraftNonce.current += 1;
      patchSession(tabId, {
        view: "changes",
        commitDraft: { text: message, nonce: commitDraftNonce.current },
      });
    }
    return ok;
  }, [activeTabIdRef, operations, patchSession, runMutation, sessionsRef]);

  const commit = useCallback(
    async (message: string, amend = false) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const session = sessionsRef.current[tabId];
      if (!session) return false;
      const submission = commitEditorSubmission(session, message);
      let created: HeadScope | undefined;
      const ok = await runMutation(
        amend ? t("operations.amending_commit") : t("operations.creating_commit"),
        async repoPath => {
          const result = await gitApi.commit(repoPath, message, amend);
          created = captureHead(tabId, result);
          return result;
        },
        undefined, { tabId },
      );
      if (ok && ownsSession()) {
        clearSubmittedEditor(tabId, submission);
        if (amend) toast.success(t("operations.amended_commit"));
        else if (created) toast.success(t("operations.created_commit"), {
          action: repositoryUndoAction(created, ownsSession, undoLastCommit),
        });
      }
      return ok;
    },
    [activeTabIdRef, clearSubmittedEditor, operations, runMutation, sessionsRef, undoLastCommit],
  );

  // A failed command can leave conflicts. Refresh its original session even
  // if focus moved, but never a newer session that reused the same tab ID.
  const runWithRecovery = useCallback<GitMutation>(
    async (label, action, success, options) => {
      const tabId = options?.tabId ?? activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(label, action, success, options);
      if (!ownsSession()) return false;
      if (!ok) await refreshAfterReplay(tabId);
      return ok;
    },
    [activeTabIdRef, operations, refreshAfterReplay, runMutation],
  );

  const updateSubmodules = useCallback(
    (paths: string[], options?: SubmoduleUpdateOptions) => {
      const tabId = activeTabIdRef.current;
      const label = paths.length === 1 ? t("operations.updating_submodule", { value: paths[0] }) : t("operations.updating_submodules");
      return runWithRecovery(
        label,
        (repoPath, activityId) => gitApi.updateSubmodules(repoPath, paths, activityId, options),
        paths.length === 1 ? t("operations.updated", { value: paths[0] }) : t("operations.updated_submodules"),
        { cancellable: true, tabId },
      );
    },
    [activeTabIdRef, runWithRecovery],
  );

  const refs = useGitRefs({ operations, sessionsRef, patchSession, runMutation, history, loadComparison });
  const { fetchRemote, fetchAllRemotes, pullRemote, pushRemote } = useGitRemotes({
    operations, sessionsRef, activeRepoPath, patchSession, invalidateHistory,
    runMutation, setPublishPrompt, ensureBranches, refreshAfterReplay,
  });

  const commitAndPush = useCallback(async (message: string, amend = false) => {
    const tabId = activeTabIdRef.current;
    const ownsSession = operations.owner(tabId);
    const snapshot = sessionsRef.current[tabId]?.snapshot;
    const branch = checkedOutBranch(snapshot);
    const remote = primaryRemote(snapshot);
    if (!branch) {
      toast.error(t("operations.cannot_push_while_head_is_detached"));
      return false;
    }
    if (!remote) {
      toast.error(t("operations.add_a_remote_before_pushing"));
      return false;
    }
    if (!await commit(message, amend) || !ownsSession()) return false;
    return pushRemote({ remote, expectedBranch: branch }, tabId);
  }, [activeTabIdRef, commit, operations, pushRemote, sessionsRef]);

  const dismissPublish = useCallback(() => setPublishPrompt(null), [setPublishPrompt]);

  const publishPromptRef = useRef(publishPrompt);
  useLayoutEffect(() => {
    publishPromptRef.current = publishPrompt;
  }, [publishPrompt]);

  const confirmPublish = useCallback(async () => {
    const prompt = publishPromptRef.current;
    if (!prompt) return;
    setPublishPrompt(null);
    await pushRemote({ remote: prompt.remote, setUpstream: true, expectedBranch: prompt.branch }, prompt.tabId);
  }, [pushRemote, setPublishPrompt]);

  const replay = useGitReplay(activeTabIdRef, sessionsRef, runMutation, runWithRecovery, clearSubmittedEditor);

  const worktrees = useGitWorktreeActions({ runWithRecovery, retargetRepoTab });

  const resetCommit = useCallback(
    async (oid: string, mode: ResetMode, scope: HeadScope) => {
      const expected = reviewedHead(scope, activeTabIdRef.current, sessionsRef.current[scope.tabId]?.snapshot);
      if (!expected) return false;
      const shortId = oid.slice(0, 7);
      return runMutation(
        t("operations.resetting_to", { value: shortId }),
        repoPath => gitApi.resetToCommit(repoPath, oid, mode, expected),
        t("operations.reset_to", { value: mode, value2: shortId }),
        { tabId: scope.tabId },
      );
    },
    [activeTabIdRef, runMutation, sessionsRef],
  );

  const pickPatch = usePathPicker();
  const createPatch = useCallback(
    async (commit: CommitSummary) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      const ownsSession = operations.owner(tabId);
      const dest = await pickPatch("save", {
        title: t("operations.save_patch"),
        defaultPath: patchFileName(commit),
        filters: [{ name: t("operations.patch"), extensions: ["patch"] }],
      }, ownsSession);
      if (!dest) return;
      try {
        await runActivity(
          t("operations.creating_patch"),
          sessionsRef.current[tabId]?.snapshot?.repo.name,
          () => gitApi.writeCommitPatch(repoPath, commit.id, dest),
          false,
          tabId,
        );
        toast.success(t("operations.saved_patch"));
      } catch (error) {
        reportError(error);
      }
    },
    [activeRepoPath, activeTabIdRef, operations, pickPatch, runActivity, sessionsRef],
  );

  const applyPatch = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const ownsSession = operations.owner(tabId);
    const selected = await pickPatch("file", {
      title: t("operations.apply_patch"),
      filters: [{ name: t("operations.patch"), extensions: ["patch", "diff"] }],
    }, ownsSession);
    if (!selected) return;
    await runWithRecovery(
      t("operations.applying_patch"),
      (repoPath) => gitApi.applyPatch(repoPath, selected),
      t("operations.applied_patch"),
      { tabId },
    );
  }, [activeTabIdRef, operations, pickPatch, runWithRecovery]);

  const fileFocusNonce = useRef(0);
  const showFile = useCallback(
    (path: string, mode: FileFocus["mode"]) => {
      fileFocusNonce.current += 1;
      patchSession(activeTabIdRef.current, {
        view: "files",
        fileFocus: { path, mode, nonce: fileFocusNonce.current },
      });
    },
    [activeTabIdRef, patchSession],
  );

  const { openRepoFile, revealRepoFile, openInEditor, openDifftool } =
    useMemo(() => createGitFileActions(activeRepoPath), [activeRepoPath]);

  useEffect(() => subscribeNativeEvent<{ message: string }>("tool-error", ({ message }) => {
    toast.error(message);
  }), []);

  /** Refetches the diffs on screen, e.g. after the whitespace option changes. */
  const reloadDiffs = useCallback(async () => {
    const repoPath = activeRepoPath();
    const tabId = activeTabIdRef.current;
    const current = sessionsRef.current[tabId];
    if (!repoPath || !current) return;
    const jobs: Promise<void>[] = [];
    if (current.changeSelection) jobs.push(requestChangeDiff(tabId, repoPath, current.changeSelection));
    if ((current.comparison?.path || (!current.comparison && current.historySelection?.path)) && !current.historyDiff?.binary) {
      jobs.push(retryRevision("history"));
    }
    if (current.stashSelection?.path && !current.stashDiff?.binary) jobs.push(retryRevision("stash"));
    await Promise.all(jobs);
  }, [activeRepoPath, activeTabIdRef, sessionsRef, requestChangeDiff, retryRevision]);

  // Revalidate cached panes on activation without eagerly loading background tabs.
  const hasSession = !!session;
  useLayoutEffect(() => {
    if (!prefsReady || !hasSession || activeTabIdRef.current !== activeTabId) return;
    const previous = sessionsRef.current[activeTabId]?.diffWhitespace;
    if (previous === prefs.diffIgnoreWhitespace) return;
    patchSession(activeTabId, { diffWhitespace: prefs.diffIgnoreWhitespace });
    if (previous !== undefined) void reloadDiffs();
  }, [activeTabId, activeTabIdRef, hasSession, sessionsRef, patchSession, prefsReady, prefs.diffIgnoreWhitespace, reloadDiffs]);

  const store = usePublishedStore<GitContextValue>({
    recents,
    tabs,
    activeTabId,
    activeTab,
    snapshot: session?.snapshot ?? null,
    commits: session?.commits ?? NO_COMMITS,
    commitsHasMore: session?.commitsHasMore ?? true,
    commitsLoading: session?.commitsLoading ?? false,
    commitsError: session?.commitsError,
    historyRevs: session?.historyRevs ?? NO_REVS,
    historyExpanded: session?.historyExpanded ?? null,
    view: session?.view ?? "changes",
    changeSelection: session?.changeSelection ?? null,
    historySelection: session?.historySelection ?? null,
    changeDiff: session?.changeDiff ?? null,
    changeDiffError: session?.changeDiffError ?? null,
    historyDiff: session?.historyDiff ?? null,
    historyDiffError: session?.historyDiffError ?? null,
    commitDetails: session?.commitDetails ?? null,
    comparison: session?.comparison ?? null,
    stashSelection: session?.stashSelection ?? null,
    stashDetails: session?.stashDetails ?? null,
    stashDiff: session?.stashDiff ?? null,
    stashDiffError: session?.stashDiffError ?? null,
    stashes: session?.snapshot?.stashes ?? NO_STASHES,
    fileFocus: session?.fileFocus ?? null,
    commitDraft: session?.commitDraft ?? null,
    commitEditor: session?.commitEditor ?? null,
    openPanel,
    prefs,
    prefsReady,
    gitMissing,
    loading,
    publishPrompt,
    ...mutations,
    ...replay,
    setCommitEditor,
    setView,
    setOpenPanel,
    showFile,
    openRepoFile,
    revealRepoFile,
    openInEditor,
    openDifftool,
    runActivity,
    cancelActivity,
    beginActivity,
    endActivity,
    setActiveTab,
    loadGitTab,
    openWelcomeTab,
    closeTab,
    reorderTabs,
    setTabMeta,
    retargetRepoTab,
    revealRepo,
    openTerminal,
    refreshRepository,
    ensureBranches,
    ensureHistory,
    loadMoreCommits,
    setHistoryRevs,
    setHistoryExpanded,
    forgetRecent,
    refreshRecents,
    closeRepo,
    selectChange,
    selectCommit,
    selectCommitFile,
    openComparison,
    swapComparison,
    closeComparison,
    selectCompareFile,
    retryRevision,
    selectStash,
    selectStashFile,
    closeFile,
    closeStash,
    closeCommit,
    discard,
    commit,
    commitAndPush,
    undoLastCommit,
    ...refs,
    ...worktrees,
    updateSubmodules,
    fetchRemote,
    fetchAllRemotes,
    pullRemote,
    pushRemote,
    dismissPublish,
    confirmPublish,
    resetCommit,
    createPatch,
    applyPatch,
    updatePrefs,
    setDiffOptions,
    updatePanelLayout,
  });
  return <GitContext.Provider value={store}>{children}</GitContext.Provider>;
}

function useGitStore() {
  const store = useContext(GitContext);
  if (!store) throw new Error("GitProvider is required");
  return store;
}

export function useGitPick<K extends keyof GitContextValue>(keys: readonly K[]) {
  return useStorePick(useGitStore(), keys);
}

/** Select a primitive or a stable reference. Results are compared with Object.is. */
export function useGitSelect<T>(selector: (state: GitState) => T): T {
  return useStoreSelector(useGitStore(), selector);
}

function patchFileName(commit: CommitSummary) {
  const slug = (commit.summary || commit.shortId)
    .toLowerCase()
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `${commit.shortId}-${slug || "commit"}.patch`;
}
