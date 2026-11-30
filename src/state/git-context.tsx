import { useWorkspaceSelect, type Panel } from "./workspace-context";
import { reportError } from "./repository-error";
import { useActivityActions } from "./activity-context";
import { createStore, shallowEqual, type Store } from "./store";
import { RepositoryOperations } from "./repository-operations";
import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { joinRoot } from "@/lib/file-search";
import { toast } from "sonner";
import { t } from "@/i18n";
import { emptyBinaryDiff, errorMessage, expandHistoryRevs, gitApi, isCancelled } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import type { SparseCheckoutRequest, SparseCheckoutOutcome, SparseCheckoutUpdate } from "@/types/sparse-checkout";
import type { LfsAction, LfsOutcome, LfsUpdate } from "@/types/lfs";
import { normalizeRepoPath, sameRepoPath } from "@/lib/format";
import { DEFAULT_HISTORY_EXPANDED, renamedRemoteViews } from "@/lib/remote-refs";
import { repositoryUndoAction } from "@/state/repository-actions";
import { canClearCommitEditor, commitEditorSubmission, editCommitEditor, type CommitEditorState } from "@/state/commit-editor";
import type { BranchDeletionOwner } from "@/lib/branch-deletion";
import { diffOptions } from "@/lib/prefs";
import {
  COMMIT_PAGE,
  WELCOME_TAB_ID,
  defaultFetchRemote,
  emptySession,
  findRepoTab,
  placeOpenedRepoTab,
  primaryRemote,
  reorderAppTabs,
  relocatedSession,
  repoNameFromPath,
  tabFromPath,
  tabFromSnapshot,
  type AppTab,
  type ChangeSelection,
  type CommitDraft,
  type FileFocus,
  type HistorySelection,
  type PublishPrompt,
  type RepoSession,
  type RepoTab,
  type ResetMode,
  type StashSelection,
  type VcsKind,
  type View,
} from "@/state/session";
import { reconcileChangeSelection } from "@/state/change-selection";
import {
  historyGraphChanged,
  isStatusRefresh,
  keepRemoteBranches,
  mergeRefreshHint,
  sameDiff,
  sameRevs,
  sameSnapshot,
  shouldReloadWorkdirDiff,
  shouldRefreshBinaryDiff,
  type RefreshHint,
} from "@/state/snapshot-compare";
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
  StashDetails,
  StashInfo,
  StatusSnapshot,
  SubmoduleChange,
  SubmoduleUpdateOptions,
  WorkspaceSnapshot,
  WorktreeRequest,
  WorktreePreview,
  WorktreeChange,
} from "@/types/git";

export { COMMIT_PAGE, WELCOME_TAB_ID, defaultFetchRemote, primaryRemote };
export type { Panel } from "./workspace-context";
export type RepoKindPrompt = {
  path: string;
  gitPath: string;
  client: string;
  port: string;
  root: string;
};
export type { AppTab, PublishPrompt, RepoTab, ResetMode, StashSelection, View };

function afterPaint() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

interface GitContextValue {
  recents: RecentRepo[];
  tabs: AppTab[];
  activeTabId: string;
  activeTab: AppTab;
  snapshot: WorkspaceSnapshot | null;
  commits: CommitSummary[];
  commitsHasMore: boolean;
  commitsLoading: boolean;
  historyRevs: string[];
  historyExpanded: string[] | null;
  view: View;
  changeSelection: ChangeSelection | null;
  historySelection: HistorySelection | null;
  changeDiff: FileDiff | null;
  historyDiff: FileDiff | null;
  commitDetails: CommitDetails | null;
  comparison: RevisionComparison | null;
  stashSelection: StashSelection | null;
  stashDetails: StashDetails | null;
  stashDiff: FileDiff | null;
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
  /** A folder that is both a Git repository and a Perforce workspace. */
  kindPrompt: RepoKindPrompt | null;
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
  setActiveTab: (id: string) => void;
  openWelcomeTab: () => void;
  closeTab: (id: string) => void;
  reorderTabs: (fromId: string, toId: string, place: "before" | "after") => void;
  openFolder: () => Promise<void>;
  openPath: (path: string, vcs?: VcsKind) => Promise<void>;
  chooseRepoKind: (vcs: VcsKind) => void;
  dismissRepoKind: () => void;
  setTabMeta: (id: string, name: string) => void;
  retargetRepoTab: (id: string, path: string, name: string, preserveSession?: boolean) => void;
  changeWorktree: (request: WorktreeRequest, preview: WorktreePreview) => Promise<boolean>;
  cloneRepository: (url: string, destination: string, onActivity?: (id: string) => void) => Promise<boolean>;
  revealRepo: () => Promise<void>;
  openTerminal: () => Promise<void>;
  /** Reloads status, branches, and the open working-tree diff for the active repository. */
  refreshRepository: () => Promise<void>;
  ensureBranches: () => Promise<void>;
  ensureHistory: () => Promise<void>;
  loadMoreCommits: () => Promise<void>;
  setHistoryRevs: (revs: string[]) => void;
  setHistoryExpanded: (ids: string[]) => void;
  forgetRecent: (path: string) => Promise<void>;
  refreshRecents: () => Promise<void>;
  closeRepo: () => void;
  selectChange: (path: string, staged: boolean) => Promise<void>;
  selectCommit: (id: string) => Promise<void>;
  selectCommitFile: (id: string, path: string) => Promise<void>;
  openComparison: (base: CompareRevision, head: CompareRevision) => void;
  swapComparison: () => void;
  closeComparison: () => void;
  selectCompareFile: (path: string) => Promise<void>;
  selectStash: (stash: StashInfo) => Promise<void>;
  selectStashFile: (id: string, path: string) => Promise<void>;
  /** Clears the file open in a diff or the Files view's counterpart panes. */
  closeFile: (source: "changes" | "history" | "stash") => void;
  /** Clears the open stash, including its file list. */
  closeStash: () => void;
  /** Clears the open commit, including its file list. */
  closeCommit: () => void;
  stage: (paths: string[]) => Promise<void>;
  unstage: (paths: string[]) => Promise<void>;
  discard: (paths: string[]) => Promise<void>;
  applyLines: (path: string, staged: boolean, action: LineAction, lines: LineRef[], fingerprint: string) => Promise<boolean>;
  commit: (message: string, amend?: boolean) => Promise<boolean>;
  commitAndPush: (message: string, amend?: boolean) => Promise<boolean>;
  undoLastCommit: (tabId?: string) => Promise<boolean>;
  checkoutDetached: (oid: string) => Promise<boolean>;
  updateSubmodules: (paths: string[], options?: SubmoduleUpdateOptions) => Promise<boolean>;
  changeSubmodule: (change: SubmoduleChange) => Promise<boolean>;
  checkoutBranch: (name: string) => Promise<void>;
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
  deleteTag: (name: string) => Promise<boolean>;
  pushTag: (remote: string, name: string) => Promise<boolean>;
  deleteRemoteTag: (remote: string, name: string) => Promise<boolean>;
  deleteBranch: (name: string, force?: boolean, owner?: BranchDeletionOwner) => Promise<boolean | "unmerged">;
  revertCommit: (oid: string, tabId?: string) => Promise<boolean>;
  cherryPickCommit: (oid: string, tabId?: string) => Promise<boolean>;
  rebaseOnto: (onto: string, label: string, upstream?: string) => Promise<boolean>;
  rebaseInteractive: (onto: string, steps: RebaseStep[]) => Promise<boolean>;
  rebaseContinue: () => Promise<boolean>;
  rebaseSkip: () => Promise<boolean>;
  rebaseAbort: () => Promise<boolean>;
  mergeRef: (onto: string, label: string) => Promise<boolean>;
  operationContinue: (message?: string) => Promise<boolean>;
  operationAbort: () => Promise<boolean>;
  changeSparseCheckout: (repoPath: string, request: SparseCheckoutRequest, fingerprint: string, allowIgnoredRemoval: boolean, onActivity?: (id: string) => void) => Promise<SparseCheckoutUpdate | null>;
  changeLfs: (repoPath: string, action: LfsAction, fingerprint: string, onActivity?: (id: string) => void) => Promise<LfsUpdate | null>;
  resolveConflict: (path: string, side: "ours" | "theirs" | "both") => Promise<boolean>;
  saveConflict: (path: string, text: string) => Promise<boolean>;
  resetCommit: (oid: string, mode: ResetMode) => Promise<boolean>;
  createPatch: (commit: CommitSummary) => Promise<void>;
  applyPatch: () => Promise<void>;
  addRemote: (name: string, url: string) => Promise<boolean>;
  setRemoteUrl: (name: string, url: string) => Promise<boolean>;
  renameRemote: (name: string, newName: string) => Promise<boolean>;
  setRemotePushUrls: (name: string, urls: string[], fingerprint: string) => Promise<boolean>;
  deleteRemote: (name: string) => Promise<boolean>;
  stashSave: (message: string, includeUntracked: boolean, paths?: string[]) => Promise<boolean>;
  stashApply: (id: string) => Promise<void>;
  stashPop: (id: string) => Promise<void>;
  stashDrop: (id: string) => Promise<void>;
  updatePrefs: (prefs: AppPrefs) => Promise<AppPrefs>;
  setDiffOptions: (options: { split?: boolean; ignoreWhitespace?: boolean; ignoreLineEndings?: boolean; fullContext?: boolean }) => Promise<void>;
  updatePanelLayout: (id: PanelLayoutId, layout: PanelLayout) => void;
}

type ActionKey = {
  [K in keyof GitContextValue]: GitContextValue[K] extends (...args: never[]) => unknown ? K : never;
}[keyof GitContextValue];
type GitActions = Pick<GitContextValue, ActionKey>;
type GitState = Omit<GitContextValue, ActionKey>;

const OPERATION_FINISHED: Record<string, string> = {
  get merge() { return t("operations.merge_finished"); },
  get rebase() { return t("operations.rebase_finished"); },
  get "cherry-pick"() { return t("operations.cherry_pick_finished"); },
  get revert() { return t("operations.revert_finished"); },
};

const NO_COMMITS: CommitSummary[] = [];
const NO_REVS: string[] = [];
const NO_STASHES: StashInfo[] = [];
// The value never changes after mount; components subscribe to the store for
// the fields they read, so an unrelated update does not re-render them.
const GitContext = createContext<{ store: Store<GitState>; actions: GitActions } | null>(null);
export { useActivities } from "./activity-context";

