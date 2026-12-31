import { useWorkspaceNavigation } from "@/state/workspace-navigation";
import { t, useTranslation } from "@/i18n";
import { useMemo, useRef, useState } from "react";
import { ArrowRightIcon, ClockIcon, DownloadIcon, FolderOpenIcon, GitCommitHorizontalIcon, HistoryIcon, PlusIcon, SearchIcon, SettingsIcon, XIcon } from "lucide-react";
import { AppMark } from "@/components/app-mark";
import { CloneRepositoryDialog, InitializeRepositoryDialog } from "@/components/lazy-dialogs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HoverTip } from "@/components/ui/tooltip";
import { VcsIcon } from "@/components/vcs-icon";
import { formatRelativeTime } from "@/lib/format";
import { formatCombo, isComposingKey, SHORTCUTS } from "@/lib/shortcuts";
import { useWorkspacePick } from "@/state/workspace-context";
import { recentRepositories } from "./recent-repositories";

export function WelcomeScreen() {
  useTranslation();
  const { openFolder, openPath } = useWorkspaceNavigation();
  const { recents: saved, forgetRecent, setOpenPanel } = useWorkspacePick(["recents", "forgetRecent", "setOpenPanel"]);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [initializeOpen, setInitializeOpen] = useState(false);
  const recents = useMemo(() => recentRepositories(saved), [saved]);
  const [filter, setFilter] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const query = filter.trim().toLowerCase();
  const visible = recents.filter(repo => !query || repo.label.toLowerCase().includes(query) ||
    repo.path.toLowerCase().includes(query) || repo.displayPath.toLowerCase().includes(query));
  const returning = recents.length > 0;
  function clearFilter() {
    setFilter("");
    search.current?.focus();
  }

  return (
    <ScrollArea className="h-full">
      <main className="mx-auto w-full max-w-5xl px-8 py-10 lg:px-12 lg:py-14">
        <div className="mb-7 flex items-center gap-3">
          <AppMark className="size-11" />
          <div>
            <p className="text-sm font-medium">RebaseRaven</p>
            <p className="text-xs text-muted-foreground">{t("desktop.welcomeScreen.a_unified_version_control_client")}</p>
          </div>
        </div>
        <div className="grid gap-10 md:grid-cols-[1fr_1fr] lg:gap-14">
          <section aria-labelledby="welcome-title">
            <h1 id="welcome-title" className={returning ? "text-xl font-medium" : "text-3xl font-medium tracking-tight"}>
              {t(returning ? "desktop.welcomeScreen.openProject" : "desktop.welcomeScreen.make_your_next_change")}
            </h1>
            {!returning && <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted-foreground">
              {t("desktop.welcomeScreen.open_a_git_repository_or_perforce_workspace_review")}</p>}
            <div className="mt-4 space-y-3">
              <Button className="h-auto w-full justify-start gap-3 px-4 py-3 text-left" onClick={() => void openFolder()}>
                <FolderOpenIcon className="size-5 shrink-0" />
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span>{t("desktop.appMenu.open_local_repository")}</span>
                  <span className="text-xs font-normal opacity-70">{t("desktop.welcomeScreen.choose_a_repository_or_workspace_folder")}</span>
                </span>
                <Kbd className="shrink-0 bg-primary-foreground/15 text-primary-foreground">{formatCombo(SHORTCUTS.openRepository[0])}</Kbd>
              </Button>
              <Button variant="outline" className="h-auto w-full justify-start gap-3 px-4 py-3 text-left" onClick={() => setCloneOpen(true)}>
                <DownloadIcon className="size-5 shrink-0" />
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span>{t("desktop.appMenu.open_remote_repository")}</span>
                  <span className="text-xs font-normal text-muted-foreground">{t("desktop.welcomeScreen.clone_git_or_connect_to_perforce")}</span>
                </span>
                <ArrowRightIcon className="size-4 text-muted-foreground" />
              </Button>
            </div>
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setInitializeOpen(true)}><PlusIcon />{t("desktop.appMenu.create_git_repository")}</Button>
            {!returning && <div className="mt-7 space-y-4 border-t pt-6">
              <WelcomeStep icon={SearchIcon} title={t("desktop.welcomeScreen.review_changes")} detail={t("desktop.welcomeScreen.inspect_files_and_stage_exactly_what_belongs_together")} />
              <WelcomeStep icon={GitCommitHorizontalIcon} title={t("desktop.welcomeScreen.keep_work_organized")} detail={t("desktop.welcomeScreen.commit_shelve_or_set_changes_aside_for_later")} />
              <WelcomeStep icon={HistoryIcon} title={t("desktop.welcomeScreen.follow_the_history")} detail={t("desktop.welcomeScreen.explore_branches_revisions_and_file_changes")} />
            </div>}
          </section>
          <section aria-labelledby="recent-title" className="min-w-0">
            <div className="mb-3 flex h-7 items-center gap-2">
              <ClockIcon className="size-4 text-muted-foreground" />
              <h2 id="recent-title" className="text-sm font-medium">{t("desktop.appMenu.recent_repositories")}</h2>
              {returning && <span className="ml-auto text-xs text-muted-foreground" role="status">{visible.length}</span>}
            </div>
            {returning ? <>
              <div className="relative mb-2">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input ref={search} className="px-7" value={filter} autoFocus
                  placeholder={t("desktop.welcomeScreen.filterRecent")} aria-label={t("desktop.welcomeScreen.filterRecent")}
                  onChange={event => setFilter(event.target.value)}
                  onKeyDown={event => {
                    if (isComposingKey(event.nativeEvent)) return;
                    if (event.key === "Escape") clearFilter();
                    if (event.key === "Enter" && visible.length) {
                      event.preventDefault();
                      void openPath(visible[0].path, visible[0].openAs);
                    }
                  }} />
                {filter && <Button className="absolute top-1 right-1" variant="ghost" size="icon-xs"
                  aria-label={t("git.ui.clear_filter")} onClick={clearFilter}><XIcon /></Button>}
              </div>
              <ScrollArea className="rounded-lg border" viewportClassName="max-h-[min(420px,48vh)]" gutter={false} scrollbars="vertical">
                {!visible.length && <p className="p-4 text-center text-sm text-muted-foreground">{t("desktop.welcomeScreen.noRecentMatch")}</p>}
                <ul className="divide-y divide-border">
                  {visible.map((repo) => (
                    <li key={repo.id} className="group flex items-center pr-2 hover:bg-muted/60 has-focus-visible:bg-muted/60">
                      <HoverTip label={repo.displayPath}>
                        <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 py-3 pr-2 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => void openPath(repo.path, repo.openAs)}>
                          <VcsIcon vcs={repo.vcs} className="size-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{repo.label}</span>
                            <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">{repo.displayPath}</span>
                          </span>
                          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{formatRelativeTime(repo.lastOpened)}</span>
                        </button>
                      </HoverTip>
                      <HoverTip label={t("desktop.welcomeScreen.remove_from_recents")}>
                        <Button variant="ghost" size="icon-sm" className="text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10" onClick={() => void forgetRecent(repo.path, repo.vcs)} aria-label={t("desktop.welcomeScreen.removeRecent", { name: repo.name })}>
                          <XIcon className="size-3.5" />
                        </Button>
                      </HoverTip>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            </> : (
              <div className="flex min-h-60 flex-col items-center justify-center rounded-lg border border-dashed bg-muted/20 p-6 text-center">
                <FolderOpenIcon className="mb-3 size-6 text-muted-foreground" />
                <p className="text-sm font-medium">{t("desktop.welcomeScreen.start_with_a_repository")}</p>
                <p className="mt-1 max-w-56 text-xs leading-relaxed text-muted-foreground">{t("desktop.welcomeScreen.your_recently_opened_repositories_will_appear_here")}</p>
              </div>
            )}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setOpenPanel("settings")}><SettingsIcon />{t("desktop.welcomeScreen.set_up_tools")}</Button>
              <Button variant="ghost" size="sm" onClick={() => setOpenPanel("palette")}><SearchIcon />{t("desktop.welcomeScreen.commands")}<Kbd>{formatCombo(SHORTCUTS.palette[0])}</Kbd></Button>
            </div>
          </section>
        </div>
      </main>
      <CloneRepositoryDialog open={cloneOpen} onOpenChange={setCloneOpen} />
      <InitializeRepositoryDialog open={initializeOpen} onOpenChange={setInitializeOpen} />
    </ScrollArea>
  );
}

function WelcomeStep({ icon: Icon, title, detail }: { icon: typeof SearchIcon; title: string; detail: string }) {

  return (
    <div className="flex items-start gap-3">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div><p className="text-xs font-medium">{title}</p><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{detail}</p></div>
    </div>
  );
}
