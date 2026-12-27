import { workspaceApi } from "@/lib/workspace";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { gitApi, GIT_MISSING, subscribeGitMissing } from "@/lib/git";
import { defaultPrefs, normalizePrefs, sameLayout } from "@/lib/prefs";
import { sameRepoPath } from "@/lib/format";
import type { AppPrefs, AppSession, PanelLayout, PanelLayoutId, RecentRepo, VcsKind } from "@/types/git";
import { lookupPathList, restoreWorkspaceTabs, tabFromPath, WELCOME_TAB_ID, withPathList, type AppTab, type RepoTab } from "./session";
import { ActivityProvider, useActivityActions } from "./activity-context";
import { usePublishedStore, useStorePick, useStoreSelector, type Store } from "./store";
import { OPEN_SETTINGS_EVENT, reportError } from "./repository-error";

export type Panel = "lfs" | "sparse-checkout" | "reflog" | "add-submodule" | "palette" | "settings" | "settings-about" | "new-branch";
const WELCOME_TAB: AppTab = { id: WELCOME_TAB_ID, kind: "welcome" };
const NO_RECENTS: RecentRepo[] = [];

function tabLocationsChanged(previous: AppTab[], next: AppTab[]) {
  if (previous === next) return false;
  return next.length !== previous.length || next.some((tab, index) => {
    const prior = previous[index];
    return tab.id !== prior.id || (tab.kind === "repo" && prior.kind === "repo" && tab.path !== prior.path);
  });
}

