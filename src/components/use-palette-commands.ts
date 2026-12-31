import { useMemo } from "react";
import {
  ArchiveIcon, ArchiveRestoreIcon, ArrowDownToLineIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpFromLineIcon,
  BoxIcon, BoxesIcon, BrushCleaningIcon, CircleDotIcon, CloudDownloadIcon, CodeXmlIcon, Columns2Icon,
  FileInputIcon, FolderOpenIcon, FolderTreeIcon, GitBranchIcon, GitBranchPlusIcon, GitCommitHorizontalIcon,
  GitCompareArrowsIcon, GitMergeIcon, HistoryIcon, LayersIcon, ListIcon, ListTreeIcon, LogsIcon,
  PanelLeftCloseIcon, PilcrowIcon, RefreshCwIcon, Rows2Icon, SettingsIcon, SquareDashedIcon, TerminalIcon,
  Undo2Icon, WorkflowIcon, type LucideIcon,
} from "lucide-react";
import { useTranslation } from "@/i18n";
import type { ShortcutId } from "@/lib/shortcuts";
import { WELCOME_TAB_ID, useGitPick } from "@/state/git-context";
import { useP4Pick } from "@/state/p4-context";
import { useWorkspaceNavigation } from "@/state/workspace-navigation";

export type PalettePage = "branches" | "commits" | "repositories" | "all";

export type Command = {
  id: string;
  icon: LucideIcon;
  label: string;
  group: string;
  keywords?: string;
  hash?: string;
  target?: "local" | "remote" | "commit" | "repository";
  detail?: string;
} & (
  | { page: PalettePage; run?: never; shortcut?: never }
  | { run: () => void; shortcut?: ShortcutId; page?: never }
);

