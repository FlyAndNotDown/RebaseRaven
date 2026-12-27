import { t, useTranslation } from "@/i18n";
import { CodeXmlIcon, FolderOpenIcon, SquareTerminalIcon } from "lucide-react";
import { TabStrip } from "@/components/tab-strip";
import { ActivityMeter } from "@/components/activity-meter";
import { AppMenu } from "@/components/app-menu";
import { AppToolbar } from "@/components/app-toolbar";
import { RepositoryTools, ToolbarAction } from "@/components/repository-toolbar";
import { P4Header } from "@/components/p4/p4-header";
import { WindowControls } from "@/components/window-controls";
import { CreateBranchDialog } from "@/components/create-ref-dialogs";
import { cn } from "@/lib/utils";
import { desktopPlatform } from "@/lib/desktop-platform";
import { BranchMenu } from "./branch-menu";
import { useGitPick, useGitSelect } from "@/state/git-context";

export function AppHeader() {
  useTranslation();
  const {
    tabs,
    activeTab,
    activeTabId,
    setActiveTab,
    closeTab,
    reorderTabs,
    revealRepo,
    openWelcomeTab,
    openTerminal,
    openInEditor,
    openPanel,
    setOpenPanel,
  } = useGitPick([
    "tabs",
    "activeTab",
    "activeTabId",
    "setActiveTab",
    "closeTab",
    "reorderTabs",
    "revealRepo",
    "openWelcomeTab",
    "openTerminal",
    "openInEditor",
    "openPanel",
    "setOpenPanel",
  ]);
  const branchOpen = openPanel === "new-branch";
  const setBranchOpen = (open: boolean) => setOpenPanel(open ? "new-branch" : null);
  const repo = useGitSelect(state => state.snapshot?.repo);
  const perforce = activeTab.kind === "repo" && activeTab.vcs === "perforce";
  const repoOpen = activeTab.kind === "repo";
  return (
    <header className="shrink-0 bg-background">
      <div className={cn("flex items-stretch", desktopPlatform() === "macos" ? "h-11 pl-[84px]" : "h-9")}>
        <AppMenu />
        <TabStrip
          tabs={tabs}
          activeTabId={activeTabId}
          setActiveTab={setActiveTab}
          closeTab={closeTab}
          reorderTabs={reorderTabs}
          onOpenWelcome={openWelcomeTab}
        />
        <WindowControls />
      </div>

      <div className="flex h-9 items-center gap-1.5 border-y px-2">
        {perforce ? (
          <P4Header />
        ) : repo ? (
          <BranchMenu key={repo.path} repo={repo} />
        ) : null}

        {repo && !perforce ? <AppToolbar /> : null}

        <ActivityMeter />

        {repoOpen ? (
          <RepositoryTools>
            <ToolbarAction label={t("desktop.appHeader.open_in_editor")} onClick={() => void openInEditor()}>
              <CodeXmlIcon />
            </ToolbarAction>
            <ToolbarAction label={t("desktop.appHeader.open_terminal")} onClick={() => void openTerminal()}>
              <SquareTerminalIcon />
            </ToolbarAction>
            <ToolbarAction label={t("desktop.appHeader.open_repository_folder")} onClick={() => void revealRepo()}>
              <FolderOpenIcon />
            </ToolbarAction>
          </RepositoryTools>
        ) : null}
      </div>

      <CreateBranchDialog open={branchOpen} onOpenChange={setBranchOpen} />
    </header>
  );
}
