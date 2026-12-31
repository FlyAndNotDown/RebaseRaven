import { useMemo } from "react";
import { FolderGit2Icon, GitBranchIcon, GitCommitHorizontalIcon, GlobeIcon, ListIcon, MonitorIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { fuzzyMatcher } from "@/lib/fuzzy";
import { errorMessage, gitApi } from "@/lib/git";
import { rankedMatches } from "@/lib/ranked-matches";
import { useGitPick } from "@/state/git-context";
import { asVcs, checkedOutBranch, repoTabKey } from "@/state/session";
import { useReadRequest } from "@/state/use-read-request";
import { useWorkspaceNavigation } from "@/state/workspace-navigation";
import type { BranchInfo } from "@/types/git";
import type { Command, PalettePage, usePaletteCommands } from "./use-palette-commands";

const LIMIT = 60;
const PREVIEW = 8;
type Catalog = ReturnType<typeof usePaletteCommands>;

function suggestedCommands({ repoOpen, perforce, view }: Catalog, hasRemote: boolean) {
  if (repoOpen) return [
    "switch-branch", "find-commit", "new-branch", view === "history" ? "view-changes" : "view-history",
    hasRemote ? "fetch" : "terminal",
  ];
  if (perforce) return [
    view === "submitted" ? "view-pending" : "view-submitted", "sync", "switch-stream",
    view === "shelves" ? "view-workspace" : "team-shelves", "reconcile",
  ];
  return ["open", "settings"];
}

function searchCommands(commands: Command[], query: string) {
  const text = query.toLowerCase();
  const term = text.replace(/^(git|p4)\s+/, "");
  const match = fuzzyMatcher(term);
  const matches = rankedMatches(commands, LIMIT, command => {
    const name = command.label.toLowerCase();
    const aliases = [command.id.replace(/-/g, " "), ...(command.keywords?.toLowerCase().split("|") ?? [])];
    if (name === term || aliases.includes(text) || aliases.includes(term)) return { command, score: Infinity };
    if (name.startsWith(term)) return { command, score: 2000 };
    if (name.includes(term)) return { command, score: 1600 };
    if (aliases.some(alias => alias.includes(term))) return { command, score: 1400 };
    const score = match(name);
    return score === null ? null : { command, score };
  }, (a, b) => b.score - a.score);
  const exact = matches[0]?.score === Infinity;
  return matches.filter(item => !exact || item.score === Infinity).map(item => item.command);
}

// Keep the original ref for checkout. Only allocate actions for visible matches.
function matchBranches(branches: BranchInfo[], current: string | null, query: string, limit: number, direct: boolean) {
  if (!query) return branches.slice(0, limit + 1).filter(b => b.isRemote || b.name !== current).slice(0, limit);
  const match = fuzzyMatcher(query);
  const term = query.toLowerCase();
  return rankedMatches(branches, limit, branch => {
    if (!branch.isRemote && branch.name === current) return null;
    if (direct && !branch.name.toLowerCase().includes(term)) return null;
    const score = match(branch.name);
    if (score === null) return null;
    return { branch, score: branch.name === query ? Infinity : score };
  }, (a, b) => b.score - a.score).map(item => item.branch);
}

export function usePaletteResults(catalog: Catalog, page: PalettePage | undefined, input: string) {
  const { t } = useTranslation();
  const { openPath } = useWorkspaceNavigation();
  const { commands, repoOpen, activeTabId } = catalog;
  const { snapshot, checkoutBranch, ensureBranches, recents, tabs, setActiveTab, selectCommit, comparison, closeComparison } =
    useGitPick(["snapshot", "checkoutBranch", "ensureBranches", "recents", "tabs", "setActiveTab", "selectCommit", "comparison", "closeComparison"]);
  const query = input.trim();
  const home = !page && !query;
  const actions = useMemo(() => {
    if (page && page !== "all") return [];
    const otherTab = tabs.some(tab => tab.kind === "repo" && tab.id !== activeTabId);
    const active = tabs.find(tab => tab.id === activeTabId);
    const key = active?.kind === "repo" ? repoTabKey(active.path, active.vcs) : null;
    const canSwitch = otherTab || recents.some(repo => repoTabKey(repo.path, repo.vcs) !== key);
    const all: Command = { id: "all", icon: ListIcon, label: t("desktop.commandPalette.all"), group: "", page: "all" };
    if (home) {
      const suggested = t("desktop.commandPalette.suggested");
      const rows: Command[] = [];
      for (const id of suggestedCommands(catalog, !!snapshot?.remotes.length)) {
        const command = commands.find(item => item.id === id);
        if (command) rows.push({ ...command, group: suggested });
      }
      const switcher = commands.find(item => item.page === "repositories");
      if (switcher && canSwitch) rows.push({ ...switcher, group: "" });
      rows.push(all);
      return rows;
    }
    const available = commands.filter(command => {
      if (command.page === "repositories") return canSwitch;
      if (command.shortcut === "nextTab" || command.shortcut === "previousTab") return otherTab;
      return true;
    });
    if (!page && all.label.toLowerCase().startsWith(query.toLowerCase())) available.push(all);
    return query ? searchCommands(available, query) : available;
  }, [activeTabId, catalog, commands, home, page, query, recents, snapshot, t, tabs]);

  // Free-form names remain a shortcut, but never compete with an action like "switch branch".
  const direct = !page && query.length >= 2 && !actions.length;
  const byHash = direct && repoOpen && /^[a-f\d]{4,64}$/i.test(query);
  const commitPath = repoOpen && (page === "commits" || byHash) ? snapshot?.repo.path : undefined;
  const loadCommits = useMemo(() => commitPath
    ? (signal: AbortSignal) => gitApi.searchCommits(commitPath, query, query ? LIMIT : PREVIEW, signal)
    : null, [commitPath, query]);
  const commits = useReadRequest(loadCommits, query ? 180 : 0);
  const current = checkedOutBranch(snapshot);
  const branches = repoOpen && (page === "branches" || (direct && !byHash)) ? snapshot?.branches : undefined;
  const remoteQuery = /^origin(\/|$)/.test(query) ||
    snapshot?.remotes.some(remote => remote.name === query || query.startsWith(remote.name + "/"));
  const loadRemote = branches && !branches.remoteLoaded && (page === "branches" || remoteQuery);
  // The repository session owns the shared ref read. Only track its pending state here.
  const requestBranches = useMemo(() => loadRemote ? () => ensureBranches() : null, [loadRemote, ensureBranches]);
  const remote = useReadRequest(requestBranches);

  const results = useMemo(() => {
    if (actions.length) return actions;
    const rows: Command[] = [];
    if (commits.result?.status === "ready") {
      for (const commit of commits.result.value) {
        rows.push({
          id: commit.id, target: "commit", label: commit.summary, hash: commit.id, detail: commit.authorName,
          group: t(query ? "desktop.commandPalette.commits" : "desktop.commandPalette.recentCommits"),
          icon: GitCommitHorizontalIcon, run: () => {
            if (comparison) closeComparison();
            void selectCommit(commit.id);
          },
        });
      }
    }
    if (branches) {
      for (const source of [branches.local, branches.remote]) {
        const remaining = (query ? LIMIT : PREVIEW) - (query ? rows.length : 0);
        if (remaining <= 0) break;
        for (const branch of matchBranches(source, current, query, remaining, direct)) {
          rows.push({
            id: branch.fullRef, icon: branch.isRemote ? GlobeIcon : GitBranchIcon,
            group: t(branch.isRemote ? "desktop.appHeader.remote_branches" : "desktop.appHeader.local_branches"),
            label: branch.name, target: branch.isRemote ? "remote" : "local", hash: branch.oid,
            run: () => void checkoutBranch(branch.fullRef),
          });
        }
      }
    }
    if (page === "repositories" || (direct && !byHash && !rows.length)) {
      const seen = new Set<string>();
      const score = fuzzyMatcher(query);
      const matches = (name: string, path: string) => direct
        ? (name + " " + path).toLowerCase().includes(query.toLowerCase())
        : score(name + " " + path) !== null;
      for (const tab of tabs) {
        if (tab.kind !== "repo") continue;
        seen.add(repoTabKey(tab.path, tab.vcs));
        if (tab.id === activeTabId || !matches(tab.name, tab.path)) continue;
        rows.push({
          id: tab.id, target: "repository", label: tab.name, detail: tab.path, group: t("desktop.commandPalette.openTabs"),
          icon: tab.vcs === "perforce" ? MonitorIcon : FolderGit2Icon, run: () => setActiveTab(tab.id),
        });
        if (rows.length === LIMIT) break;
      }
      for (const recent of recents) {
        if (rows.length >= LIMIT) break;
        const id = repoTabKey(recent.path, recent.vcs);
        if (seen.has(id)) continue;
        seen.add(id);
        if (!matches(recent.name, recent.path)) continue;
        rows.push({
          id, target: "repository", label: recent.name, detail: recent.path, group: t("desktop.appMenu.recent_repositories"),
          icon: recent.vcs === "perforce" ? MonitorIcon : FolderGit2Icon,
          run: () => void openPath(recent.path, recent.vcs ? asVcs(recent.vcs) : undefined),
        });
      }
    }
    return rows;
  }, [actions, activeTabId, branches, byHash, checkoutBranch, closeComparison, commits.result, comparison,
    current, direct, openPath, page, query, recents, selectCommit, setActiveTab, t, tabs]);

  const loading = commits.loading || remote.loading;
  const empty = loading ? t("common.loading")
    : commits.result?.status === "error" ? errorMessage(commits.result.error)
    : commitPath ? t("desktop.commandPalette.noCommits")
    : page === "branches" ? t("desktop.appHeader.no_matching_branches")
    : page === "repositories" ? t("desktop.commandPalette.noRepositories")
    : t("desktop.commandPalette.no_matching_commands");
  return { results, empty, current, loading };
}
