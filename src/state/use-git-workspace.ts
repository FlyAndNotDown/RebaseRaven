import { useWorkspaceSelect } from "./workspace-context";
import { reportError } from "./repository-error";
import { useActivityActions } from "./activity-context";
import { RepositoryOperations } from "./repository-operations";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import { sameRepoPath } from "@/lib/format";
import { canClearCommitEditor, commitEditorSubmission, editCommitEditor, type CommitEditorState } from "@/state/commit-editor";
import {
  WELCOME_TAB_ID,
  emptySession,
  findRepoTab,
  reorderAppTabs,
  relocatedSession,
  tabFromSnapshot,
  type PublishPrompt,
  type RepoSession,
  type RepoTab,
} from "@/state/session";
import type { WorkspaceSnapshot } from "@/types/git";

export function useGitWorkspace() {
  const workspace = useWorkspaceSelect(state => state);
  const {
    activeTab, activeTabId, activeTabIdRef, tabs, tabsRef, commitTabs, commitActiveTabId,
    loading, refreshRecents, retargetRepoTab: retargetTab, savedHistory,
  } = workspace;
  const { runActivity } = useActivityActions();
  const [sessions, setSessions] = useState<Record<string, RepoSession>>({});
  const sessionsRef = useRef(sessions);
  const [operations] = useState(() => new RepositoryOperations());
  const initialReads = useRef(new Map<string, () => boolean>());
  const [publishPrompt, setPublishPrompt] = useState<PublishPrompt | null>(null);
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

  const retargetRepoTab = useCallback((id: string, path: string, name: string, preserveSession = false) => {
    const moved = retargetTab(id, path, name, preserveSession);
    if (!moved || id === moved.targetId) return id;
    operations.close(id);
    setPublishPrompt(prompt => prompt?.tabId === id ? null : prompt);
    const { [id]: previous, ...rest } = sessionsRef.current;
    if (previous) {
      if (preserveSession && !moved.duplicate) rest[moved.targetId] = relocatedSession(previous, path, name);
      commitSessions(rest);
    }
    return moved.targetId;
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

  const initializeTab = useCallback((tabId: string, snapshot: WorkspaceSnapshot) => {
    const current = sessionsRef.current;
    // Opening a nested folder can resolve to a tab that has already moved on.
    // Only refreshes and mutations replace an initialized snapshot.
    if (current[tabId]?.snapshot) return;
    commitSessions({
      ...current,
      [tabId]: { ...(current[tabId] ?? newSession(snapshot.repo.path)), snapshot },
    });
    syncTabMeta(tabId, snapshot);
  }, [commitSessions, newSession, syncTabMeta]);

  const hydrateRepo = useCallback(
    async (tabId: string) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      if (!tab || tab.kind !== "repo" || tab.vcs === "perforce") return;
      if (sessionsRef.current[tabId]?.snapshot) return;

      const pending = initialReads.current;
      if (pending.get(tabId)?.()) return;
      const { valid } = operations.read(tabId);
      pending.set(tabId, valid);
      try {
        const snapshot = await runActivity(
          t("operations.opening_repository"),
          tab.path,
          () => gitApi.openRepository(tab.path),
          false,
          tabId,
        );
        if (!valid() || !tabsRef.current.some((item) => item.id === tabId)) return;
        const { path, name } = snapshot.repo;
        const targetId = sameRepoPath(tab.path, path) ? tabId : retargetRepoTab(tabId, path, name, true);
        initializeTab(targetId, snapshot);
        await refreshRecents();
      } catch (error) {
        if (valid() && !sessionsRef.current[tabId]?.snapshot) reportError(error);
      } finally {
        if (pending.get(tabId) === valid) pending.delete(tabId);
      }
    },
    [initializeTab, operations, refreshRecents, retargetRepoTab, runActivity, tabsRef],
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

  const loadGitTab = useCallback(async (path: string) => {
    const snapshot = await runActivity(t("operations.opening_repository"), path, () =>
      gitApi.openRepository(path),
    );
    const tab = findRepoTab(tabsRef.current, snapshot.repo.path, "git") ?? tabFromSnapshot(snapshot);
    initializeTab(tab.id, snapshot);
    return tab;
  }, [initializeTab, runActivity, tabsRef]);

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

  return {
    workspace,
    sessions, sessionsRef, operations, publishPrompt, setPublishPrompt, session, retargetRepoTab, patchSession,
    setCommitEditor, clearSubmittedEditor, activeRepoPath, setActiveTab, loadGitTab, reorderTabs, openWelcomeTab,
    closeTab, closeRepo, revealRepo, openTerminal,
  };
}