export function GitProvider({children}: {children: ReactNode}) {
  const {
    activeTab, activeTabId, activeTabIdRef, tabs, tabsRef, commitTabs, commitActiveTabId,
    prefs, prefsRef, prefsReady, updatePrefs, updatePanelLayout, setDiffOptions, openPanel, setOpenPanel, gitMissing,
    loading, recents, refreshRecents, forgetRecent, setTabMeta, retargetRepoTab: retargetTab,
    savedHistory, saveHistory,
  } = useWorkspaceSelect(state => state);
  const {runActivity, beginActivity, patchActivity, cancelActivity, endActivity} = useActivityActions();
  const [sessions, setSessions] = useState<Record<string, RepoSession>>({});
  const sessionsRef = useRef(sessions);
  const [operations] = useState(() => new RepositoryOperations());
  const openingPathsRef = useRef(new Set<string>());
  const [publishPrompt, setPublishPrompt] = useState<PublishPrompt | null>(null);
  const [kindPrompt, setKindPromptState] = useState<RepoKindPrompt | null>(null);
  const kindPromptRef = useRef<RepoKindPrompt | null>(null);
  const refreshAfterReplayRef = useRef<(tabId?: string) => Promise<void>>(async () => {});

  // The refs are the source of truth for callbacks. Every update is computed
  // from them and handed to React as a plain value, so a render that skips a
  // pending transition can never roll them back.
  const commitSessions = useCallback((next: Record<string, RepoSession>) => {
    sessionsRef.current = next;
    setSessions(next);
  }, []);
  const session = activeTab.kind === "repo" ? sessions[activeTab.id] : undefined;

  const syncTabMeta = useCallback(
    (tabId: string, snapshot: WorkspaceSnapshot) => {
      const current = tabsRef.current;
      const { path, name, currentBranch: branch, isDetached } = snapshot.repo;
      const index = current.findIndex((tab) => tab.id === tabId);
      const tab = current[index];
      if (!tab || tab.kind !== "repo") return;
      if (
        tab.path === path &&
        tab.name === name &&
        tab.branch === branch &&
        tab.isDetached === isDetached
      ) {
        return;
      }
      const next = [...current];
      next[index] = { ...tab, path, name, branch, isDetached };
      commitTabs(next);
    },
    [commitTabs, tabsRef],
  );

  const setKindPrompt = useCallback((next: RepoKindPrompt | null) => {
    kindPromptRef.current = next;
    setKindPromptState(next);
  }, []);

  const retargetRepoTab = useCallback((id: string, path: string, name: string, preserveSession = false) => {
    const moved = retargetTab(id, path, name, preserveSession);
    if (!moved || id === moved.replacement.id) return;
    operations.close(id);
    setPublishPrompt(prompt => prompt?.tabId === id ? null : prompt);
    const { [id]: previous, ...rest } = sessionsRef.current;
    if (!previous) return;
    if (preserveSession && !moved.duplicate) rest[moved.replacement.id] = relocatedSession(previous, path, name);
    commitSessions(rest);
  }, [commitSessions, operations, retargetTab]);

  const newSession = useCallback((path: string) => {
    const { revs, expanded } = savedHistory(path);
    return emptySession(path, revs, expanded);
  }, [savedHistory]);

  // Restored Git tabs can receive watcher events before they are first activated.
  useLayoutEffect(() => {
    const missing = tabs.filter((tab): tab is RepoTab => tab.kind === "repo" && tab.vcs === "git" && !sessionsRef.current[tab.id]);
    if (!missing.length) return;
    const next = { ...sessionsRef.current };
    for (const tab of missing) {
      next[tab.id] = newSession(tab.path);
    }
    commitSessions(next);
  }, [tabs, commitSessions, newSession]);

  const patchSession = useCallback(
    (
      tabId: string,
      patch: Partial<RepoSession>,
      isCurrent?: () => boolean,
    ) => {
      if (isCurrent && !isCurrent()) return;
      const current = sessionsRef.current;
      const existing = current[tabId];
      if (!existing) return;
      commitSessions({ ...current, [tabId]: { ...existing, ...patch } });
      if (patch.snapshot) syncTabMeta(tabId, patch.snapshot);
    },
    [commitSessions, syncTabMeta],
  );

  const setCommitEditor = useCallback((tabId: string, edit: CommitEditorState) => {
    const session = sessionsRef.current[tabId];
    if (session) patchSession(tabId, { commitEditor: editCommitEditor(session, edit) });
  }, [patchSession]);

  const clearSubmittedEditor = useCallback((tabId: string, submission: ReturnType<typeof commitEditorSubmission>) => {
    if (canClearCommitEditor(sessionsRef.current[tabId], submission)) {
      patchSession(tabId, { commitEditor: null, commitDraft: null });
    }
  }, [patchSession]);

  const activeRepoPath = useCallback(() => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    return tab?.kind === "repo" ? tab.path : null;
  }, [activeTabIdRef, tabsRef]);

  const hydrateRepo = useCallback(
    async (tabId: string) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      if (!tab || tab.kind !== "repo" || tab.vcs === "perforce") return;
      if (sessionsRef.current[tabId]?.snapshot) return;

      const pendingKey = normalizeRepoPath(tab.path);
      if (openingPathsRef.current.has(pendingKey)) return;
      openingPathsRef.current.add(pendingKey);
      const valid = operations.read(tabId);
      try {
        const snapshot = await runActivity(
          t("operations.opening_repository"),
          tab.path,
          () => gitApi.openRepository(tab.path),
          false,
          tabId,
        );
        if (!valid() || !tabsRef.current.some((item) => item.id === tabId)) return;
        const current = sessionsRef.current;
        commitSessions({
          ...current,
          [tabId]: {
            ...(current[tabId] ??
              newSession(snapshot.repo.path)),
            snapshot,
          },
        });
        syncTabMeta(tabId, snapshot);
        await refreshRecents();
      } catch (error) {
        reportError(error);
      } finally {
        openingPathsRef.current.delete(pendingKey);
      }
    },
    [commitSessions, newSession, operations, refreshRecents, runActivity, syncTabMeta, tabsRef],
  );

  const setActiveTab = useCallback(
    (id: string) => {
      commitActiveTabId(id);
      void hydrateRepo(id);
    },
    [commitActiveTabId, hydrateRepo],
  );

  useEffect(() => {
    if (loading) return;
    void hydrateRepo(activeTabId);
  }, [activeTabId, hydrateRepo, loading]);

  const openGitPath = useCallback(async (path: string) => {
    const existing = findRepoTab(tabsRef.current, path, "git");
    if (existing) {
      const next = placeOpenedRepoTab(tabsRef.current, existing);
      if (next !== tabsRef.current) commitTabs(next);
      setActiveTab(existing.id);
      return;
    }

    const pendingKey = `git\n${normalizeRepoPath(path)}`;
    if (openingPathsRef.current.has(pendingKey)) return;
    openingPathsRef.current.add(pendingKey);
    try {
      const snapshot = await runActivity(t("operations.opening_repository"), path, () =>
        gitApi.openRepository(path),
      );
      const tab = findRepoTab(tabsRef.current, snapshot.repo.path, "git") ?? tabFromSnapshot(snapshot);
      const current = sessionsRef.current;
      commitSessions({
        ...current,
        [tab.id]: {
          ...(current[tab.id] ??
            newSession(snapshot.repo.path)),
          snapshot,
        },
      });
      const nextTabs = placeOpenedRepoTab(tabsRef.current, tab);
      if (nextTabs !== tabsRef.current) commitTabs(nextTabs);
      commitActiveTabId(tab.id);
      await refreshRecents();
    } catch (error) {
      reportError(error);
    } finally {
      openingPathsRef.current.delete(pendingKey);
    }
  }, [commitActiveTabId, commitSessions, commitTabs, newSession, refreshRecents, runActivity, setActiveTab, tabsRef]);

  const openPerforcePath = useCallback((path: string) => {
    const existing = findRepoTab(tabsRef.current, path, "perforce");
    if (existing) {
      const next = placeOpenedRepoTab(tabsRef.current, existing);
      if (next !== tabsRef.current) commitTabs(next);
      setActiveTab(existing.id);
      return;
    }
    const tab = tabFromPath(path, undefined, "perforce");
    const nextTabs = placeOpenedRepoTab(tabsRef.current, tab);
    if (nextTabs !== tabsRef.current) commitTabs(nextTabs);
    commitActiveTabId(tab.id);
  }, [commitActiveTabId, commitTabs, setActiveTab, tabsRef]);

  const openPath = useCallback(async (path: string, vcs?: VcsKind) => {
    if (vcs === "git") {
      await openGitPath(path);
      return;
    }
    if (vcs === "perforce") {
      openPerforcePath(path);
      return;
    }
    const pendingKey = `detect\n${normalizeRepoPath(path)}`;
    if (openingPathsRef.current.has(pendingKey)) return;
    openingPathsRef.current.add(pendingKey);
    try {
      const detected = await runActivity(t("operations.opening_repository"), path, () =>
        p4Api.detectRepository(path),
      );
      if (detected.kind === "git") {
        await openGitPath(detected.path);
        return;
      }
      if (detected.kind === "perforce") {
        openPerforcePath(detected.connection.root || path);
        return;
      }
      if (detected.kind === "ambiguous") {
        setKindPrompt({
          path: detected.path,
          gitPath: detected.gitPath,
          client: detected.connection.client,
          port: detected.connection.port,
          root: detected.connection.root || path,
        });
        return;
      }
      toast.error(t("operations.no_git_repository_or_perforce_workspace_found_at", { value: path }));
    } catch (error) {
      reportError(error);
    } finally {
      openingPathsRef.current.delete(pendingKey);
    }
  }, [openGitPath, openPerforcePath, runActivity, setKindPrompt]);

  const chooseRepoKind = useCallback((vcs: VcsKind) => {
    const prompt = kindPromptRef.current;
    setKindPrompt(null);
    if (!prompt) return;
    if (vcs === "git") void openGitPath(prompt.gitPath);
    else openPerforcePath(prompt.root);
  }, [openGitPath, openPerforcePath, setKindPrompt]);

  const dismissRepoKind = useCallback(() => setKindPrompt(null), [setKindPrompt]);

  const openFolder = useCallback(async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: t("operations.open_local_repository"),
    });
    if (typeof selected === "string") {
      await openPath(selected);
    }
  }, [openPath]);

  const cloneRepository = useCallback(
    async (url: string, destination: string, onActivity?: (id: string) => void) => {
      try {
        const path = await runActivity(
          t("operations.cloning_repository"),
          url.trim(),
          (activityId) => {
            onActivity?.(activityId);
            return gitApi.cloneRepository(url, destination, activityId);
          },
          true,
        );
        await openPath(path, "git");
        return true;
      } catch (error) {
        if (isCancelled(error)) toast.info(t("operations.cancelled_cloning_repository"));
        else reportError(error);
        return false;
      }
    },
    [openPath, runActivity],
  );

  const reorderTabs = useCallback(
    (fromId: string, toId: string, place: "before" | "after") => {
      const next = reorderAppTabs(tabsRef.current, fromId, toId, place);
      if (next !== tabsRef.current) commitTabs(next);
    },
    [commitTabs, tabsRef],
  );

  const openWelcomeTab = useCallback(() => {
    const next = tabsRef.current.filter((tab) => tab.kind !== "welcome");
    if (next.length !== tabsRef.current.length) commitTabs(next);
    setActiveTab(WELCOME_TAB_ID);
  }, [commitTabs, setActiveTab, tabsRef]);

  const closeTab = useCallback(
    (id: string) => {
      setPublishPrompt((prompt) => prompt?.tabId === id ? null : prompt);
      const current = tabsRef.current.filter((tab) => tab.kind !== "welcome");
      const closing = current.find((tab) => tab.id === id);
      if (!closing || closing.kind !== "repo") return;
      operations.close(id);
      const index = current.findIndex((tab) => tab.id === id);
      const next = current.filter((tab) => tab.id !== id);
      if (activeTabIdRef.current === id) {
        commitActiveTabId(next[Math.max(0, index - 1)]?.id ?? WELCOME_TAB_ID);
      }
      commitTabs(next);
      if (closing.kind === "repo") {
        const { [id]: _dropped, ...rest } = sessionsRef.current;
        commitSessions(rest);
      }
    },
    [activeTabIdRef, commitActiveTabId, commitSessions, commitTabs, operations, tabsRef],
  );

  const closeRepo = useCallback(() => {
    const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
    if (tab?.kind === "repo") closeTab(tab.id);
  }, [activeTabIdRef, closeTab, tabsRef]);

  const revealRepo = useCallback(async () => {
    const path = activeRepoPath();
    if (!path) return;
    try {
      await gitApi.openInFileManager(path);
    } catch (error) {
      reportError(error);
    }
  }, [activeRepoPath]);

  const openTerminal = useCallback(async () => {
    const path = activeRepoPath();
    if (!path) return;
    try {
      await gitApi.openInTerminal(path);
    } catch (error) {
      reportError(error);
    }
  }, [activeRepoPath]);

  const ensureBranches = useCallback(async (force = false, tabId = activeTabIdRef.current) => {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const repoPath = tab?.kind === "repo" ? tab.path : null;
    const current = sessionsRef.current[tabId];
    if (!repoPath || !current?.snapshot) return;
    if (!force && current.snapshot.branches.remoteLoaded) return;
    try {
      const branches = await gitApi.getBranches(repoPath);
      const snapshot = sessionsRef.current[tabId]?.snapshot;
      if (snapshot !== current.snapshot) return;
      patchSession(tabId, { snapshot: { ...snapshot, branches } });
    } catch (error) {
      reportError(error);
    }
  }, [activeTabIdRef, patchSession, tabsRef]);

  const loadHistoryPage = useCallback(
    async (tabId: string, reset: boolean) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      const repoPath = tab?.kind === "repo" ? tab.path : null;
      const current = sessionsRef.current[tabId];
      if (!repoPath || !current) return;
      if (!reset && (!current.commitsLoaded || current.commitsLoading || !current.commitsHasMore)) {
        return;
      }

      const isCurrent = operations.latestRead(tabId, "commits");
      const skip = reset ? 0 : current.commits.length;
      const revs = expandHistoryRevs(current.historyRevs, current.snapshot?.branches.local);
      patchSession(tabId, { commitsLoading: true });
      try {
        const page = await runActivity(
          reset ? t("operations.loading_history") : t("operations.loading_earlier_history"),
          current.snapshot?.repo.name,
          () => gitApi.getCommits(repoPath, COMMIT_PAGE, skip, undefined, revs, reset ? (commits) => {
            if (isCurrent()) patchSession(tabId, { commits });
          } : undefined, reset ? (branches) => {
            if (!isCurrent()) return;
            const snapshot = sessionsRef.current[tabId]?.snapshot;
            if (snapshot && snapshot.branches === current.snapshot?.branches) {
              patchSession(tabId, { snapshot: { ...snapshot, branches } });
            }
          } : undefined),
          false,
          tabId,
        );
        if (!isCurrent()) return;
        const latest = sessionsRef.current[tabId];
        patchSession(tabId, {
          commits: reset ? page : [...(latest?.commits ?? []), ...page],
          commitsLoaded: true,
          commitsHasMore: page.length === COMMIT_PAGE,
          commitsLoading: false,
        });
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { commitsLoading: false });
        reportError(error);

      }
    },
    [operations, patchSession, runActivity, tabsRef],
  );

  const ensureHistory = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const current = sessionsRef.current[tabId];
    if (!current || current.commitsLoaded || current.commitsLoading) return;
    await loadHistoryPage(tabId, true);
  }, [activeTabIdRef, loadHistoryPage]);

  // For callers that already marked history stale in their own patch. Bumping
  // the read token keeps a page that was in flight from marking it loaded again.
  const refetchStaleHistory = useCallback(
    (tabId: string) => {
      if (sessionsRef.current[tabId]?.view === "history") void loadHistoryPage(tabId, true);
      else {
        operations.invalidateRead(tabId, "commits");
        patchSession(tabId, { commitsLoading: false });
      }
    },
    [operations, loadHistoryPage, patchSession],
  );

  const invalidateHistory = useCallback(
    (tabId: string, reload: boolean) => {
      if (reload) {
        void loadHistoryPage(tabId, true);
        return;
      }
      operations.invalidateRead(tabId, "commits");
      patchSession(tabId, {
        commitsLoaded: false,
        commitsHasMore: true,
        commitsLoading: false,
      });
    },
    [operations, loadHistoryPage, patchSession],
  );

  const loadMoreCommits = useCallback(async () => {
    await loadHistoryPage(activeTabIdRef.current, false);
  }, [activeTabIdRef, loadHistoryPage]);

  const setHistoryRevs = useCallback(
    (revs: string[], tabId = activeTabIdRef.current) => {
      const current = sessionsRef.current[tabId];
      const next = [...new Set(revs.map((rev) => rev.trim()).filter(Boolean))];
      if (!current || sameRevs(current.historyRevs, next)) return;

      patchSession(tabId, {
        historyRevs: next,
        commitsLoaded: false,
        commitsHasMore: true,
      });
      saveHistory(current.path, "revs", next);
      refetchStaleHistory(tabId);
    },
    [activeTabIdRef, patchSession, saveHistory, refetchStaleHistory],
  );

  const setHistoryExpanded = useCallback(
    (ids: string[], tabId = activeTabIdRef.current) => {
      const current = sessionsRef.current[tabId];
      const next = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
      if (!current || (current.historyExpanded !== null && sameRevs(current.historyExpanded, next))) {
        return;
      }

      patchSession(tabId, { historyExpanded: next });
      saveHistory(current.path, "expanded", next);
    },
    [activeTabIdRef, patchSession, saveHistory],
  );

  const stashPatchFor = useCallback((tabId: string, stashes: StashInfo[]): Partial<RepoSession> => {
    const selection = sessionsRef.current[tabId]?.stashSelection;
    if (!selection) return {};
    const match = stashes.find((stash) => stash.id === selection.id);
    if (!match) {
      operations.invalidateRead(tabId, "stash");
      return { stashSelection: null, stashDetails: null, stashDiff: null };
    }
    if (match.index !== selection.index) {
      return { stashSelection: { ...selection, index: match.index } };
    }
    return {};
  }, [operations]);

  const requestChangeDiff = useCallback(async (tabId: string, repoPath: string, selection: ChangeSelection, quiet = false, refreshBinary = true) => {
    const isCurrent = operations.latestRead(tabId, "change");
    try {
      const changeDiff = await gitApi.getWorkdirDiff(
        repoPath,
        selection.path,
        selection.staged,
        diffOptions(prefsRef.current),
      );
      if (!isCurrent()) return;
      if ((refreshBinary && changeDiff.binary) || !sameDiff(sessionsRef.current[tabId]?.changeDiff ?? null, changeDiff)) {
        patchSession(tabId, { changeDiff });
      }
    } catch (error) {
      if (!isCurrent() || quiet) return;
      patchSession(tabId, { changeDiff: null });
      reportError(error);
    }
  }, [operations, patchSession, prefsRef]);

  // One worker per repository. A refresh in one repo does not hold up the others,
  // and hints for the same repo still collapse into a single follow-up pass.
  const refreshFlight = useRef({
    running: new Set<string>(),
    queued: new Map<string, RefreshHint>(),
  });

  const refreshRepo = useCallback(
    (path: string, hint?: RefreshHint) => {
      const flight = refreshFlight.current;
      const incoming = hint ?? { paths: [], overflow: true };
      const existing = flight.queued.get(path);
      if (existing) mergeRefreshHint(existing, incoming);
      else {
        flight.queued.set(path, {
          overflow: incoming.overflow,
          paths: incoming.overflow ? [] : [...incoming.paths],
        });
      }
      if (flight.running.has(path)) return;
      flight.running.add(path);
      void (async () => {
        try {
          for (;;) {
            const job = flight.queued.get(path);
            if (!job) break;
            const tab = findRepoTab(tabsRef.current, path, "git");
            const pending = tab && operations.pendingWrite(tab.id);
            if (pending) {
              // Fold events from the index, HEAD and worktree into one refresh
              // after Git finishes or pauses for conflict resolution.
              await pending;
              continue;
            }
            flight.queued.delete(path);
            if (!tab) continue;
            const current = sessionsRef.current[tab.id];
            const valid = operations.read(tab.id);
            try {
              const previous = current?.snapshot;
              const statusOnly = previous && isStatusRefresh(job, path);
              const result = statusOnly ? await gitApi.refreshStatus(path)
                : await gitApi.refreshWorkspace(path, Boolean(previous?.branches.remoteLoaded));
              if (!valid()) continue;
              const latest = sessionsRef.current[tab.id];
              const base = latest?.snapshot;
              const snapshot = "status" in result ? keepRemoteBranches(base, result)
                : base && { ...base, status: result };
              if (!snapshot) continue;
              const previousSelection = latest?.changeSelection ?? null;
              const selection = reconcileChangeSelection(previousSelection, snapshot.status);
              const scopeChanged = selection !== previousSelection;
              const snapshotSame = sameSnapshot(base, snapshot);
              if (scopeChanged) operations.invalidateRead(tab.id, "change");
              if (!snapshotSame || scopeChanged) {
                startTransition(() => {
                  patchSession(tab.id, {
                    ...(snapshotSame ? {} : { snapshot, ...stashPatchFor(tab.id, snapshot.stashes) }),
                    ...(scopeChanged ? { changeDiff: null, changeSelection: selection } : {}),
                  });
                });
              }
              if (selection && (scopeChanged || shouldReloadWorkdirDiff(job, path, selection.path))) {
                void requestChangeDiff(tab.id, path, selection, true, shouldRefreshBinaryDiff(job, path, selection.path));
              }
              if (historyGraphChanged(base, snapshot)) {
                invalidateHistory(tab.id, latest?.view === "history");
              }
            } catch {
              // Watch refreshes stay quiet when a repo is mid-write.
            }
          }
        } finally {
          flight.running.delete(path);
          if (flight.queued.has(path)) {
            const job = flight.queued.get(path);
            if (job) {
              flight.queued.delete(path);
              refreshRepo(path, job);
            }
          }
        }
      })();
    },
    [invalidateHistory, operations, patchSession, requestChangeDiff, stashPatchFor, tabsRef],
  );

  const refreshRepository = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const repoPath = tab?.kind === "repo" ? tab.path : null;
    if (!repoPath) return;
    const valid = operations.read(tabId);
    const current = sessionsRef.current[tabId];
    try {
      const snapshot = await runActivity(
        t("operations.refreshing"),
        current?.snapshot?.repo.name,
        () => gitApi.refreshWorkspace(repoPath, true),
        false,
        tabId,
      );
      if (!valid()) return;
      const latest = sessionsRef.current[tabId];
      const previousSelection = latest?.changeSelection ?? null;
      const selection = reconcileChangeSelection(previousSelection, snapshot.status);
      if (selection !== previousSelection) operations.invalidateRead(tabId, "change");
      patchSession(tabId, {
        snapshot,
        ...(selection !== previousSelection ? { changeDiff: null, changeSelection: selection } : {}),
        ...stashPatchFor(tabId, snapshot.stashes),
      });
      if (selection) void requestChangeDiff(tabId, repoPath, selection, true);
      if (historyGraphChanged(latest?.snapshot, snapshot)) {
        invalidateHistory(tabId, latest?.view === "history");
      }
    } catch (error) {
      reportError(error);
    }
  }, [activeTabIdRef, invalidateHistory, operations, patchSession, requestChangeDiff, runActivity, stashPatchFor, tabsRef]);

  const watchedKey = useMemo(
    () =>
      Object.values(sessions)
        .filter((item) => item.snapshot)
        .map((item) => item.path)
        .sort((left, right) => left.localeCompare(right))
        .join("\n"),
    [sessions],
  );

  useEffect(() => {
    void gitApi.syncWatches(watchedKey ? watchedKey.split("\n") : []).catch(() => undefined);
  }, [watchedKey]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ path: string; paths?: string[]; overflow?: boolean } | string>("repo-changed", (event) => {
      const payload = event.payload;
      if (typeof payload === "string") {
        refreshRepo(payload, { paths: [], overflow: true });
        return;
      }
      refreshRepo(payload.path, {
        paths: payload.paths ?? [],
        overflow: payload.overflow ?? true,
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshRepo]);

  const setView = useCallback(
    (view: View) => {
      const tabId = activeTabIdRef.current;
      const current = sessionsRef.current[tabId];
      patchSession(tabId, { view });
      if (view === "history" && current && !current.commitsLoaded && !current.commitsLoading) {
        void loadHistoryPage(tabId, true);
      }
    },
    [activeTabIdRef, loadHistoryPage, patchSession],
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
        ...(samePath ? {} : { changeDiff: null }),
      });
      await requestChangeDiff(tabId, repoPath, selection);
    },
    [activeRepoPath, activeTabIdRef, patchSession, requestChangeDiff],
  );

  const selectCommit = useCallback(
    async (id: string) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      if (sessionsRef.current[tabId]?.comparison) {
        patchSession(tabId, { view: "history", historySelection: { type: "commit", id } });
        return;
      }
      const current = sessionsRef.current[tabId];
      const shown = current?.commitDetails;
      const selectedPath = current?.historySelection?.path;
      const alreadyShown =
        current?.view === "history" &&
        current.historySelection?.id === id &&
        shown?.commit.id === id &&
        (shown.files.length === 0 ||
          (selectedPath != null &&
            current.historyDiff?.path === selectedPath &&
            shown.files.some((file) => file.path === selectedPath)));
      if (alreadyShown) return;

      const isCurrent = operations.latestRead(tabId, "history");
      const holdPath = current?.historySelection?.path;
      patchSession(tabId, {
        view: "history",
        historySelection: holdPath ? { type: "commit", id, path: holdPath } : { type: "commit", id },
      });
      await afterPaint();
      if (!isCurrent()) return;

      const repoName = sessionsRef.current[tabId]?.snapshot?.repo.name;
      const activityId = beginActivity(t("operations.loading_commit_files"), repoName, undefined, tabId);
      try {
        startTransition(() => {
          patchSession(
            tabId,
            {
              historySelection: { type: "commit", id },
              commitDetails: null,
              historyDiff: null,
            },
            isCurrent,
          );
        });
        const details = await gitApi.getCommitDetails(repoPath, id);
        if (!isCurrent()) return;
        const first = details.files[0];
        startTransition(() => {
          patchSession(
            tabId,
            {
              commitDetails: details,
              historySelection: first ? { type: "commit", id, path: first.path } : { type: "commit", id },
              historyDiff: first?.binary ? emptyBinaryDiff(first.path, first.oldPath) : null,
            },
            isCurrent,
          );
        });
        if (!first || first.binary) {
          await afterPaint();
          return;
        }
        patchActivity(activityId, { label: t("operations.loading_file_diff"), detail: first.path });
        const historyDiff = await gitApi.getCommitDiff(
          repoPath,
          id,
          first.path,
          diffOptions(prefsRef.current),
        );
        if (!isCurrent()) return;
        startTransition(() => {
          patchSession(tabId, { historyDiff }, isCurrent);
        });
        await afterPaint();
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { commitDetails: null, historyDiff: null }, isCurrent);
        reportError(error);
      } finally {
        endActivity(activityId);
      }
    },
    [activeRepoPath, activeTabIdRef, operations, patchSession, beginActivity, patchActivity, prefsRef, endActivity],
  );

  const selectCommitFile = useCallback(
    async (id: string, path: string) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      const current = sessionsRef.current[tabId];
      if (
        current?.view === "history" &&
        current.historySelection?.id === id &&
        current.historySelection.path === path &&
        current.historyDiff?.path === path
      ) {
        return;
      }

      const isCurrent = operations.latestRead(tabId, "history");
      patchSession(tabId, { view: "history", historySelection: { type: "commit", id, path } });
      await afterPaint();
      if (!isCurrent()) return;

      const cached =
        sessionsRef.current[tabId]?.commitDetails?.commit.id === id
          ? sessionsRef.current[tabId]?.commitDetails
          : null;
      const repoName = sessionsRef.current[tabId]?.snapshot?.repo.name;
      const activityId = beginActivity(
        cached ? t("operations.loading_file_diff") : t("operations.loading_commit_files"),
        cached ? path : repoName,
        undefined,
        tabId,
      );
      try {
        const details =
          cached ??
          (await gitApi.getCommitDetails(repoPath, id));
        if (!isCurrent()) return;
        if (!cached) {
          startTransition(() => {
            patchSession(tabId, { commitDetails: details }, isCurrent);
          });
        }
        const file = details.files.find((item) => item.path === path);
        if (file?.binary) {
          startTransition(() => {
            patchSession(
              tabId,
              { commitDetails: details, historyDiff: emptyBinaryDiff(path, file.oldPath) },
              isCurrent,
            );
          });
          await afterPaint();
          return;
        }
        if (!cached) {
          patchActivity(activityId, { label: t("operations.loading_file_diff"), detail: path });
        }
        startTransition(() => {
          patchSession(tabId, { historyDiff: null }, isCurrent);
        });
        const historyDiff = await gitApi.getCommitDiff(
          repoPath,
          id,
          path,
          diffOptions(prefsRef.current),
        );
        if (!isCurrent()) return;
        startTransition(() => {
          patchSession(tabId, { commitDetails: details, historyDiff }, isCurrent);
        });
        await afterPaint();
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { historyDiff: null }, isCurrent);
        reportError(error);
      } finally {
        endActivity(activityId);
      }
    },
    [activeRepoPath, activeTabIdRef, operations, patchSession, beginActivity, prefsRef, patchActivity, endActivity],
  );

  const loadComparison = useCallback(
    async (base: CompareRevision, head: CompareRevision, tabId = activeTabIdRef.current) => {
      const tab = tabsRef.current.find(item => item.id === tabId);
      const repoPath = tab?.kind === "repo" && tab.vcs === "git" ? tab.path : null;
      if (!repoPath) return;
      const isCurrent = operations.latestRead(tabId, "compare");
      patchSession(tabId, {
        view: "history",
        comparison: { base, head, files: null, path: null },
        historyDiff: null,
      });
      try {
        const files = await gitApi.compareRevisions(repoPath, base.rev, head.rev);
        if (!isCurrent()) return;
        const first = files[0];
        patchSession(tabId, {
          comparison: { base, head, files, path: first?.path ?? null },
          historyDiff: first?.binary ? emptyBinaryDiff(first.path, first.oldPath) : null,
        });
        if (!first || first.binary) return;
        const historyDiff = await gitApi.compareFileDiff(
          repoPath,
          base.rev,
          head.rev,
          first.path,
          diffOptions(prefsRef.current),
        );
        if (!isCurrent()) return;
        patchSession(tabId, { historyDiff });
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { comparison: null, historyDiff: null });
        reportError(error);
      }
    },
    [activeTabIdRef, operations, patchSession, prefsRef, tabsRef],
  );

  const openComparison = useCallback(
    (base: CompareRevision, head: CompareRevision) => {
      void loadComparison(base, head);
    },
    [loadComparison],
  );

  const swapComparison = useCallback(() => {
    const current = sessionsRef.current[activeTabIdRef.current]?.comparison;
    if (!current) return;
    void loadComparison(current.head, current.base);
  }, [activeTabIdRef, loadComparison]);

  const closeFile = useCallback(
    (source: "changes" | "history" | "stash") => {
      const tabId = activeTabIdRef.current;
      const current = sessionsRef.current[tabId];
      if (source === "changes") {
        operations.invalidateRead(tabId, "change");
        patchSession(tabId, { changeSelection: null, changeDiff: null });
        return;
      }
      if (source === "stash") {
        const selected = current?.stashSelection;
        if (!selected?.path) return;
        operations.invalidateRead(tabId, "stash");
        patchSession(tabId, {
          stashSelection: { type: "stash", id: selected.id, index: selected.index },
          stashDiff: null,
        });
        return;
      }
      operations.invalidateRead(tabId, "history");
      operations.invalidateRead(tabId, "compare");
      if (current?.comparison) {
        patchSession(tabId, {
          comparison: { ...current.comparison, path: null },
          historyDiff: null,
        });
        return;
      }
      const selected = current?.historySelection;
      if (!selected?.path) return;
      patchSession(tabId, {
        historySelection: { type: "commit", id: selected.id },
        historyDiff: null,
      });
    },
    [activeTabIdRef, operations, patchSession],
  );

  const closeStash = useCallback(() => {
    const tabId = activeTabIdRef.current;
    operations.invalidateRead(tabId, "stash");
    patchSession(tabId, { stashSelection: null, stashDetails: null, stashDiff: null });
  }, [activeTabIdRef, operations, patchSession]);

  const closeCommit = useCallback(() => {
    const tabId = activeTabIdRef.current;
    operations.invalidateRead(tabId, "history");
    operations.invalidateRead(tabId, "compare");
    patchSession(tabId, {
      historySelection: null,
      historyDiff: null,
      commitDetails: null,
      comparison: null,
    });
  }, [activeTabIdRef, operations, patchSession]);

  const closeComparison = useCallback(() => {
    const tabId = activeTabIdRef.current;
    operations.invalidateRead(tabId, "compare");
    const selected = sessionsRef.current[tabId]?.historySelection;
    patchSession(tabId, {
      comparison: null,
      historyDiff: null,
      historySelection: selected ? { type: "commit", id: selected.id } : null,
    });
    if (selected) void selectCommit(selected.id);
  }, [activeTabIdRef, operations, patchSession, selectCommit]);

  const selectCompareFile = useCallback(
    async (path: string) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      const current = sessionsRef.current[tabId]?.comparison;
      if (!repoPath || !current?.files) return;
      const file = current.files.find((item) => item.path === path);
      if (!file) return;
      const isCurrent = operations.latestRead(tabId, "compare");
      patchSession(tabId, {
        comparison: { ...current, path },
        historyDiff: file.binary ? emptyBinaryDiff(path, file.oldPath) : null,
      });
      if (file.binary) return;
      try {
        const historyDiff = await gitApi.compareFileDiff(
          repoPath,
          current.base.rev,
          current.head.rev,
          path,
          diffOptions(prefsRef.current),
        );
        if (!isCurrent()) return;
        patchSession(tabId, { historyDiff });
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { historyDiff: null });
        reportError(error);
      }
    },
    [activeRepoPath, activeTabIdRef, operations, patchSession, prefsRef],
  );

  const selectStash = useCallback(
    async (stash: StashInfo) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      const current = sessionsRef.current[tabId];
      if (
        current?.stashSelection?.id === stash.id &&
        current.stashDetails?.id === stash.id &&
        (current.stashDetails.files.length === 0 ||
          (current.stashSelection.path != null &&
            current.stashDiff?.path === current.stashSelection.path))
      ) {
        return;
      }

      const isCurrent = operations.latestRead(tabId, "stash");
      patchSession(
        tabId,
        {
          stashSelection: { type: "stash", id: stash.id, index: stash.index },
          stashDetails: null,
          stashDiff: null,
        },
        isCurrent,
      );
      const repoName = current?.snapshot?.repo.name;
      const activityId = beginActivity(t("operations.loading_stash"), repoName, undefined, tabId);
      try {
        const details = await gitApi.getStashDetails(repoPath, stash.id);
        if (!isCurrent()) return;
        const first = details.files[0];
        patchSession(
          tabId,
          {
            stashDetails: details,
            stashSelection: first
              ? { type: "stash", id: stash.id, index: stash.index, path: first.path }
              : { type: "stash", id: stash.id, index: stash.index },
            stashDiff: first?.binary ? emptyBinaryDiff(first.path, first.oldPath) : null,
          },
          isCurrent,
        );
        if (!first || first.binary) return;
        patchActivity(activityId, { label: t("operations.loading_file_diff"), detail: first.path });
        const stashDiff = await gitApi.getStashDiff(
          repoPath,
          stash.id,
          first.path,
          diffOptions(prefsRef.current),
        );
        if (!isCurrent()) return;
        patchSession(tabId, { stashDiff }, isCurrent);
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { stashDetails: null, stashDiff: null }, isCurrent);
        reportError(error);
      } finally {
        endActivity(activityId);
      }
    },
    [activeRepoPath, activeTabIdRef, operations, patchSession, beginActivity, patchActivity, prefsRef, endActivity],
  );

  const selectStashFile = useCallback(
    async (id: string, path: string) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      const current = sessionsRef.current[tabId];
      if (
        current?.stashSelection?.id === id &&
        current.stashSelection.path === path &&
        current.stashDiff?.path === path
      ) {
        return;
      }

      const isCurrent = operations.latestRead(tabId, "stash");
      const index =
        current?.stashSelection?.id === id
          ? current.stashSelection.index
          : (current?.snapshot?.stashes.find((stash) => stash.id === id)?.index ?? 0);
      const cached = current?.stashDetails?.id === id ? current.stashDetails : null;
      const file = cached?.files.find((item) => item.path === path);
      patchSession(
        tabId,
        {
          stashSelection: { type: "stash", id, index, path },
          stashDiff: file?.binary ? emptyBinaryDiff(path, file.oldPath) : null,
        },
        isCurrent,
      );
      if (file?.binary) return;

      const activityId = beginActivity(t("operations.loading_file_diff"), path, undefined, tabId);
      try {
        const stashDiff = await gitApi.getStashDiff(
          repoPath,
          id,
          path,
          diffOptions(prefsRef.current),
        );
        if (!isCurrent()) return;
        patchSession(tabId, { stashDiff }, isCurrent);
      } catch (error) {
        if (!isCurrent()) return;
        patchSession(tabId, { stashDiff: null }, isCurrent);
        reportError(error);
      } finally {
        endActivity(activityId);
      }
    },
    [activeRepoPath, activeTabIdRef, operations, patchSession, beginActivity, prefsRef, endActivity],
  );

  const runMutation = useCallback(
    async (
      label: string,
      action: (repoPath: string, activityId: string) => Promise<WorkspaceSnapshot | StatusSnapshot>,
      success?: string,
      options?: { cancellable?: boolean; tabId?: string; onActivity?: (id: string) => void; paths?: string[] },
    ) => {
      const tabId = options?.tabId ?? activeTabIdRef.current;
      const tab = tabsRef.current.find((item) => item.id === tabId);
      const repoPath = tab?.kind === "repo" ? tab.path : null;
      if (!repoPath) return false;
      return operations.write(tabId, false, async (ownsSession) => {
        const current = sessionsRef.current[tabId];
        try {
          const result = await runActivity(label, current?.snapshot?.repo.name, (activityId) => {
            options?.onActivity?.(activityId);
            return action(repoPath, activityId);
          }, options?.cancellable, tabId);
          if (!ownsSession()) return true;
          const latest = sessionsRef.current[tabId];
          const previous = latest?.snapshot;
          const snapshot = "status" in result
            ? keepRemoteBranches(previous, result)
            : previous && { ...previous, status: result };
          if (!snapshot) return true;
          const currentSelection = latest?.changeSelection ?? null;
          const selection = reconcileChangeSelection(currentSelection, snapshot.status);
          const selectionChanged = selection !== currentSelection;
          const headChanged = previous?.repo.headId !== snapshot.repo.headId;
          if (selectionChanged) operations.invalidateRead(tabId, "change");
          patchSession(tabId, {
            snapshot,
            ...(selectionChanged ? { changeDiff: null, changeSelection: selection } : {}),
            ...(previous?.stashes !== snapshot.stashes ? stashPatchFor(tabId, snapshot.stashes) : {}),
            ...(headChanged ? { commitsLoaded: false, commitsHasMore: true } : {}),
          });
          if (selection && (selectionChanged || !options?.paths || options.paths.includes(selection.path))) {
            void requestChangeDiff(tabId, repoPath, selection, true);
          }
          if (headChanged) refetchStaleHistory(tabId);
          if (success) toast.success(success);
          return true;
        } catch (error) {
          if (isCancelled(error)) toast.info(t("operations.cancelled", { value: label }));
          else reportError(error);
          return false;
        }
      });
    },
    [activeTabIdRef, operations, patchSession, refetchStaleHistory, requestChangeDiff, runActivity, stashPatchFor, tabsRef],
  );

  const stage = useCallback(
    async (paths: string[]) => {
      await runMutation(t("operations.staging_files"), (repoPath) => gitApi.stagePaths(repoPath, paths), undefined, { paths });
    },
    [runMutation],
  );

  const unstage = useCallback(
    async (paths: string[]) => {
      await runMutation(t("operations.unstaging_files"), (repoPath) => gitApi.unstagePaths(repoPath, paths), undefined, { paths });
    },
    [runMutation],
  );

  const discard = useCallback(
    async (paths: string[]) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(
        t("operations.discarding_changes"),
        (repoPath) => gitApi.discardPaths(repoPath, paths),
        t("operations.discarded_changes"),
        { paths },
      );
      if (!ok || !ownsSession()) return;
      const selected = sessionsRef.current[tabId]?.changeSelection;
      if (selected && paths.includes(selected.path)) {
        patchSession(tabId, { changeSelection: null, changeDiff: null });
      }
    },
    [activeTabIdRef, operations, patchSession, runMutation],
  );

  const applyLines = useCallback(
    async (path: string, staged: boolean, action: LineAction, lines: LineRef[], fingerprint: string) => {
      const count = t("operations.lineCount", { count: lines.length });
      const label =
        action === "stage" ? t("operations.staging", { value: count }) : action === "unstage" ? t("operations.unstaging", { value: count }) : t("operations.discarding", { value: count });
      return runMutation(
        label,
        (repoPath) => gitApi.applyLines(repoPath, path, staged, action, lines, fingerprint),
        action === "discard" ? t("operations.discarded", { value: count }) : undefined,
        { paths: [path] },
      );
    },
    [runMutation],
  );

  const commitDraftNonce = useRef(0);
  const undoLastCommit = useCallback(async (tabId = activeTabIdRef.current) => {
    const ownsSession = operations.owner(tabId);
    let message = "";
    const ok = await runMutation(
      t("operations.undoing_the_last_commit"),
      (repoPath) =>
        gitApi.undoLastCommit(repoPath).then((undone) => {
          message = undone.message;
          return undone.snapshot;
        }),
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
  }, [activeTabIdRef, operations, patchSession, runMutation]);

  const commit = useCallback(
    async (message: string, amend = false) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const submission = commitEditorSubmission(sessionsRef.current[tabId], message);
      const session = sessionsRef.current[tabId];
      if (!session) return false;
      const ok = await runMutation(amend ? t("operations.amending_commit") : t("operations.creating_commit"), (repoPath) =>
        gitApi.commit(repoPath, message, amend),
        undefined, { tabId },
      );
      if (ok && ownsSession()) {
        clearSubmittedEditor(tabId, submission);
        if (amend) toast.success(t("operations.amended_commit"));
        else toast.success(t("operations.created_commit"), { action: repositoryUndoAction(tabId, undoLastCommit) });
      }
      return ok;
    },
    [activeTabIdRef, clearSubmittedEditor, operations, runMutation, undoLastCommit],
  );

  const updateSubmodules = useCallback(
    async (paths: string[], options?: SubmoduleUpdateOptions) => {
      const tabId = activeTabIdRef.current;
      const label = paths.length === 1 ? t("operations.updating_submodule", { value: paths[0] }) : t("operations.updating_submodules");
      const ok = await runMutation(
        label,
        (repoPath, activityId) => gitApi.updateSubmodules(repoPath, paths, activityId, options),
        paths.length === 1 ? t("operations.updated", { value: paths[0] }) : t("operations.updated_submodules"),
        { cancellable: true, tabId },
      );
      if (!ok) await refreshAfterReplayRef.current(tabId);
      return ok;
    },
    [activeTabIdRef, runMutation],
  );

  const checkoutDetached = useCallback(
    async (oid: string) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(
        t("operations.checking_out", { value: oid.slice(0, 7) }),
        (repoPath) => gitApi.checkoutDetached(repoPath, oid),
        t("operations.checked_out_without_a_branch", { value: oid.slice(0, 7) }),
      );
      if (ok && ownsSession()) {
        patchSession(tabId, { changeSelection: null, changeDiff: null });
      }
      return ok;
    },
    [activeTabIdRef, operations, patchSession, runMutation],
  );

  const checkoutBranch = useCallback(
    async (name: string) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(
        t("operations.checking_out", { value: name }),
        (repoPath) => gitApi.checkoutBranch(repoPath, name),
        t("operations.checked_out", { value: name }),
      );
      if (!ok || !ownsSession()) return;
      patchSession(tabId, {
        changeSelection: null,
        changeDiff: null,
        commitsLoaded: false,
        commitsHasMore: true,
      });
      refetchStaleHistory(tabId);
    },
    [activeTabIdRef, operations, patchSession, refetchStaleHistory, runMutation],
  );

  const refreshAfterFetch = useCallback(
    async (ok: boolean, tabId = activeTabIdRef.current) => {
      await ensureBranches(true, tabId);
      if (ok) {
        invalidateHistory(tabId, sessionsRef.current[tabId]?.view === "history");
      }
    },
    [activeTabIdRef, ensureBranches, invalidateHistory],
  );

  // When each repository last fetched, keyed by normalized path, so background
  // fetches wait a full interval after any fetch.
  const lastFetchRef = useRef<Record<string, number>>({});
  const fetchingRef = useRef(new Set<string>());
  const markFetched = useCallback((path?: string | null) => {
    const target = path ?? activeRepoPath();
    if (target) lastFetchRef.current[normalizeRepoPath(target)] = Date.now();
  }, [activeRepoPath]);

  const fetchRemote = useCallback(
    async (remote?: string) => {
      const tabId = activeTabIdRef.current;
      const repoPath = activeRepoPath();
      const named = remote?.trim();
      const target = named || defaultFetchRemote(sessionsRef.current[tabId]?.snapshot);
      const ok = await runMutation(
        target ? t("operations.fetching_2", { value: target }) : t("operations.fetching"),
        (repoPath, activityId) =>
          gitApi.fetchRemote(repoPath, activityId, named || undefined, false, {
            prune: prefsRef.current.fetchPrune,
          }),
        target ? t("operations.fetched_2", { value: target }) : t("operations.fetched"),
        { cancellable: true },
      );
      if (ok) markFetched(repoPath);
      await refreshAfterFetch(ok, tabId);
    },
    [activeRepoPath, activeTabIdRef, markFetched, prefsRef, refreshAfterFetch, runMutation],
  );

  const fetchAllRemotes = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const repoPath = activeRepoPath();
    const ok = await runMutation(
      t("operations.fetching_all_remotes"),
      (repoPath, activityId) =>
        gitApi.fetchRemote(repoPath, activityId, undefined, true, { prune: prefsRef.current.fetchPrune }),
      t("operations.fetched_all_remotes"),
      { cancellable: true },
    );
    if (ok) markFetched(repoPath);
    await refreshAfterFetch(ok, tabId);
  }, [activeRepoPath, activeTabIdRef, markFetched, prefsRef, refreshAfterFetch, runMutation]);

  /** Fetches every remote without prompts or toasts; failures stay quiet. */
  const backgroundFetch = useCallback(
    async (tabId: string, repoPath: string) => {
      const key = normalizeRepoPath(repoPath);
      if (fetchingRef.current.has(key)) return;
      fetchingRef.current.add(key);
      return operations.backgroundWrite(tabId, async (ownsSession, signal) => {
        lastFetchRef.current[key] = Date.now();
        try {
          const fetched = await runActivity(
            t("operations.fetching_in_the_background"),
            sessionsRef.current[tabId]?.snapshot?.repo.name,
            async (activityId) => {
              if (signal.aborted) return null;
              const stop = () => void cancelActivity(activityId);
              signal.addEventListener("abort", stop, { once: true });
              try {
                return await gitApi.fetchInBackground(repoPath, activityId, prefsRef.current.fetchPrune);
              } finally {
                signal.removeEventListener("abort", stop);
              }
            },
            true,
            tabId,
          );
          if (!fetched || !ownsSession() || signal.aborted) return;
          const current = sessionsRef.current[tabId];
          if (!current?.snapshot) return;
          const snapshot = { ...current.snapshot, ...fetched };
          if (!sameSnapshot(current.snapshot, snapshot)) {
            patchSession(tabId, { snapshot });
            invalidateHistory(tabId, current.view === "history");
          }
        } catch {
          // Offline, signed out, or cancelled: the next manual fetch will say why.
        } finally {
          const interval = prefsRef.current.autoFetchMinutes * 60_000;
          lastFetchRef.current[key] = Date.now() - (signal.aborted ? Math.max(0, interval - 30_000) : 0);
        }
      }).finally(() => {
        fetchingRef.current.delete(key);
      });
    },
    [cancelActivity, invalidateHistory, operations, patchSession, prefsRef, runActivity],
  );

  useEffect(() => {
    const minutes = prefs.autoFetchMinutes;
    if (!minutes) return;
    const interval = minutes * 60_000;
    const timer = window.setInterval(() => {
      const tab = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
      if (tab?.kind !== "repo") return;
      const snapshot = sessionsRef.current[tab.id]?.snapshot;
      if (!snapshot || snapshot.remotes.length === 0) return;
      const key = normalizeRepoPath(tab.path);
      const last = lastFetchRef.current[key];
      const now = Date.now();
      // A repository seen for the first time fetches about half a minute later.
      if (last === undefined) {
        lastFetchRef.current[key] = now - interval + 30_000;
        return;
      }
      if (now - last >= interval) void backgroundFetch(tab.id, tab.path);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [activeTabIdRef, backgroundFetch, prefs.autoFetchMinutes, tabsRef]);

  const pullRemote = useCallback(async (remote?: string, rebase = false) => {
    const tabId = activeTabIdRef.current;
    const repoPath = activeRepoPath();
    const snapshot = sessionsRef.current[tabId]?.snapshot;
    const target = remote?.trim() || primaryRemote(snapshot);
    if (!target) {
      toast.error(t("operations.add_a_remote_before_pulling"));
      return;
    }
    const ok = await runMutation(
      rebase ? t("operations.rebasing_onto", { value: target }) : t("operations.pulling_from", { value: target }),
      (path, activityId) => gitApi.pullRemote(path, activityId, target, rebase),
      rebase ? t("operations.rebased_onto", { value: target }) : t("operations.pulled_from", { value: target }),
      { cancellable: true, tabId },
    );
    if (ok) markFetched(repoPath);
    await ensureBranches(true, tabId);
    if (ok) invalidateHistory(tabId, sessionsRef.current[tabId]?.view === "history");
    else await refreshAfterReplayRef.current(tabId);
  }, [activeRepoPath, activeTabIdRef, ensureBranches, invalidateHistory, markFetched, runMutation]);

  const pushRemote = useCallback(
    async (options?: PushOptions, tabId = activeTabIdRef.current) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      const snapshot = sessionsRef.current[tabId]?.snapshot;
      if (tab?.kind !== "repo" || tab.vcs !== "git" || !snapshot) return false;
      const remote = options?.remote?.trim() || primaryRemote(snapshot);
      if (!remote) {
        toast.error(t("operations.add_a_remote_before_pushing"));
        return false;
      }
      const branch = snapshot.repo.currentBranch;
      if (!branch) {
        toast.error(t("operations.cannot_push_while_head_is_detached"));
        return false;
      }
      if (options?.expectedBranch !== undefined && options.expectedBranch !== branch) {
        toast.error(t("git.ui.push_branch_changed"));
        return false;
      }
      if (!snapshot.repo.upstream && !options?.setUpstream) {
        setPublishPrompt({ tabId, name: snapshot.repo.name, branch, remote });
        return false;
      }
      const publishing = Boolean(options?.setUpstream);
      const force = Boolean(options?.force) && !publishing;
      const label = force ? t("operations.force_pushing") : publishing ? t("operations.publishing_to", { value: remote }) : t("operations.pushing_to", { value: remote });
      const success = force ? t("operations.force_pushed") : publishing ? t("operations.published_to", { value: remote }) : t("operations.pushed_to", { value: remote });
      return runMutation(
        label,
        (repoPath, activityId) =>
          gitApi.pushRemote(repoPath, activityId, {
            remote,
            force,
            setUpstream: publishing,
            expectedBranch: branch,
          }),
        success,
        { cancellable: true, tabId },
      );
    },
    [activeTabIdRef, runMutation, tabsRef],
  );

  const commitAndPush = useCallback(async (message: string, amend = false) => {
    const tabId = activeTabIdRef.current;
    const ownsSession = operations.owner(tabId);
    const snapshot = sessionsRef.current[tabId]?.snapshot;
    const branch = snapshot?.repo.currentBranch;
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
  }, [activeTabIdRef, commit, operations, pushRemote]);

  const dismissPublish = useCallback(() => setPublishPrompt(null), []);

  const publishPromptRef = useRef(publishPrompt);
  useLayoutEffect(() => {
    publishPromptRef.current = publishPrompt;
  }, [publishPrompt]);

  const confirmPublish = useCallback(async () => {
    const prompt = publishPromptRef.current;
    if (!prompt) return;
    setPublishPrompt(null);
    await pushRemote({ remote: prompt.remote, setUpstream: true, expectedBranch: prompt.branch }, prompt.tabId);
  }, [pushRemote]);

  const createBranch = useCallback(
    async (name: string, switchTo: boolean, start?: string) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        switchTo ? t("operations.creating_and_checking_out", { value: name }) : t("operations.creating", { value: name }),
        (repoPath) => gitApi.createBranch(repoPath, name, switchTo, start),
        switchTo ? t("operations.created_and_checked_out", { value: name }) : t("operations.created", { value: name }),
        { tabId },
      );
      if (!ok) return false;
      patchSession(tabId, {
        ...(switchTo
          ? {
              changeSelection: null,
              changeDiff: null,
            }
          : {}),
        commitsLoaded: false,
        commitsHasMore: true,
      });
      refetchStaleHistory(tabId);
      return true;
    },
    [activeTabIdRef, patchSession, refetchStaleHistory, runMutation],
  );

  const renameBranch = useCallback(
    async (name: string, newName: string) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("git.branch.renaming", { name }),
        (repoPath) => gitApi.renameBranch(repoPath, name, newName),
        t("git.branch.renamed", { name: newName }),
        { tabId },
      );
      if (!ok) return false;
      const current = sessionsRef.current[tabId];
      if (current?.historyRevs.includes(name)) {
        setHistoryRevs([...new Set(current.historyRevs.map((rev) => rev === name ? newName : rev))], tabId);
      } else {
        patchSession(tabId, { commitsLoaded: false, commitsHasMore: true });
        refetchStaleHistory(tabId);
      }
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, patchSession, refetchStaleHistory, runMutation, setHistoryRevs],
  );

  const setBranchUpstream = useCallback(
    async (name: string, upstream: string | null) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("git.branch.settingUpstream", { name }),
        (repoPath) => gitApi.setBranchUpstream(repoPath, name, upstream),
        t("git.branch.upstreamUpdated", { name }),
        { tabId },
      );
      if (!ok) return false;
      patchSession(tabId, { commitsLoaded: false, commitsHasMore: true });
      refetchStaleHistory(tabId);
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, patchSession, refetchStaleHistory, runMutation],
  );

  const createTag = useCallback(
    async (name: string, message?: string, target?: string) => {
      return runMutation(
        t("operations.creating_tag", { value: name }),
        (repoPath) => gitApi.createTag(repoPath, name, message, target),
        t("operations.created_tag", { value: name }),
      );
    },
    [runMutation],
  );

  const deleteTag = useCallback(
    async (name: string) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("operations.deleting_tag", { value: name }),
        (repoPath) => gitApi.deleteTag(repoPath, name),
        t("operations.deleted_tag", { value: name }),
        { tabId },
      );
      if (!ok) return false;
      const revs = sessionsRef.current[tabId]?.historyRevs ?? [];
      if (revs.includes(name)) setHistoryRevs(revs.filter((rev) => rev !== name), tabId);
      return true;
    },
    [activeTabIdRef, runMutation, setHistoryRevs],
  );

  const deleteRemoteTag = useCallback(
    async (remote: string, name: string) => {
      return runMutation(
        t("operations.deleting_tag_from", { value: name, value2: remote }),
        (repoPath, activityId) => gitApi.deleteRemoteTag(repoPath, remote, name, activityId),
        t("operations.deleted_tag_from", { value: name, value2: remote }),
        { cancellable: true },
      );
    },
    [runMutation],
  );

  const pushTag = useCallback(
    async (remote: string, name: string) => {
      return runMutation(
        t("operations.pushing_tag", { value: name }),
        (repoPath, activityId) => gitApi.pushTag(repoPath, remote, name, activityId),
        t("operations.pushed_tag", { value: name }),
        { cancellable: true },
      );
    },
    [runMutation],
  );

  const deleteBranch = useCallback(
    async (name: string, force = false, owner?: BranchDeletionOwner) => {
      const tabId = owner?.tabId ?? activeTabIdRef.current;
      const tab = tabsRef.current.find(item => item.id === tabId);
      const repoPath = tab?.kind === "repo" ? tab.path : null;
      if (!repoPath || (owner && !sameRepoPath(repoPath, owner.repoPath))) return false;
      return operations.write<boolean | "unmerged">(tabId, false, async (ownsSession) => {
        const current = sessionsRef.current[tabId];
        const wasRemote = current?.snapshot?.branches.remote.some((branch) => branch.name === name) ?? false;
        try {
          const snapshot = keepRemoteBranches(
            current?.snapshot,
            await runActivity(
              t("operations.deleting", { value: name }),
              current?.snapshot?.repo.name,
              (activityId) => gitApi.deleteBranch(repoPath, name, activityId, force),
              wasRemote,
              tabId,
            ),
          );
          if (!ownsSession()) return true;
          patchSession(tabId, { snapshot });
          const next = sessionsRef.current[tabId];
          if (next?.historyRevs.includes(name)) {
            setHistoryRevs(next.historyRevs.filter((rev) => rev !== name), tabId);
          } else {
            invalidateHistory(tabId, next?.view === "history");
          }
          if (wasRemote) await ensureBranches(true, tabId);
          toast.success(t("operations.deleted", { value: name }));
          return true;
        } catch (error) {
          const message = errorMessage(error);
          if (!force && /not fully merged/i.test(message)) return "unmerged";
          if (isCancelled(error)) toast.info(t("operations.cancelled_deleting", { value: name }));
          else reportError(error);
          return false;
        }
      });
    },
    [activeTabIdRef, ensureBranches, invalidateHistory, operations, patchSession, runActivity, setHistoryRevs, tabsRef],
  );

  const refreshAfterReplay = useCallback(async (tabId = activeTabIdRef.current) => {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    const repoPath = tab?.kind === "repo" ? tab.path : null;
    if (!repoPath) return;
    const valid = operations.read(tabId);
    try {
      const snapshot = keepRemoteBranches(
        sessionsRef.current[tabId]?.snapshot,
        await gitApi.refreshWorkspace(repoPath),
      );
      if (!valid()) return;
      const dirty = snapshot.status.staged.length > 0 || snapshot.status.unstaged.length > 0;
      const headChanged = sessionsRef.current[tabId]?.snapshot?.repo.headId !== snapshot.repo.headId;
      patchSession(tabId, {
        snapshot,
        ...(dirty || snapshot.repo.operation ? { view: "changes" } : {}),
        ...(headChanged
          ? {
              commitsLoaded: false,
              commitsHasMore: true,
            }
          : {}),
      });
      if (headChanged) refetchStaleHistory(tabId);
    } catch {
      /* the original error is already shown */
    }
  }, [activeTabIdRef, operations, patchSession, refetchStaleHistory, tabsRef]);
  useLayoutEffect(() => {
    refreshAfterReplayRef.current = refreshAfterReplay;
  }, [refreshAfterReplay]);

  const changeWorktree = useCallback(async (request: WorktreeRequest, preview: WorktreePreview) => {
    const tabId = activeTabIdRef.current;
    const received: { value?: WorktreeChange } = {};
    const ok = await runMutation(t(`git.worktree.${request.kind}Activity`), async repoPath => {
      if (preview.tree && preview.destination && !sameRepoPath(preview.tree.path, preview.destination)) {
        const source = findRepoTab(tabsRef.current, preview.tree.path, "git");
        const destination = findRepoTab(tabsRef.current, preview.destination, "git");
        if (source && destination && source.id !== destination.id) throw new Error(t("git.worktree.duplicateTabs"));
      }
      received.value = await gitApi.changeWorktree(repoPath, request, preview.fingerprint);
      return received.value.snapshot;
    }, undefined, { tabId });
    const result = received.value;
    if (result?.previousPath && result.path && !sameRepoPath(result.previousPath, result.path)) {
      for (const tab of tabsRef.current) {
        if (tab.kind === "repo" && tab.vcs === "git" && sameRepoPath(tab.path, result.previousPath)) {
          retargetRepoTab(tab.id, result.path, repoNameFromPath(result.path), true);
        }
      }
      await refreshRecents();
    }
    if (!ok) await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, refreshAfterReplay, refreshRecents, retargetRepoTab, runMutation, tabsRef]);

  const changeSubmodule = useCallback(async (change: SubmoduleChange) => {
    const tabId = activeTabIdRef.current;
    const ok = await runMutation(t(`git.submodule.${change.kind}Activity`), (repoPath, activityId) => {
      switch (change.kind) {
        case "add": return gitApi.addSubmodule(repoPath, change.request, change.fingerprint, activityId);
        case "edit": return gitApi.editSubmodule(repoPath, change.path, change.url, change.branch, change.fingerprint);
        case "sync": return gitApi.syncSubmodules(repoPath, change.paths, change.recursive);
        case "remove": return gitApi.removeSubmodule(repoPath, change.path, change.mode, change.force, change.fingerprint);
      }
    }, undefined, { tabId, cancellable: change.kind === "add" });
    if (!ok) await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const revertCommit = useCallback(
    async (oid: string, tabId = activeTabIdRef.current) => {
      const ok = await runMutation(
        t("operations.reverting", { value: oid.slice(0, 7) }),
        (repoPath) => gitApi.revertCommit(repoPath, oid),
        t("operations.reverted_commit"),
        { tabId },
      );
      if (!ok) await refreshAfterReplay(tabId);
      return ok;
    },
    [activeTabIdRef, refreshAfterReplay, runMutation],
  );

  const rebaseOnto = useCallback(
    async (onto: string, label: string, upstream?: string) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("operations.rebasing_onto", { value: label }),
        (repoPath) => gitApi.rebaseOnto(repoPath, onto, upstream),
        t("operations.rebased_onto", { value: label }),
        { tabId },
      );
      if (!ok) await refreshAfterReplay(tabId);
      return ok;
    },
    [activeTabIdRef, refreshAfterReplay, runMutation],
  );

  const rebaseInteractive = useCallback(
    async (onto: string, steps: RebaseStep[]) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("operations.rebasing_commits"),
        (repoPath) => gitApi.rebaseInteractive(repoPath, onto, steps),
        t("operations.rebased_commits"),
        { tabId },
      );
      if (!ok) await refreshAfterReplay(tabId);
      return ok;
    },
    [activeTabIdRef, refreshAfterReplay, runMutation],
  );

  const rebaseContinue = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const submission = commitEditorSubmission(sessionsRef.current[tabId]);
    const ok = await runMutation(
      t("operations.continuing_rebase"),
      (repoPath) => gitApi.rebaseContinue(repoPath),
      t("operations.rebase_finished"),
      { tabId },
    );
    if (ok) clearSubmittedEditor(tabId, submission);
    else await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, clearSubmittedEditor, refreshAfterReplay, runMutation]);

  const rebaseSkip = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    const ok = await runMutation(
      t("operations.skipping_commit"),
      (repoPath) => gitApi.rebaseSkip(repoPath),
      t("operations.skipped_commit"),
      { tabId },
    );
    if (!ok) await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const rebaseAbort = useCallback(async () => {
    return runMutation(
      t("operations.aborting_rebase"),
      (repoPath) => gitApi.rebaseAbort(repoPath),
      t("operations.rebase_aborted"),
    );
  }, [runMutation]);

  const mergeRef = useCallback(
    async (onto: string, label: string) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("operations.merging", { value: label }),
        (repoPath) => gitApi.mergeRef(repoPath, onto),
        t("operations.merged", { value: label }),
        { tabId },
      );
      if (!ok) await refreshAfterReplay(tabId);
      return ok;
    },
    [activeTabIdRef, refreshAfterReplay, runMutation],
  );

  const operationContinue = useCallback(async (message?: string) => {
    const tabId = activeTabIdRef.current;
    const submission = commitEditorSubmission(sessionsRef.current[tabId], message);
    const kind = sessionsRef.current[tabId]?.snapshot?.repo.operation?.kind;
    const ok = await runMutation(
      kind ? t("operations.continuing_2", { value: kind }) : t("operations.continuing"),
      (repoPath) => gitApi.operationContinue(repoPath, message),
      (kind && OPERATION_FINISHED[kind]) || t("operations.operation_finished"),
      { tabId },
    );
    if (ok) clearSubmittedEditor(tabId, submission);
    else await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, clearSubmittedEditor, refreshAfterReplay, runMutation]);

  const operationAbort = useCallback(async () => {
    return runMutation(
      t("operations.aborting"),
      (repoPath) => gitApi.operationAbort(repoPath),
      t("operations.aborted"),
    );
  }, [runMutation]);

  const changeSparseCheckout = useCallback(async (expectedPath: string, request: SparseCheckoutRequest, fingerprint: string, allowIgnoredRemoval: boolean, onActivity?: (id: string) => void): Promise<SparseCheckoutUpdate | null> => {
    const tabId = activeTabIdRef.current;
    const received: {value: SparseCheckoutOutcome | null} = {value:null};
    const ok = await runMutation(t("git.sparse.activity"), async (repoPath, activityId) => {
      if (!sameRepoPath(expectedPath, repoPath)) throw new Error(t("git.sparse.ownerChanged"));
      received.value = await gitApi.applySparseCheckout(repoPath, request, fingerprint, allowIgnoredRemoval, activityId);
      return received.value.snapshot;
    }, undefined, { tabId, cancellable: true, onActivity });
    if (!ok) await refreshAfterReplay(tabId);
    return ok && received.value ? {state:received.value.state, report:received.value.report} : null;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const changeLfs = useCallback(async (expectedPath: string, action: LfsAction, fingerprint: string, onActivity?: (id: string) => void): Promise<LfsUpdate | null> => {
    const tabId = activeTabIdRef.current;
    const received: {value:LfsOutcome | null} = {value:null};
    const ok = await runMutation(t("git.lfs.activity"), async (repoPath, activityId) => {
      if (!sameRepoPath(expectedPath, repoPath)) throw new Error(t("git.lfs.ownerChanged"));
      received.value = await gitApi.lfsAction(repoPath, action, fingerprint, activityId);
      return received.value.snapshot;
    }, undefined, { tabId, cancellable: action.kind !== "untrack", onActivity });
    if (!ok) await refreshAfterReplay(tabId);
    return ok && received.value ? {state:received.value.state, report:received.value.report, locks:received.value.locks} : null;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const resolveConflict = useCallback(
    async (path: string, side: "ours" | "theirs" | "both") => {
      return runMutation(
        t("operations.resolving_conflict"),
        (repoPath) => gitApi.resolveConflict(repoPath, path, side),
        t("operations.conflict_resolved"),
      );
    },
    [runMutation],
  );

  const saveConflict = useCallback(
    async (path: string, text: string) => {
      return runMutation(
        t("operations.saving_resolution"),
        (repoPath) => gitApi.saveConflict(repoPath, path, text),
        t("operations.conflict_resolved"),
      );
    },
    [runMutation],
  );

  const cherryPickCommit = useCallback(
    async (oid: string, tabId = activeTabIdRef.current) => {
      const ok = await runMutation(
        t("operations.cherry_picking", { value: oid.slice(0, 7) }),
        (repoPath) => gitApi.cherryPickCommit(repoPath, oid),
        t("operations.cherry_picked_commit"),
        { tabId },
      );
      if (!ok) await refreshAfterReplay(tabId);
      return ok;
    },
    [activeTabIdRef, refreshAfterReplay, runMutation],
  );

  const resetCommit = useCallback(
    async (oid: string, mode: ResetMode) => {
      const shortId = oid.slice(0, 7);
      return runMutation(
        t("operations.resetting_to", { value: shortId }),
        (repoPath) => gitApi.resetToCommit(repoPath, oid, mode),
        t("operations.reset_to", { value: mode, value2: shortId }),
      );
    },
    [runMutation],
  );

  const createPatch = useCallback(
    async (commit: CommitSummary) => {
      const repoPath = activeRepoPath();
      const tabId = activeTabIdRef.current;
      if (!repoPath) return;
      const dest = await save({
        title: t("operations.save_patch"),
        defaultPath: patchFileName(commit),
        filters: [{ name: t("operations.patch"), extensions: ["patch"] }],
      });
      if (typeof dest !== "string" || !dest) return;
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
    [activeRepoPath, activeTabIdRef, runActivity],
  );

  const applyPatch = useCallback(async () => {
    const selected = await open({
      multiple: false,
      title: t("operations.apply_patch"),
      filters: [{ name: t("operations.patch"), extensions: ["patch", "diff"] }],
    });
    if (typeof selected !== "string" || !selected) return;
    const tabId = activeTabIdRef.current;
    const ok = await runMutation(
      t("operations.applying_patch"),
      (repoPath) => gitApi.applyPatch(repoPath, selected),
      t("operations.applied_patch"),
      { tabId },
    );
    if (!ok) await refreshAfterReplay(tabId);
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const addRemote = useCallback(
    async (name: string, url: string) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const added = await runMutation(
        t("operations.adding", { value: name }),
        (repoPath) => gitApi.addRemote(repoPath, name, url),
        t("operations.added", { value: name }),
        { tabId },
      );
      if (!added || !ownsSession()) return false;
      await runMutation(
        t("operations.fetching_2", { value: name }),
        (repoPath, activityId) => gitApi.fetchRemote(repoPath, activityId, name),
        undefined,
        { cancellable: true, tabId },
      );
      if (!ownsSession()) return true;
      patchSession(tabId, {
        commitsLoaded: false,
        commitsHasMore: true,
      });
      refetchStaleHistory(tabId);
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, operations, patchSession, refetchStaleHistory, runMutation],
  );

  const setRemoteUrl = useCallback(
    async (name: string, url: string) => runMutation(
      t("git.remote.updating", { name }),
      (repoPath) => gitApi.setRemoteUrl(repoPath, name, url),
      t("git.remote.updated", { name }),
    ),
    [runMutation],
  );

  const setRemotePushUrls = useCallback(async (name: string, urls: string[], fingerprint: string) => runMutation(
    t("git.remote.updatingPush", {name}), path => gitApi.setRemotePushUrls(path,name,urls,fingerprint), t("git.remote.pushUpdated", {name}),
  ), [runMutation]);

  const renameRemote = useCallback(async (name: string, newName: string) => {
    const tabId = activeTabIdRef.current;
    const previous = sessionsRef.current[tabId]?.snapshot;
    const ok = await runMutation(t("git.remote.renaming", {name}), path => gitApi.renameRemote(path,name,newName), t("git.remote.renamed", {name:newName}), {tabId});
    if (!ok) return false;
    const current = sessionsRef.current[tabId];
    if (current) {
      const next = renamedRemoteViews(current.historyRevs,current.historyExpanded ?? DEFAULT_HISTORY_EXPANDED,name,newName,previous?.branches.remote.map(branch => branch.name) ?? [],previous?.branches.local.map(branch => branch.name) ?? []);
      if (current.comparison) {
        const comparison = current.comparison;
        const base = {rev:next.renameRef(comparison.base.rev),label:next.renameRef(comparison.base.label)};
        const head = {rev:next.renameRef(comparison.head.rev),label:next.renameRef(comparison.head.label)};
        if (base.rev !== comparison.base.rev || head.rev !== comparison.head.rev) void loadComparison(base,head,tabId);
      }
      setHistoryRevs(next.revs,tabId);
      setHistoryExpanded(next.expanded,tabId);
      patchSession(tabId,{commitsLoaded:false,commitsHasMore:true});
      refetchStaleHistory(tabId);
    }
    await ensureBranches(true,tabId);
    return true;
  }, [activeTabIdRef, ensureBranches, loadComparison, patchSession, refetchStaleHistory, runMutation, setHistoryExpanded, setHistoryRevs]);

  const deleteRemote = useCallback(
    async (name: string) => {
      const tabId = activeTabIdRef.current;
      const removed = await runMutation(
        t("operations.removing", { value: name }),
        (repoPath) => gitApi.deleteRemote(repoPath, name),
        t("operations.removed", { value: name }),
        { tabId },
      );
      if (!removed) return false;
      const prefix = `${name}/`;
      const snapshot = sessionsRef.current[tabId]?.snapshot;
      if (snapshot) {
        patchSession(tabId, {
          snapshot: {
            ...snapshot,
            remotes: snapshot.remotes.filter((remote) => remote.name !== name),
            branches: {
              ...snapshot.branches,
              remote: snapshot.branches.remote.filter((branch) => !branch.name.startsWith(prefix)),
            },
          },
        });
      }
      const next = sessionsRef.current[tabId];
      if (next?.historyRevs.some((rev) => rev === name || rev.startsWith(prefix))) {
        setHistoryRevs(
          next.historyRevs.filter((rev) => rev !== name && !rev.startsWith(prefix)),
          tabId,
        );
      }
      const expanded = next?.historyExpanded;
      if (expanded) {
        const folder = `remote:${name}`;
        const filtered = expanded.filter((id) => id !== folder && !id.startsWith(`${folder}/`));
        if (filtered.length !== expanded.length) setHistoryExpanded(filtered, tabId);
      }
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, patchSession, runMutation, setHistoryExpanded, setHistoryRevs],
  );

  const stashSave = useCallback(
    async (message: string, includeUntracked: boolean, paths?: string[]) => {
      return runMutation(
        t("operations.saving_stash"),
        (repoPath) => gitApi.stashSave(repoPath, message, includeUntracked, paths),
        t("operations.saved_stash"),
      );
    },
    [runMutation],
  );

  const ignorePaths = useCallback(
    async (patterns: string[]) => {
      return runMutation(
        t("operations.updating_gitignore"),
        (repoPath) => gitApi.ignorePatterns(repoPath, patterns),
        patterns.length === 1 ? t("operations.ignored", { value: patterns[0] }) : t("operations.ignoredPatterns", { count: patterns.length }),
      );
    },
    [runMutation],
  );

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

  const repoFilePath = useCallback(
    (path: string) => {
      const root = activeRepoPath();
      return root ? joinRoot(root, path) : null;
    },
    [activeRepoPath],
  );

  const openRepoFile = useCallback(
    async (path: string) => {
      const full = repoFilePath(path);
      if (!full) return;
      try {
        await gitApi.openInFileManager(full);
      } catch (error) {
        reportError(error);
      }
    },
    [repoFilePath],
  );

  const revealRepoFile = useCallback(
    async (path: string) => {
      const full = repoFilePath(path);
      if (!full) return;
      try {
        await gitApi.revealInFileManager(full);
      } catch (error) {
        reportError(error);
      }
    },
    [repoFilePath],
  );

  const openInEditor = useCallback(
    async (path?: string, line?: number | null) => {
      const full = path ? repoFilePath(path) : activeRepoPath();
      if (!full) return;
      try {
        await gitApi.openInEditor(full, line);
      } catch (error) {
        reportError(error);
      }
    },
    [activeRepoPath, repoFilePath],
  );

  const openDifftool = useCallback(
    async (source: FileSource) => {
      const repoPath = activeRepoPath();
      if (!repoPath) return;
      try {
        await gitApi.openDifftool(repoPath, source);
      } catch (error) {
        reportError(error);
      }
    },
    [activeRepoPath],
  );

  const runMergetool = useCallback(
    async (path: string) => {
      return runMutation(
        t("operations.waiting_for_the_merge_tool", { value: path }),
        (repoPath) => gitApi.runMergetool(repoPath, path),
      );
    },
    [runMutation],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ message: string }>("tool-error", (event) => {
      toast.error(event.payload.message);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const stashApply = useCallback(
    async (id: string) => {
      await runMutation(t("operations.applying_stash"), (repoPath) => gitApi.stashApply(repoPath, id), t("operations.applied_stash"));
    },
    [runMutation],
  );

  const stashPop = useCallback(
    async (id: string) => {
      await runMutation(t("operations.popping_stash"), (repoPath) => gitApi.stashPop(repoPath, id), t("operations.popped_stash"));
    },
    [runMutation],
  );

  const stashDrop = useCallback(
    async (id: string) => {
      await runMutation(t("operations.dropping_stash"), (repoPath) => gitApi.stashDrop(repoPath, id), t("operations.dropped_stash"));
    },
    [runMutation],
  );

  /** Refetches the diffs on screen, e.g. after the whitespace option changes. */
  const reloadDiffs = useCallback(async () => {
    const repoPath = activeRepoPath();
    const tabId = activeTabIdRef.current;
    const current = sessionsRef.current[tabId];
    if (!repoPath || !current) return;
    const ws = diffOptions(prefsRef.current);
    const reportIfCurrent = (isCurrent: () => boolean) => (error: unknown) => {
      if (isCurrent()) reportError(error);
    };
    const jobs: Promise<void>[] = [];
    const change = current.changeSelection;
    if (change) {
      const isCurrent = operations.latestRead(tabId, "change");
      jobs.push(
        gitApi.getWorkdirDiff(repoPath, change.path, change.staged, ws).then((changeDiff) => {
          if (isCurrent()) patchSession(tabId, { changeDiff });
        }).catch(reportIfCurrent(isCurrent)),
      );
    }
    const comparison = current.comparison;
    const history = current.historySelection;
    if (comparison?.path) {
      const isCurrent = operations.latestRead(tabId, "compare");
      jobs.push(
        gitApi
          .compareFileDiff(repoPath, comparison.base.rev, comparison.head.rev, comparison.path, ws)
          .then((historyDiff) => {
            if (isCurrent()) patchSession(tabId, { historyDiff });
          }).catch(reportIfCurrent(isCurrent)),
      );
    } else if (history?.path && current.historyDiff && !current.historyDiff.binary) {
      const isCurrent = operations.latestRead(tabId, "history");
      jobs.push(
        gitApi.getCommitDiff(repoPath, history.id, history.path, ws).then((historyDiff) => {
          patchSession(tabId, { historyDiff }, isCurrent);
        }).catch(reportIfCurrent(isCurrent)),
      );
    }
    const stash = current.stashSelection;
    if (stash?.path && current.stashDiff && !current.stashDiff.binary) {
      const isCurrent = operations.latestRead(tabId, "stash");
      jobs.push(
        gitApi.getStashDiff(repoPath, stash.id, stash.path, ws).then((stashDiff) => {
          patchSession(tabId, { stashDiff }, isCurrent);
        }).catch(reportIfCurrent(isCurrent)),
      );
    }
    await Promise.all(jobs);
  }, [activeRepoPath, activeTabIdRef, prefsRef, operations, patchSession]);

  const previousDiffOptions = useRef<ReturnType<typeof diffOptions> | undefined>(undefined);
  useEffect(() => {
    if (!prefsReady) return;
    const current = diffOptions(prefs);
    if (previousDiffOptions.current !== undefined && previousDiffOptions.current !== current) void reloadDiffs();
    previousDiffOptions.current = current;
  }, [prefs, prefsReady, reloadDiffs]);

  const state = useMemo<GitState>(
    () => ({
      recents,
      tabs,
      activeTabId,
      activeTab,
      snapshot: session?.snapshot ?? null,
      commits: session?.commits ?? NO_COMMITS,
      commitsHasMore: session?.commitsHasMore ?? true,
      commitsLoading: session?.commitsLoading ?? false,
      historyRevs: session?.historyRevs ?? NO_REVS,
      historyExpanded: session?.historyExpanded ?? null,
      view: session?.view ?? "changes",
      changeSelection: session?.changeSelection ?? null,
      historySelection: session?.historySelection ?? null,
      changeDiff: session?.changeDiff ?? null,
      historyDiff: session?.historyDiff ?? null,
      commitDetails: session?.commitDetails ?? null,
      comparison: session?.comparison ?? null,
      stashSelection: session?.stashSelection ?? null,
      stashDetails: session?.stashDetails ?? null,
      stashDiff: session?.stashDiff ?? null,
      stashes: session?.snapshot?.stashes ?? NO_STASHES,
      fileFocus: session?.fileFocus ?? null,
      commitDraft: session?.commitDraft ?? null,
      commitEditor: session?.commitEditor ?? null,
      openPanel,
      prefs,
      prefsReady,
      gitMissing,
      kindPrompt,
      loading,
      publishPrompt,
    }),
    [activeTab, activeTabId, gitMissing, kindPrompt, loading, openPanel, prefs, prefsReady, publishPrompt, recents, session, tabs],
  );

  // Every action reads refs rather than render state, so this object keeps its
  // identity and the context value never changes after mount.
  const actions = useMemo<GitActions>(
    () => ({
      setCommitEditor,
      setView,
      setOpenPanel,
      showFile,
      openRepoFile,
      revealRepoFile,
      openInEditor,
      openDifftool,
      runMergetool,
      ignorePaths,
      runActivity,
      cancelActivity,
      beginActivity,
      endActivity,
      setActiveTab,
      openWelcomeTab,
      closeTab,
      reorderTabs,
      openFolder,
      openPath,
      chooseRepoKind,
      dismissRepoKind,
      setTabMeta,
      retargetRepoTab,
      changeWorktree,
      cloneRepository,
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
      selectStash,
      selectStashFile,
      closeFile,
      closeStash,
      closeCommit,
      stage,
      unstage,
      discard,
      applyLines,
      commit,
      commitAndPush,
      undoLastCommit,
      checkoutDetached,
      updateSubmodules,
      changeSubmodule,
      checkoutBranch,
      fetchRemote,
      fetchAllRemotes,
      pullRemote,
      pushRemote,
      dismissPublish,
      confirmPublish,
      createBranch,
      renameBranch,
      setBranchUpstream,
      createTag,
      deleteTag,
      pushTag,
      deleteRemoteTag,
      deleteBranch,
      revertCommit,
      cherryPickCommit,
      rebaseOnto,
      rebaseInteractive,
      rebaseContinue,
      rebaseSkip,
      rebaseAbort,
      mergeRef,
      operationContinue,
      operationAbort,
      changeSparseCheckout,
      changeLfs,
      resolveConflict,
      saveConflict,
      resetCommit,
      createPatch,
      applyPatch,
      addRemote,
      setRemoteUrl,
      renameRemote,
      setRemotePushUrls,
      deleteRemote,
      stashSave,
      stashApply,
      stashPop,
      stashDrop,
      updatePrefs,
      setDiffOptions,
      updatePanelLayout,
    }),
    [
      setCommitEditor,
      setView,
      setOpenPanel,
      showFile,
      openRepoFile,
      revealRepoFile,
      openInEditor,
      openDifftool,
      runMergetool,
      ignorePaths,
      runActivity,
      cancelActivity,
      beginActivity,
      endActivity,
      setActiveTab,
      openWelcomeTab,
      closeTab,
      reorderTabs,
      openFolder,
      openPath,
      chooseRepoKind,
      dismissRepoKind,
      setTabMeta,
      retargetRepoTab,
      changeWorktree,
      cloneRepository,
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
      selectStash,
      selectStashFile,
      closeFile,
      closeStash,
      closeCommit,
      stage,
      unstage,
      discard,
      applyLines,
      commit,
      commitAndPush,
      undoLastCommit,
      checkoutDetached,
      updateSubmodules,
      changeSubmodule,
      checkoutBranch,
      fetchRemote,
      fetchAllRemotes,
      pullRemote,
      pushRemote,
      dismissPublish,
      confirmPublish,
      createBranch,
      renameBranch,
      setBranchUpstream,
      createTag,
      deleteTag,
      pushTag,
      deleteRemoteTag,
      deleteBranch,
      revertCommit,
      cherryPickCommit,
      rebaseOnto,
      rebaseInteractive,
      rebaseContinue,
      rebaseSkip,
      rebaseAbort,
      mergeRef,
      operationContinue,
      operationAbort,
      changeSparseCheckout,
      changeLfs,
      resolveConflict,
      saveConflict,
      resetCommit,
      createPatch,
      applyPatch,
      addRemote,
      setRemoteUrl,
      renameRemote,
      setRemotePushUrls,
      deleteRemote,
      stashSave,
      stashApply,
      stashPop,
      stashDrop,
      updatePrefs,
      setDiffOptions,
      updatePanelLayout,
    ],
  );

  const [store] = useState(() => createStore(state));
  useLayoutEffect(() => {
    store.set(state);
  }, [state, store]);
  const context = useMemo(() => ({ store, actions }), [actions, store]);

  return (
    <GitContext.Provider value={context}>
      {children}
    </GitContext.Provider>
  );
}

/**
 * Reads the named state fields and actions. The component re-renders only
 * when one of the named state fields changes identity; actions never change.
 */
export function useGitPick<K extends keyof GitContextValue>(keys: readonly K[]): Pick<GitContextValue, K> {
  const context = useContext(GitContext);
  if (!context) {
    throw new Error("useGitPick must be used within GitProvider");
  }
  const { store, actions } = context;
  const keyText = keys.join(",");
  const select = useCallback(
    (current: GitState) => {
      const picked = {} as Pick<GitContextValue, K>;
      for (const name of keyText.split(",") as K[]) {
        picked[name] = (
          name in actions ? actions[name as keyof GitActions] : current[name as keyof GitState]
        ) as GitContextValue[K];
      }
      return picked;
    },
    [actions, keyText],
  );
  return useSyncExternalStoreWithSelector(store.subscribe, store.get, store.get, select, shallowEqual);
}

/**
 * Subscribes to one value derived from state. The selector must return a
 * primitive or an existing reference, since results are compared with Object.is.
 */
export function useGitSelect<T>(selector: (state: GitState) => T): T {
  const context = useContext(GitContext);
  if (!context) {
    throw new Error("useGitSelect must be used within GitProvider");
  }
  const { store } = context;
  return useSyncExternalStoreWithSelector(store.subscribe, store.get, store.get, selector);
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
