import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { t } from "@/i18n";
import { normalizeRepoPath } from "@/lib/format";
import { workspaceApi } from "@/lib/workspace";
import { useActivityActions } from "./activity-context";
import { useGitPick } from "./git-context";
import { reportError } from "./repository-error";
import { findRepoTab, placeOpenedRepoTab, tabFromPath, type RepoTab, type VcsKind } from "./session";
import { useWorkspacePick } from "./workspace-context";

type RepoKindPrompt = {
  path: string;
  gitPath: string;
  client: string;
  port: string;
  root: string;
};

interface WorkspaceNavigation {
  kindPrompt: RepoKindPrompt | null;
  openPath: (path: string, vcs?: VcsKind) => Promise<void>;
  openFolder: () => Promise<void>;
  chooseRepoKind: (vcs: VcsKind) => void;
  dismissRepoKind: () => void;
}
const NavigationContext = createContext<WorkspaceNavigation | null>(null);

export function WorkspaceNavigationProvider({ children }: { children: ReactNode }) {
  const { tabsRef, commitTabs, commitActiveTabId, refreshRecents } = useWorkspacePick(["tabsRef", "commitTabs", "commitActiveTabId", "refreshRecents"]);
  const { loadGitTab, setActiveTab } = useGitPick(["loadGitTab", "setActiveTab"]);
  const { runActivity } = useActivityActions();
  const openingPathsRef = useRef(new Set<string>());
  const [kindPrompt, setKindPromptState] = useState<RepoKindPrompt | null>(null);
  const kindPromptRef = useRef<RepoKindPrompt | null>(null);
  const setKindPrompt = useCallback((next: RepoKindPrompt | null) => {
    kindPromptRef.current = next;
    setKindPromptState(next);
  }, []);

  const focusTab = useCallback((tab: RepoTab) => {
    const next = placeOpenedRepoTab(tabsRef.current, tab);
    if (next !== tabsRef.current) commitTabs(next);
    if (tab.vcs === "git") setActiveTab(tab.id);
    else commitActiveTabId(tab.id);
  }, [tabsRef, commitTabs, setActiveTab, commitActiveTabId]);

  const openKnownPath = useCallback(async (path: string, vcs: VcsKind) => {
    const existing = findRepoTab(tabsRef.current, path, vcs);
    if (existing || vcs === "perforce") {
      focusTab(existing ?? tabFromPath(path, undefined, vcs));
      return;
    }
    const key = "git\n" + normalizeRepoPath(path);
    if (openingPathsRef.current.has(key)) return;
    openingPathsRef.current.add(key);
    try {
      focusTab(await loadGitTab(path));
      await refreshRecents();
    } catch (error) {
      reportError(error);
    } finally {
      openingPathsRef.current.delete(key);
    }
  }, [tabsRef, focusTab, loadGitTab, refreshRecents]);

  const openPath = useCallback(async (path: string, vcs?: VcsKind) => {
    if (vcs) {
      await openKnownPath(path, vcs);
      return;
    }
    const pendingKey = `detect\n${normalizeRepoPath(path)}`;
    if (openingPathsRef.current.has(pendingKey)) return;
    openingPathsRef.current.add(pendingKey);
    try {
      const detected = await runActivity(t("operations.opening_repository"), path, () =>
        workspaceApi.detectRepository(path),
      );
      if (detected.kind === "git") {
        await openKnownPath(detected.path, "git");
        return;
      }
      if (detected.kind === "perforce") {
        await openKnownPath(detected.connection.root || path, "perforce");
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
  }, [openKnownPath, runActivity, setKindPrompt]);

  const chooseRepoKind = useCallback((vcs: VcsKind) => {
    const prompt = kindPromptRef.current;
    setKindPrompt(null);
    if (!prompt) return;
    void openKnownPath(vcs === "git" ? prompt.gitPath : prompt.root, vcs);
  }, [openKnownPath, setKindPrompt]);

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

  const value = useMemo(() => ({ kindPrompt, openPath, openFolder, chooseRepoKind, dismissRepoKind }),
    [kindPrompt, openPath, openFolder, chooseRepoKind, dismissRepoKind]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useWorkspaceNavigation() {
  const value = useContext(NavigationContext);
  if (!value) throw new Error("WorkspaceNavigationProvider is required");
  return value;
}