export function usePaletteCommands() {
  const { t } = useTranslation();
  const { openFolder } = useWorkspaceNavigation();
  const git = useGitPick([
    "snapshot", "tabs", "activeTabId", "prefs", "openPanel", "setOpenPanel", "view", "setView",
    "setActiveTab", "closeRepo", "refreshRepository", "fetchRemote", "fetchAllRemotes", "pullRemote",
    "pushRemote", "stashSave", "undoLastCommit", "openInEditor", "openTerminal", "revealRepo", "applyPatch",
    "setDiffOptions", "updatePrefs",
  ]);
  const p4 = useP4Pick([
    "view", "setView", "sync", "openIntegration", "connection", "setWorkspaceOpen", "setStreamOpen",
    "reconcile", "openClean", "refresh",
  ]);
  const { snapshot, tabs, activeTabId, prefs, openPanel, setOpenPanel } = git;
  const activeTab = tabs.find(tab => tab.id === activeTabId);
  const perforce = activeTab?.kind === "repo" && activeTab.vcs === "perforce";
  const repoOpen = activeTabId !== WELCOME_TAB_ID && snapshot !== null && !perforce;

  const commands = useMemo(() => {
    const list: Command[] = [];
    const navigate = t("desktop.commandPalette.navigate");
    const repository = t("desktop.commandPalette.repository");
    const view = t("desktop.commandPalette.view");
    const app = t("desktop.commandPalette.app");
    const cycle = (step: number) => {
      if (!tabs.length) return;
      const index = tabs.findIndex(tab => tab.id === activeTabId);
      const start = index < 0 ? (step > 0 ? -1 : 0) : index;
      git.setActiveTab(tabs[(start + step + tabs.length) % tabs.length].id);
    };
    if (perforce) {
      const group = t("desktop.appSidebar.workspace");
      list.push(
        { id: "view-pending", icon: CircleDotIcon, label: t("desktop.appSidebar.pending"), group: navigate, shortcut: "viewChanges", run: () => p4.setView("pending") },
        { id: "view-submitted", icon: HistoryIcon, label: t("desktop.appSidebar.history"), keywords: "history", group: navigate, shortcut: "viewHistory", run: () => p4.setView("submitted") },
        { id: "team-shelves", icon: ArchiveRestoreIcon, label: t("p4.shelves.title"), group: navigate, shortcut: "viewStash", run: () => p4.setView("shelves") },
        { id: "view-workspace", icon: FolderTreeIcon, label: t("desktop.appSidebar.workspace"), group: navigate, shortcut: "viewFiles", run: () => p4.setView("workspace") },
        { id: "sync", icon: ArrowDownToLineIcon, label: t("desktop.commandPalette.get_latest"), keywords: "get latest", group, shortcut: "fetch", run: () => void p4.sync() },
        { id: "refresh-p4", icon: RefreshCwIcon, label: t("desktop.commandPalette.refresh_workspace"), group, run: () => void p4.refresh() },
        { id: "reconcile", icon: GitCompareArrowsIcon, label: t("desktop.commandPalette.reconcile_offline_work"), group, run: () => void p4.reconcile() },
        { id: "integrate-paths", icon: GitMergeIcon, label: t("p4.integration.title"), keywords: "merge", group, run: () => p4.openIntegration() },
        { id: "clean-workspace", icon: BrushCleaningIcon, label: t("p4.clean.title"), group, run: () => p4.openClean() },
      );
      if (p4.connection?.stream) list.push(
        { id: "switch-stream", icon: GitBranchIcon, label: t("p4.switchStream.title"), group, run: () => p4.setWorkspaceOpen(true) },
        { id: "stream-integration", icon: WorkflowIcon, label: t("p4.streams.title"), group, run: () => p4.setStreamOpen(true) },
      );
    }
    if (repoOpen) {
      const revisions = t("desktop.commandPalette.revisions");
      const remote = t("desktop.appToolbar.remote");
      const changes = t("desktop.appSidebar.changes");
      list.push(
        { id: "switch-branch", icon: GitBranchIcon, label: t("desktop.commandPalette.switchBranch"), group: revisions, keywords: "git switch|checkout|" + t("desktop.commandPalette.branchAliases"), page: "branches" },
        { id: "find-commit", icon: GitCommitHorizontalIcon, label: t("desktop.commandPalette.findCommit"), group: revisions, keywords: "hash|sha|git log", page: "commits" },
      );
      if (snapshot.repo.headId) list.push(
        { id: "new-branch", icon: GitBranchPlusIcon, label: t("desktop.commandPalette.new_branch"), group: revisions, shortcut: "newBranch", run: () => setOpenPanel("new-branch") },
      );
      list.push(
        { id: "reflog", icon: LogsIcon, label: t("desktop.commandPalette.show_reflog"), group: revisions, shortcut: "reflog", run: () => setOpenPanel("reflog") },
        { id: "view-changes", icon: CircleDotIcon, label: changes, group: navigate, shortcut: "viewChanges", run: () => git.setView("changes") },
        { id: "view-history", icon: HistoryIcon, label: t("desktop.appSidebar.history"), group: navigate, shortcut: "viewHistory", run: () => git.setView("history") },
        { id: "view-stash", icon: ArchiveIcon, label: t("desktop.appSidebar.stash"), group: navigate, shortcut: "viewStash", run: () => git.setView("stash") },
        { id: "view-files", icon: FolderTreeIcon, label: t("desktop.appSidebar.files"), group: navigate, shortcut: "viewFiles", run: () => git.setView("files") },
        { id: "fetch", icon: CloudDownloadIcon, label: t("desktop.commandPalette.fetch"), group: remote, shortcut: "fetch", run: () => void git.fetchRemote() },
        { id: "fetch-all", icon: CloudDownloadIcon, label: t("desktop.commandPalette.fetch_all_remotes"), group: remote, run: () => void git.fetchAllRemotes() },
      );
      for (const rebase of [prefs.pullRebase, !prefs.pullRebase]) {
        const preferred = rebase === prefs.pullRebase;
        list.push({
          id: rebase ? "pull-rebase" : "pull-merge", group: remote, icon: rebase ? GitBranchIcon : GitMergeIcon,
          label: t(rebase ? "desktop.commandPalette.pull_rebase" : "desktop.commandPalette.pull_merge"),
          shortcut: preferred ? "pull" : undefined, run: () => void git.pullRemote(undefined, rebase),
        });
      }
      list.push(
        { id: "push", icon: ArrowUpFromLineIcon, label: t("desktop.appToolbar.push"), group: remote, shortcut: "push", run: () => void git.pushRemote() },
        { id: "stash-all", icon: ArchiveIcon, label: t("desktop.commandPalette.stash_all_changes"), group: changes, shortcut: "stashAll", run: () => void git.stashSave("", true) },
        { id: "apply-patch", icon: FileInputIcon, label: t("desktop.commandPalette.apply_patch"), group: changes, run: () => void git.applyPatch() },
        { id: "undo-commit", icon: Undo2Icon, label: t("desktop.commandPalette.undo_last_commit"), group: changes, hash: snapshot.repo.headId ?? undefined, run: () => void git.undoLastCommit() },
        { id: "refresh", icon: RefreshCwIcon, label: t("common.refresh"), group: repository, run: () => void git.refreshRepository() },
        { id: "sparse-checkout", icon: SquareDashedIcon, label: t("git.sparse.title"), keywords: t("git.sparse.command"), group: repository, run: () => setOpenPanel("sparse-checkout") },
        { id: "lfs", icon: BoxIcon, label: t("git.lfs.title"), keywords: t("git.lfs.description"), group: repository, run: () => setOpenPanel("lfs") },
      );
      if (!snapshot.repo.operation) list.push(
        { id: "add-submodule", icon: BoxesIcon, label: t("git.submodule.addTitle"), group: repository, run: () => setOpenPanel("add-submodule") },
      );
      list.push(
        { id: "toggle-whitespace", icon: PilcrowIcon, group: view,
          label: t(prefs.diffIgnoreWhitespace ? "desktop.commandPalette.show_whitespace_changes" : "desktop.commandPalette.hide_whitespace_changes"),
          run: () => void git.setDiffOptions({ ignoreWhitespace: !prefs.diffIgnoreWhitespace }) },
        { id: "toggle-tree", icon: prefs.changesTree ? ListIcon : ListTreeIcon, group: view,
          label: t(prefs.changesTree ? "desktop.commandPalette.list_changed_files_flat" : "desktop.commandPalette.group_changed_files_by_folder"),
          run: () => void git.updatePrefs({ ...prefs, changesTree: !prefs.changesTree }) },
      );
    }
    if (repoOpen || perforce) list.push(
      { id: "editor", icon: CodeXmlIcon, label: t("desktop.appHeader.open_in_editor"), group: repository, shortcut: "openInEditor", run: () => void git.openInEditor() },
      { id: "terminal", icon: TerminalIcon, label: t("desktop.appHeader.open_terminal"), group: repository, shortcut: "openTerminal", run: () => void git.openTerminal() },
      { id: "reveal", icon: FolderOpenIcon, label: t("desktop.sshKeysSettings.open_folder"), group: repository, run: () => void git.revealRepo() },
      { id: "close", icon: PanelLeftCloseIcon, label: t("desktop.commandPalette.close_repository"), group: repository, shortcut: "closeRepository", run: () => git.closeRepo() },
      { id: "toggle-split", icon: prefs.diffSplit ? Rows2Icon : Columns2Icon, group: view, keywords: "diff",
        label: t(prefs.diffSplit ? "desktop.commandPalette.show_diffs_inline" : "desktop.commandPalette.show_diffs_side_by_side"),
        run: () => void git.setDiffOptions({ split: !prefs.diffSplit }) },
    );
    list.push(
      { id: "switch-repository", icon: LayersIcon, label: t("desktop.commandPalette.switchRepository"), group: repository, keywords: t("desktop.commandPalette.repositoryAliases"), page: "repositories" },
      { id: "open", icon: FolderOpenIcon, label: t("desktop.commandPalette.open_local_repository"), group: repository, keywords: "open repository", shortcut: "openRepository", run: () => void openFolder() },
      { id: "next-tab", icon: ArrowRightIcon, label: t("desktop.commandPalette.next_tab"), group: navigate, shortcut: "nextTab", run: () => cycle(1) },
      { id: "previous-tab", icon: ArrowLeftIcon, label: t("desktop.commandPalette.previous_tab"), group: navigate, shortcut: "previousTab", run: () => cycle(-1) },
      { id: "settings", icon: SettingsIcon, label: t("common.settings"), group: app, shortcut: "settings", run: () => setOpenPanel("settings") },
    );
    return list;
  }, [t, activeTabId, openFolder, git, p4, perforce, prefs, repoOpen, setOpenPanel, snapshot, tabs]);

  return { commands, repoOpen, perforce, activeTabId, openPanel, setOpenPanel, view: perforce ? p4.view : git.view };
}