function useWorkspaceState() {
  const { setActivityOwner } = useActivityActions();
  const activeTabIdRef = useRef(WELCOME_TAB_ID);
  const [recents, setRecents] = useState<RecentRepo[] | null>(null);
  const recentTasks = useRef<Promise<void> | null>(null);
  const [tabs, setTabs] = useState<AppTab[]>([]);
  const [activeTabId, setActiveTabId] = useState(WELCOME_TAB_ID);
  const [loading, setLoading] = useState(true);
  const [openPanel, setOpenPanel] = useState<Panel | null>(null);
  const [prefs, setPrefs] = useState<AppPrefs>(defaultPrefs);
  const [prefsReady, setPrefsReady] = useState(false);
  const [gitMissing, setGitMissing] = useState(false);
  const restoredRef = useRef(false);
  const prefsRef = useRef(prefs);
  const prefsRevisionRef = useRef(0);
  const lastAppliedPrefs = useRef(0);
  const tabsRef = useRef(tabs);
  const historyRevsMapRef = useRef<Record<string, string[]>>({});
  const historyExpandedMapRef = useRef<Record<string, string[]>>({});
  const p4PendingExpandedRef = useRef<Record<string, string[]>>({});
  const [p4PendingExpanded, setP4PendingExpandedState] = useState<Record<string, string[]>>({});
  const persistSession = useCallback(() => {
    if (!restoredRef.current) return;
    const nextTabs = tabsRef.current;
    const nextActiveId = activeTabIdRef.current;
    const repos = nextTabs.filter((tab): tab is RepoTab => tab.kind === "repo");
    const openRepos = repos.map((tab) => ({ path: tab.path, vcs: tab.vcs }));
    const openPaths = repos.map((tab) => tab.path);
    const activeTab = nextTabs.find((tab) => tab.id === nextActiveId);
    const active = activeTab?.kind === "repo" ? activeTab.id : WELCOME_TAB_ID;
    const historyRevs = historyRevsMapRef.current;
    const historyExpanded = historyExpandedMapRef.current;
    void workspaceApi.saveSession({ openPaths, openRepos, active, historyRevs, historyExpanded, p4PendingExpanded:p4PendingExpandedRef.current }).catch(() => undefined);
  }, []);

  // Publish the tab list and its selection together. Persisting either half
  // first can save a closed tab or the welcome page as the active repository.
  const commitTabs = useCallback((next: AppTab[], active = activeTabIdRef.current) => {
    const previous = tabsRef.current;
    if (previous !== next) {
      tabsRef.current = next;
      setTabs(next);
    }
    const focusChanged = activeTabIdRef.current !== active;
    if (focusChanged) {
      activeTabIdRef.current = active;
      setActivityOwner(active);
      setActiveTabId(active);
    }
    if (focusChanged || tabLocationsChanged(previous, next)) persistSession();
  }, [persistSession, setActivityOwner]);
  const commitActiveTabId = useCallback((next: string) => commitTabs(tabsRef.current, next), [commitTabs]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? WELCOME_TAB;
  const setTabMeta = useCallback(
    (id: string, name: string) => {
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.id === id);
      const tab = current[index];
      if (!tab || tab.kind !== "repo" || tab.name === name) return;
      const next = [...current];
      next[index] = { ...tab, name };
      commitTabs(next);
    },
    [commitTabs],
  );

  const retargetRepoTab = useCallback(
    (id: string, path: string, name: string, preserveSession = false) => {
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.id === id);
      const tab = current[index];
      if (!tab || tab.kind !== "repo") return;
      if (sameRepoPath(tab.path, path)) {
        setTabMeta(id, name);
        return;
      }
      const replacement = { ...tabFromPath(path, name, tab.vcs), ...(preserveSession ? { branch: tab.branch, isDetached: tab.isDetached } : {}) };
      const duplicate = current.find(item => item.kind === "repo" && item.id !== id && item.vcs === tab.vcs &&
        (item.id === replacement.id || sameRepoPath(item.path, path)));
      const targetId = duplicate?.id ?? replacement.id;
      const next = duplicate
        ? current.filter((item) => item.id !== id)
        : current.map((item) => (item.id === id ? replacement : item));
      if (preserveSession && !duplicate) {
        for (const map of [historyRevsMapRef, historyExpandedMapRef]) {
          const saved = lookupPathList(map.current, tab.path);
          if (saved) map.current = withPathList(map.current, path, saved);
        }
      }
      commitTabs(next, activeTabIdRef.current === id ? targetId : activeTabIdRef.current);
      return { targetId, duplicate: Boolean(duplicate) };
    },
    [commitTabs, setTabMeta],
  );

  const savedHistory = useCallback((path: string) => ({
    revs: lookupPathList(historyRevsMapRef.current, path) ?? [],
    expanded: lookupPathList(historyExpandedMapRef.current, path),
  }), []);

  const saveHistory = useCallback((path: string, field: "revs" | "expanded", values: string[]) => {
    const map = field === "revs" ? historyRevsMapRef : historyExpandedMapRef;
    map.current = withPathList(map.current, path, values);
    persistSession();
  }, [persistSession]);

  const restoreSession = useCallback((session: AppSession, recentsList: RecentRepo[]) => {
    historyRevsMapRef.current = session.historyRevs ?? {};
    historyExpandedMapRef.current = session.historyExpanded ?? {};
    p4PendingExpandedRef.current = session.p4PendingExpanded ?? {};
    setP4PendingExpandedState(p4PendingExpandedRef.current);

    const opened = tabsRef.current;
    const { tabs: nextTabs, activeId } = restoreWorkspaceTabs(session, recentsList, opened);
    commitTabs(nextTabs, opened.length ? activeTabIdRef.current : activeId);
    if (opened.length) {
      // The menu is available before startup finishes. Persist the merged
      // state once without stealing focus from the user's new tab.
      restoredRef.current = true;
      persistSession();
    }
  }, [commitTabs, persistSession]);

  useEffect(() => {
    const unsubscribe = subscribeGitMissing(() => setGitMissing(true));
    const openSettings = () => setOpenPanel("settings");
    window.addEventListener(OPEN_SETTINGS_EVENT, openSettings);
    return () => {
      unsubscribe();
      window.removeEventListener(OPEN_SETTINGS_EVENT, openSettings);
    };
  }, [setOpenPanel]);

  useEffect(() => {
    let disposed = false;
    const prefsRevision = prefsRevisionRef.current;
    const preferences = workspaceApi.getPrefs().then((loadedPrefs) => {
      if (disposed || prefsRevision !== prefsRevisionRef.current) return;
      const nextPrefs = normalizePrefs(loadedPrefs);
      prefsRef.current = nextPrefs;
      setPrefs(nextPrefs);
      setPrefsReady(true);
    }).catch(() => {
      // Keep analytics stopped if saved preferences could not be read.
    });
    void (async () => {
      try {
        const [recentResult, session, , executables] = await Promise.allSettled([
          workspaceApi.listRecents(),
          workspaceApi.loadSession(),
          preferences,
          gitApi.gitExecutables(),
        ]);
        if (disposed) return;
        const recentsList = recentResult.status === "fulfilled" ? recentResult.value : [];
        if (recentResult.status === "rejected") reportError(recentResult.reason);
        setRecents(current => current ?? recentsList);
        if (session.status === "fulfilled") restoreSession(session.value, recentsList);
        else reportError(session.reason);
        if (executables.status === "fulfilled") {
          const missing = executables.value.active === null;
          setGitMissing(missing);
          if (missing) reportError(GIT_MISSING);
        }
      } catch (error) {
        if (!disposed) reportError(error);
      } finally {
        if (!disposed) {
          restoredRef.current = true;
          setLoading(false);
        }
      }
    })();
    return () => { disposed = true; };
  }, [restoreSession]);

  // Match the order of user actions even when native reads and removals
  // would otherwise start on different worker threads.
  const updateRecents = useCallback((read: () => Promise<RecentRepo[]>) => {
    const next = (recentTasks.current ?? Promise.resolve()).then(read).then(setRecents, reportError);
    recentTasks.current = next;
    return next;
  }, []);

  const forgetRecent = useCallback((path: string, vcs: VcsKind) =>
    updateRecents(() => workspaceApi.forgetRecent(path, vcs)), [updateRecents]);
  const refreshRecents = useCallback(() => updateRecents(workspaceApi.listRecents), [updateRecents]);

  const setP4PendingExpanded = useCallback((path: string, update: (current: string[] | undefined) => string[]) => {
    const lists = p4PendingExpandedRef.current;
    const next = [...new Set(update(lookupPathList(lists, path) ?? undefined))];
    p4PendingExpandedRef.current = withPathList(lists, path, next);
    setP4PendingExpandedState(p4PendingExpandedRef.current);
    persistSession();
  }, [persistSession]);

  const flushPrefs = useCallback(async (next: AppPrefs) => {
    const revision = ++prefsRevisionRef.current;
    const result = normalizePrefs(await workspaceApi.setPrefs(next));
    if (revision < lastAppliedPrefs.current) return prefsRef.current;
    lastAppliedPrefs.current = revision;
    const saved = { ...result, panelLayouts: prefsRef.current.panelLayouts };
    prefsRef.current = saved;
    setPrefs(saved);
    setPrefsReady(true);
    try {
      const executables = await gitApi.gitExecutables();
      if (revision === lastAppliedPrefs.current) setGitMissing(executables.active === null);
    } catch {
      // The choice is already saved. The next launch checks again.
    }
    return saved;
  }, []);

  const updatePrefs = useCallback(
    async (next: AppPrefs) => {
      return flushPrefs(
        normalizePrefs({
          ...prefsRef.current,
          ...next,
          panelLayouts: prefsRef.current.panelLayouts,
        }),
      );
    },
    [flushPrefs],
  );

  const updatePanelLayout = useCallback((id: PanelLayoutId, layout: PanelLayout) => {
    const current = prefsRef.current;
    if (sameLayout(current.panelLayouts[id], layout)) return;
    prefsRef.current = normalizePrefs({
      ...current,
      panelLayouts: { ...current.panelLayouts, [id]: layout },
    });
    setPrefs(prefsRef.current);
    void workspaceApi.savePanelLayouts(prefsRef.current.panelLayouts).catch(reportError);
  }, []);

  const setDiffOptions = useCallback(async (options: { split?: boolean; ignoreWhitespace?: boolean }) => {
    const before = prefsRef.current;
    await updatePrefs({ ...before, diffSplit: options.split ?? before.diffSplit,
      diffIgnoreWhitespace: options.ignoreWhitespace ?? before.diffIgnoreWhitespace });
  }, [updatePrefs]);

  return {
    tabs, tabsRef, commitTabs, activeTab, activeTabId, activeTabIdRef, commitActiveTabId,
    recents: recents ?? NO_RECENTS, refreshRecents, forgetRecent, setTabMeta, retargetRepoTab,
    savedHistory, saveHistory, p4PendingExpanded, setP4PendingExpanded,
    setDiffOptions, openPanel, setOpenPanel, loading, prefs, prefsRef, prefsReady, updatePrefs, updatePanelLayout, gitMissing,
  };
}

type WorkspaceState = ReturnType<typeof useWorkspaceState>;
const WorkspaceContext = createContext<Store<WorkspaceState> | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  return <ActivityProvider initialOwner={WELCOME_TAB_ID}><WorkspaceStateProvider>{children}</WorkspaceStateProvider></ActivityProvider>;
}

function WorkspaceStateProvider({ children }: { children: ReactNode }) {
  const store = usePublishedStore(useWorkspaceState());
  return <WorkspaceContext.Provider value={store}>{children}</WorkspaceContext.Provider>;
}

function useWorkspaceStore() {
  const store = useContext(WorkspaceContext);
  if (!store) throw new Error("WorkspaceProvider is required");
  return store;
}

export function useWorkspaceSelect<T>(select: (state: WorkspaceState) => T, equal?: (a: T, b: T) => boolean) {
  return useStoreSelector(useWorkspaceStore(), select, equal);
}

export function useWorkspacePick<K extends keyof WorkspaceState>(keys: readonly K[]) {
  return useStorePick(useWorkspaceStore(), keys);
}
