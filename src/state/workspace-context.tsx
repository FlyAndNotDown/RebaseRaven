import { workspaceApi } from "@/lib/workspace";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { gitApi, GIT_MISSING, subscribeGitMissing } from "@/lib/git";
import { defaultPrefs, normalizePrefs, sameLayout } from "@/lib/prefs";
import { sameRepoPath } from "@/lib/format";
import type { AppPrefs, AppSession, PanelLayout, PanelLayoutId, RecentRepo } from "@/types/git";
import { asVcs, lookupPathList, tabFromPath, WELCOME_TAB_ID, type AppTab, type RepoTab } from "./session";
import { ActivityProvider, useActivityActions } from "./activity-context";
import { createStore, shallowEqual, type Store } from "./store";
import { OPEN_SETTINGS_EVENT, reportError } from "./repository-error";

export type Panel = "lfs" | "sparse-checkout" | "reflog" | "add-submodule" | "palette" | "settings" | "settings-about" | "new-branch";
const WELCOME_TAB: AppTab = { id: WELCOME_TAB_ID, kind: "welcome" };

function useWorkspaceState() {
  const { setActivityOwner } = useActivityActions();
  const activeTabIdRef = useRef(WELCOME_TAB_ID);
  const [recents, setRecents] = useState<RecentRepo[]>([]);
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
    const active = activeTab?.kind === "repo" ? activeTab.id : "welcome";
    const historyRevs = historyRevsMapRef.current;
    const historyExpanded = historyExpandedMapRef.current;
    void workspaceApi.saveSession({ openPaths, openRepos, active, historyRevs, historyExpanded, p4PendingExpanded:p4PendingExpandedRef.current }).catch(() => undefined);
  }, []);

  const commitTabs = useCallback((next: AppTab[]) => {
    const previous = tabsRef.current;
    tabsRef.current = next;
    setTabs(next);
    if (next.length !== previous.length || next.some((tab, index) => {
      const prior = previous[index];
      return tab.id !== prior.id || (tab.kind === "repo" && prior.kind === "repo" && tab.path !== prior.path);
    })) persistSession();
  }, [persistSession]);
  const commitActiveTabId = useCallback((next: string) => {
    if (activeTabIdRef.current === next) return;
    activeTabIdRef.current = next;
    setActivityOwner(next);
    setActiveTabId(next);
    persistSession();
  }, [persistSession, setActivityOwner]);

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
      const duplicate = current.find((item) => item.id === replacement.id && item.id !== id);
      const next = duplicate
        ? current.filter((item) => item.id !== id)
        : current.map((item) => (item.id === id ? replacement : item));
      if (preserveSession && !duplicate) {
        for (const map of [historyRevsMapRef, historyExpandedMapRef]) {
          const saved = lookupPathList(map.current, tab.path);
          if (saved) map.current = { ...map.current, [path]: saved };
        }
      }
      commitTabs(next);
      if (activeTabIdRef.current === id && id !== replacement.id) {
        commitActiveTabId(duplicate?.id ?? replacement.id);
      }
      return { replacement, duplicate };
    },
    [commitActiveTabId, commitTabs, setTabMeta],
  );

  const savedHistory = useCallback((path: string) => ({
    revs: lookupPathList(historyRevsMapRef.current, path) ?? [],
    expanded: lookupPathList(historyExpandedMapRef.current, path),
  }), []);

  const saveHistory = useCallback((path: string, field: "revs" | "expanded", values: string[]) => {
    const map = field === "revs" ? historyRevsMapRef : historyExpandedMapRef;
    map.current = { ...map.current, [path]: values };
    persistSession();
  }, [persistSession]);

  const restoreSession = useCallback((session: AppSession, recentsList: RecentRepo[]) => {
    const nextTabs: AppTab[] = [];
    let activeId: string | null = null;
    const historyRevsMap = session.historyRevs ?? {};
    const historyExpandedMap = session.historyExpanded ?? {};
    historyRevsMapRef.current = historyRevsMap;
    historyExpandedMapRef.current = historyExpandedMap;
    p4PendingExpandedRef.current = session.p4PendingExpanded ?? {};
    setP4PendingExpandedState(p4PendingExpandedRef.current);

    const entries =
      session.openRepos && session.openRepos.length > 0
        ? session.openRepos.map((item) => ({ path: item.path, vcs: asVcs(item.vcs) }))
        : session.openPaths.map((path) => ({ path, vcs: "git" as const }));
    const legacyActive =
      session.active !== "welcome" &&
      !session.active.startsWith("repo:") &&
      !session.active.startsWith("p4:");

    for (const entry of entries) {
      const recent = recentsList.find((item) => sameRepoPath(item.path, entry.path));
      const tab = tabFromPath(entry.path, recent?.name, entry.vcs);
      if (nextTabs.some((item) => item.id === tab.id)) continue;
      nextTabs.push(tab);
      if (
        session.active === tab.id ||
        (legacyActive && entry.vcs === "git" && sameRepoPath(session.active, entry.path))
      ) {
        activeId = tab.id;
      }
    }

    // Welcome is the page behind the tabs, not a tab. Show it when it was focused, or when nothing is open.
    if (session.active === "welcome" || nextTabs.length === 0) {
      activeId = WELCOME_TAB_ID;
    } else if (!activeId) {
      activeId = nextTabs.find((tab) => tab.kind === "repo")?.id ?? WELCOME_TAB_ID;
    }

    commitTabs(nextTabs);
    commitActiveTabId(activeId);
  }, [commitActiveTabId, commitTabs]);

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
        const [recentsList, session, , executables] = await Promise.all([
          workspaceApi.listRecents(),
          workspaceApi.loadSession(),
          preferences,
          gitApi.gitExecutables().catch(() => null),
        ]);
        if (disposed) return;
        setRecents(recentsList);
        restoreSession(session, recentsList);
        if (executables) {
          const missing = executables.active === null;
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

  const forgetRecent = useCallback(async (path: string) => {
    try {
      setRecents(await workspaceApi.forgetRecent(path));
    } catch (error) {
      reportError(error);
    }
  }, []);

  const refreshRecents = useCallback(async () => {
    try {
      setRecents(await workspaceApi.listRecents());
    } catch (error) {
      reportError(error);
    }
  }, []);

  const setP4PendingExpanded = useCallback((path: string, update: (current: string[] | undefined) => string[]) => {
    const next = [...new Set(update(p4PendingExpandedRef.current[path]))];
    p4PendingExpandedRef.current = {...p4PendingExpandedRef.current, [path]:next};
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

  const setDiffOptions = useCallback(async (options: { split?: boolean; ignoreWhitespace?: boolean; ignoreLineEndings?: boolean; fullContext?: boolean }) => {
    const before = prefsRef.current;
    await updatePrefs({ ...before, diffSplit: options.split ?? before.diffSplit,
      diffIgnoreWhitespace: options.ignoreWhitespace ?? before.diffIgnoreWhitespace,
      diffIgnoreLineEndings: options.ignoreLineEndings ?? before.diffIgnoreLineEndings,
      diffFullContext: options.fullContext ?? before.diffFullContext });
  }, [updatePrefs]);

  return {
    tabs, tabsRef, commitTabs, activeTab, activeTabId, activeTabIdRef, commitActiveTabId,
    recents, refreshRecents, forgetRecent, setTabMeta, retargetRepoTab,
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
  const state = useWorkspaceState();
  const [store] = useState(() => createStore(state));
  useLayoutEffect(() => { store.set(state); }, [store, state]);
  return <WorkspaceContext.Provider value={store}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspaceSelect<T>(select: (state: WorkspaceState) => T, equal?: (a: T, b: T) => boolean) {
  const store = useContext(WorkspaceContext);
  if (!store) throw new Error("WorkspaceProvider is required");
  return useSyncExternalStoreWithSelector(store.subscribe, store.get, store.get, select, equal);
}

export function useWorkspacePick<K extends keyof WorkspaceState>(keys: readonly K[]) {
  return useWorkspaceSelect(state => {
    const picked = {} as Pick<WorkspaceState, K>;
    for (const key of keys) picked[key] = state[key];
    return picked;
  }, shallowEqual);
}
