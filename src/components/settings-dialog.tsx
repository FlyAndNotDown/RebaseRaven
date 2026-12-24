import { AppPicker, FieldGroup, ToolPicker, SelectField, type GuiTool } from "./settings-fields";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExecutablePicker, useExecutableSetting } from "./executable-picker";
import { ActivityIcon, GlobeIcon, InfoIcon, KeyRoundIcon, Loader2Icon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { SshKeysSettings } from "@/components/ssh-keys-settings";
import { AboutSettings } from "@/components/about-settings";
import { NetworkSettings } from "@/components/network-settings";
import { DiagnosticsSettings } from "@/components/diagnostics-settings";
import { AvatarSettings } from "@/components/avatar-settings";
import { GitLogo, PerforceMark } from "@/components/vcs-icon";
import { errorMessage, gitApi } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { loadSettingsData } from "@/lib/settings-data";
import { createSettingsWriter } from "@/lib/settings-writes";
import { AUTO_FETCH_CHOICES, normalizePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { useGitPick } from "@/state/git-context";
import { useAnalyticsSessionAllowed } from "@/state/use-analytics";
import { setAnalyticsSessionAllowed } from "@/lib/analytics";
import type { AppPrefs, TerminalOption, ToolConfig } from "@/types/git";
import { t, type LanguagePreference , useTranslation} from "@/i18n";

type SettingsSection = "git" | "perforce" | "ssh" | "general" | "network" | "diagnostics" | "about";
type ThemeChoice = "dark" | "light" | "system";

const themeOptions: { id: ThemeChoice; label: string }[] = [
  { id: "dark", get label() { return t("desktop.settingsDialog.dark"); } },
  { id: "light", get label() { return t("desktop.settingsDialog.light"); } },
  { id: "system", get label() { return t("desktop.settingsDialog.system"); } },
];

export function SettingsDialog({
  open,
  initialSection = "general",
  onOpenChange,
}: {
  open: boolean;
  initialSection?: SettingsSection;
  onOpenChange: (open: boolean) => void;
}) {

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="flex h-[min(40rem,calc(100vh-4rem))] w-[min(56rem,calc(100vw-4rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        {/* Mounted on each open, so the fields load fresh every time. */}
        <SettingsForm open={open} initialSection={initialSection} />
      </DialogContent>
    </Dialog>
  );
}

function SettingsForm({ open, initialSection }: { open: boolean; initialSection: SettingsSection }) {
  useTranslation();
  const { theme, setTheme } = useTheme();
  const { prefs, updatePrefs } = useGitPick(["prefs", "updatePrefs"]);
  const analytics = useAnalyticsPreference(persistPrefs);
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [route, setRoute] = useState({ open, initialSection });
  if (route.open !== open || route.initialSection !== initialSection) {
    setRoute({ open, initialSection });
    if (open) setSection(initialSection);
  }
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [toolConfigReady, setToolConfigReady] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [terminalId, setTerminalId] = useState(prefs.terminalId);
  const [terminals, setTerminals] = useState<TerminalOption[]>([]);
  const [editorId, setEditorId] = useState(prefs.editorId);
  const [editors, setEditors] = useState<TerminalOption[]>([]);
  const [tools, setTools] = useState<ToolConfig>({ diffTool: "", mergeTool: "" });
  const [guiTools, setGuiTools] = useState<GuiTool[]>([]);
  const [guiToolsReady, setGuiToolsReady] = useState(false);
  const [identityReady, setIdentityReady] = useState(false);
  const [autoFetch, setAutoFetch] = useState(String(prefs.autoFetchMinutes));
  const [prune, setPrune] = useState(prefs.fetchPrune);
  const gitExecutable = useExecutableSetting("git", prefs.gitPath, prefs.extraGitPaths, gitApi.checkGitExecutable,
    (gitPath, extraGitPaths) => persistPrefs(extraGitPaths ? { gitPath, extraGitPaths } : { gitPath }));
  const p4Executable = useExecutableSetting("p4", prefs.p4Path, prefs.extraP4Paths, p4Api.checkExecutable,
    (p4Path, extraP4Paths) => persistPrefs(extraP4Paths ? { p4Path, extraP4Paths } : { p4Path }));
  const { load: loadGitExecutable } = gitExecutable;
  const { load: loadP4Executable } = p4Executable;
  const [p4Refresh, setP4Refresh] = useState(String(prefs.p4RefreshMinutes));
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(() =>
    theme === "light" || theme === "dark" || theme === "system" ? theme : "dark",
  );
  const prefsWriter = useRef(createSettingsWriter(prefs));
  const identityReadyRef = useRef(false);
  const savedIdentity = useRef({ name: "", email: "" });
  const nameRef = useRef(name);
  const emailRef = useRef(email);
  const toolsRef = useRef(tools);
  const toolTimer = useRef<number | null>(null);
  nameRef.current = name;
  emailRef.current = email;
  toolsRef.current = tools;

  useEffect(() => {
    let live = true;
    const revision = prefsWriter.current.revision;
    const identityAtStart = { name: nameRef.current, email: emailRef.current };
    const toolsAtStart = toolsRef.current;
    void loadSettingsData()
      .then((data) => {
        if (!live) return;
        const { identity, tools: toolConfig, gitExecutables: executables, p4Executables } = data;
        const options = data.terminals ?? [];
        const editorOptions = data.editors ?? [];
        const prefs = normalizePrefs(data.prefs ?? prefsWriter.current.value);
        const applyPrefs = data.prefs !== null && revision === prefsWriter.current.revision;
        if (identity && nameRef.current === identityAtStart.name && emailRef.current === identityAtStart.email) {
          setName(identity.name);
          setEmail(identity.email);
          savedIdentity.current = { name: identity.name, email: identity.email };
        }
        identityReadyRef.current = identity !== null;
        setIdentityReady(identity !== null);
        if (applyPrefs) setTerminalId(prefs.terminalId);
        setTerminals(options);
        if (applyPrefs) setEditorId(prefs.editorId);
        setEditors(editorOptions);
        if (toolConfig && toolsRef.current === toolsAtStart) {
          toolsRef.current = toolConfig;
          setTools(toolConfig);
        }
        setToolConfigReady(toolConfig !== null);
        setGuiTools(data.guiTools ?? []);
        setGuiToolsReady(true);
        if (applyPrefs) setAutoFetch(String(prefs.autoFetchMinutes));
        if (applyPrefs) setP4Refresh(String(prefs.p4RefreshMinutes));
        if (applyPrefs) setPrune(prefs.fetchPrune);
        loadGitExecutable(executables?.pathGit ?? null, applyPrefs, prefs.gitPath, prefs.extraGitPaths);
        loadP4Executable(p4Executables?.pathP4 ?? null, applyPrefs, prefs.p4Path, prefs.extraP4Paths);
        setIncomplete(data.incomplete);
        setLoaded(true);
      })
      .catch((error) => toast.error(errorMessage(error)));
    return () => { live = false; };
  }, [reload, loadGitExecutable, loadP4Executable]);

  useEffect(() => {
    prefsWriter.current.sync(prefs);
  }, [prefs]);

  useEffect(() => {
    return () => {
      if (toolTimer.current !== null) {
        window.clearTimeout(toolTimer.current);
        toolTimer.current = null;
        void gitApi.setToolConfig(toolsRef.current).catch((error: unknown) => toast.error(errorMessage(error)));
      }
      void commitIdentity();
    };
  }, []);

  async function persistPrefs(patch: Partial<AppPrefs>) {
    try {
      await prefsWriter.current.save(patch, updatePrefs);
      if ("gitPath" in patch || "p4Path" in patch) setReload((value) => value + 1);
      return true;
    } catch (error) {
      toast.error(errorMessage(error));
      return false;
    }
  }

  async function commitIdentity() {
    if (!identityReadyRef.current) return;
    const nextName = nameRef.current.trim();
    const nextEmail = emailRef.current.trim();
    if (nextName === savedIdentity.current.name && nextEmail === savedIdentity.current.email) return;
    try {
      const saved = await gitApi.setGitIdentity({ name: nextName, email: nextEmail });
      savedIdentity.current = { name: saved.name, email: saved.email };
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  function queueTools(next: ToolConfig, immediate: boolean) {
    toolsRef.current = next;
    setTools(next);
    if (toolTimer.current !== null) window.clearTimeout(toolTimer.current);
    const write = () => {
      toolTimer.current = null;
      void gitApi
        .setToolConfig({ diffTool: toolsRef.current.diffTool.trim(), mergeTool: toolsRef.current.mergeTool.trim() })
        .catch((error: unknown) => toast.error(errorMessage(error)));
    };
    if (immediate) write();
    else toolTimer.current = window.setTimeout(write, 400);
  }

  function changeTool(key: "diffTool" | "mergeTool", value: string) {
    const next = { ...toolsRef.current, [key]: value };
    const known = value.trim() === "" || guiTools.some((tool) => tool.id === value);
    queueTools(next, known);
  }

  const sections: { id: SettingsSection; icon: ReactNode; label: string }[] = [
    { id: "general", icon: <SlidersHorizontalIcon />, label: t("desktop.settingsDialog.general") },
    { id: "network", icon: <GlobeIcon />, label: t("desktop.settingsDialog.network") },
    { id: "git", icon: <GitLogo />, label: "Git" },
    { id: "perforce", icon: <PerforceMark />, label: "Perforce" },
    { id: "ssh", icon: <KeyRoundIcon />, label: "SSH" },
    { id: "diagnostics", icon: <ActivityIcon />, label: t("desktop.settingsDialog.diagnostics") },
    { id: "about", icon: <InfoIcon />, label: t("desktop.appMenu.about") },
  ];
  return (
    <>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-44 shrink-0 flex-col gap-1 border-r p-4">
          {sections.map(({ id, icon, label }) => (
            <NavButton key={id} active={section === id} icon={icon} onClick={() => setSection(id)}>{label}</NavButton>
          ))}
        </aside>
        <ScrollArea key={section} className="min-w-0 flex-1" scrollbars="vertical">
        <div className="p-6">
          {incomplete ? (
            <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-destructive/30 px-3 py-2 text-sm">
              <p className="min-w-0 flex-1">{t("desktop.settingsDialog.some_settings_could_not_be_loaded")}</p>
              <Button variant="outline" size="sm" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button>
            </div>
          ) : null}
          {section === "git" ? (
            <>
              <DialogHeader>
                <DialogTitle>Git</DialogTitle>
              </DialogHeader>
              <div className="mt-6 grid gap-8">
                <FieldGroup title={t("desktop.settingsDialog.executable")}>
                  <ExecutablePicker setting={gitExecutable} />
                </FieldGroup>
                <AvatarSettings ready={loaded} vcs="git" provider={prefs.gitAvatarProvider} onSave={async gitAvatarProvider => {
                  if (!await persistPrefs({gitAvatarProvider})) throw new Error("Could not save the avatar provider.");
                }} />
                <FieldGroup title={t("desktop.settingsDialog.identity")} hint={t("desktop.settingsDialog.saved_to_your_global_git_configuration_repository_settings")}>
                  {identityReady ? (
                    <>
                      <div className="grid gap-2">
                        <Label htmlFor="git-name">{t("desktop.settingsDialog.user_name")}</Label>
                        <Input
                          id="git-name"
                          value={name}
                          onChange={(event) => setName(event.target.value)}
                          onBlur={() => void commitIdentity()}
                          placeholder={t("desktop.settingsDialog.your_name")}
                        />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="git-email">{t("desktop.settingsDialog.email")}</Label>
                        <Input
                          id="git-email"
                          type="email"
                          value={email}
                          onChange={(event) => setEmail(event.target.value)}
                          onBlur={() => void commitIdentity()}
                          placeholder="you@example.com"
                        />
                      </div>
                    </>
                  ) : loaded ? (
                    <p className="text-sm text-muted-foreground">{t("desktop.settingsDialog.identity_settings_are_unavailable_check_the_git_executable")}</p>
                  ) : (
                    <div role="status" aria-label={t("desktop.settingsDialog.loading_git_identity")} className="grid gap-4">
                      <div className="grid gap-2">
                        <Label>{t("desktop.settingsDialog.user_name")}</Label>
                        <Skeleton className="h-8 w-full" />
                      </div>
                      <div className="grid gap-2">
                        <Label>{t("desktop.settingsDialog.email")}</Label>
                        <Skeleton className="h-8 w-full" />
                      </div>
                    </div>
                  )}
                </FieldGroup>
                <FieldGroup title={t("desktop.settingsDialog.fetching")}>
                  <SelectField
                    id="auto-fetch"
                    ready={loaded}
                    label={t("desktop.settingsDialog.fetch_in_the_background")}
                    value={autoFetch}
                    options={AUTO_FETCH_CHOICES.map((minutes) => ({
                      id: String(minutes),
                      label: minutes === 0 ? t("desktop.settingsDialog.never") : t("common.everyMinutes", { count: minutes }),
                    }))}
                    onChange={(value) => {
                      setAutoFetch(value);
                      void persistPrefs({ autoFetchMinutes: Number(value) });
                    }}
                  />
                  <label className="flex items-start gap-2 text-sm">
                    <HoverTip label={t("desktop.settingsDialog.remove_tracking_references_for_branches_deleted_on_the")}>
                    {loaded ? <Checkbox
                      className="mt-0.5"
                      checked={prune}
                      onCheckedChange={(checked) => {
                        const fetchPrune = checked === true;
                        setPrune(fetchPrune);
                        void persistPrefs({ fetchPrune });
                      }}
                    /> : <Skeleton className="mt-0.5 size-4" />}
                    </HoverTip>
                    <span>{t("desktop.settingsDialog.prune_when_fetching")}</span>
                  </label>
                </FieldGroup>
                <FieldGroup title={t("desktop.settingsDialog.diff_and_merge")} hint={t("desktop.settingsDialog.saved_to_your_global_git_configuration_uses_git")}>
                  {loaded && !toolConfigReady ? (
                    <p className="text-sm text-muted-foreground">{t("desktop.settingsDialog.choose_a_git_executable_above_to_configure_diff")}</p>
                  ) : <>
                  <ToolPicker
                    id="diff-tool"
                    label={t("desktop.settingsDialog.diff_tool")}
                    value={tools.diffTool}
                    tools={guiTools}
                    ready={guiToolsReady}
                    onChange={(diffTool) => changeTool("diffTool", diffTool)}
                  />
                  <ToolPicker
                    id="merge-tool"
                    label={t("desktop.settingsDialog.merge_tool")}
                    value={tools.mergeTool}
                    tools={guiTools}
                    ready={guiToolsReady}
                    onChange={(mergeTool) => changeTool("mergeTool", mergeTool)}
                  />
                  </>}
                </FieldGroup>
              </div>
            </>
          ) : section === "perforce" ? (
            <>
              <DialogHeader>
                <DialogTitle>Perforce</DialogTitle>
              </DialogHeader>
              <div className="mt-6 grid gap-8">
                <FieldGroup title={t("desktop.settingsDialog.executable")}>
                  <ExecutablePicker setting={p4Executable} />
                </FieldGroup>
                <AvatarSettings ready={loaded} vcs="perforce" provider={prefs.p4AvatarProvider} onSave={async p4AvatarProvider => {
                  if (!await persistPrefs({p4AvatarProvider})) throw new Error("Could not save the avatar provider.");
                }} />
                <FieldGroup title={t("p4.manual.externalSetting")} hint={t("p4.manual.externalHint")}>
                  <ToolPicker emptyLabel={t("p4.manual.externalDefault")} id="p4-diff-tool" label={t("desktop.settingsDialog.diff_tool")} value={prefs.p4DiffTool} tools={guiTools} ready={guiToolsReady} onChange={(p4DiffTool) => { void persistPrefs({ p4DiffTool }); }} />
                  <ToolPicker emptyLabel={t("p4.manual.externalDefault")} id="p4-merge-tool" label={t("desktop.settingsDialog.merge_tool")} value={prefs.p4MergeTool} tools={guiTools} ready={guiToolsReady} onChange={(p4MergeTool) => { void persistPrefs({ p4MergeTool }); }} />
                </FieldGroup>
                <FieldGroup title={t("common.refresh")}>
                  <SelectField
                    id="p4-refresh"
                    ready={loaded}
                    label={t("desktop.settingsDialog.refresh_in_the_background")}
                    value={p4Refresh}
                    options={AUTO_FETCH_CHOICES.map((minutes) => ({
                      id: String(minutes),
                      label: minutes === 0 ? t("desktop.settingsDialog.never") : t("common.everyMinutes", { count: minutes }),
                    }))}
                    onChange={(value) => {
                      setP4Refresh(value);
                      void persistPrefs({ p4RefreshMinutes: Number(value) });
                    }}
                  />
                </FieldGroup>
              </div>
            </>
          ) : section === "ssh" ? (
            <SshKeysSettings email={email} />
          ) : section === "network" ? (
            <>
              <DialogHeader><DialogTitle>{t("desktop.settingsDialog.network")}</DialogTitle></DialogHeader>
              <div className="mt-6">
                {loaded ? (
                  <NetworkSettings value={prefs.httpProxy} onSave={(httpProxy) => persistPrefs({ httpProxy })} />
                ) : (
                  <div role="status" aria-label={t("common.loadingNamed", { name: t("desktop.settingsDialog.network") })} className="flex items-center gap-1.5">
                    <Label className="mr-auto">{t("desktop.networkSettings.proxy")}</Label>
                    <Skeleton className="h-8 w-36" />
                    <Skeleton className="size-8 shrink-0" />
                  </div>
                )}
              </div>
            </>
          ) : section === "diagnostics" ? (
            <>
              <DialogHeader><DialogTitle>{t("desktop.settingsDialog.diagnostics")}</DialogTitle></DialogHeader>
              <div className="mt-6 grid gap-8">
                <DiagnosticsSettings />
                <FieldGroup title={t("analytics.title")}>
                  <div className="flex items-center gap-2">
                    <label className="flex flex-1 items-center gap-2 text-sm">
                      {loaded ? <Checkbox
                        checked={prefs.analyticsEnabled && analytics.allowed}
                        disabled={analytics.saving}
                        onCheckedChange={(checked) => { void analytics.change(checked === true); }}
                      /> : <Skeleton className="size-4" />}
                      <span>{t("analytics.enabled")}</span>
                    </label>
                    <HoverTip label={analytics.feedback ?? undefined}>
                      <span
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        tabIndex={analytics.failed ? 0 : -1}
                        role={analytics.feedback ? "img" : undefined}
                        aria-label={analytics.feedback ?? undefined}
                      >
                        {analytics.saving ? <Loader2Icon className="size-3.5 motion-safe:animate-spin" /> : analytics.failed ? <XIcon className="size-3.5 text-destructive" /> : null}
                      </span>
                    </HoverTip>
                  </div>
                  <span role="status" className="sr-only">{analytics.feedback}</span>
                </FieldGroup>
              </div>
            </>
          ) : section === "about" ? (
            <>
              <DialogHeader>
                <DialogTitle>{t("desktop.appMenu.about")}</DialogTitle>
              </DialogHeader>
              <div className="mt-6"><AboutSettings /></div>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t("desktop.settingsDialog.general")}</DialogTitle>
              </DialogHeader>
              <div className="mt-6 grid gap-8">
                <FieldGroup title={t("language.label")} hint={t("language.hint")}>
                  <SelectField<LanguagePreference>
                    id="language-choice"
                    ready={loaded}
                    label={t("language.label")}
                    value={prefs.language}
                    options={[
                      { id: "system", label: t("language.system") },
                      { id: "en", label: t("language.english") },
                      { id: "zh-CN", label: t("language.chinese") },
                    ]}
                    onChange={(language) => { void persistPrefs({ language }); }}
                  />
                </FieldGroup>
                <FieldGroup title={t("desktop.settingsDialog.appearance")}>
                  <SelectField
                    id="theme-choice"
                    ready={loaded}
                    label={t("desktop.settingsDialog.theme")}
                    value={themeChoice}
                    options={themeOptions}
                    onChange={(value) => {
                      setThemeChoice(value);
                      setTheme(value);
                    }}
                  />
                </FieldGroup>
                <FieldGroup title={t("desktop.settingsDialog.external_editor")}>
                  <AppPicker
                    id="editor-app"
                    ready={loaded}
                    options={editors.filter((editor) => editor.available)}
                    catalog={editors.filter((editor) => editor.id !== "system")}
                    value={editorId}
                    fallback={t("desktop.settingsDialog.system_default_app")}
                    onChange={(value) => {
                      setEditorId(value);
                      void persistPrefs({ editorId: value });
                    }}
                  />
                </FieldGroup>
                <FieldGroup title={t("desktop.settingsDialog.terminal")}>
                  <AppPicker
                    id="terminal-app"
                    ready={loaded}
                    options={terminals.filter((terminal) => terminal.available)}
                    catalog={terminals.filter((terminal) => terminal.id !== "auto")}
                    value={terminalId}
                    fallback={t("desktop.settingsDialog.system_default")}
                    onChange={(value) => {
                      setTerminalId(value);
                      void persistPrefs({ terminalId: value });
                    }}
                  />
                </FieldGroup>
              </div>
            </>
          )}
        </div>
        </ScrollArea>
      </div>
    </>
  );
}

function NavButton({
  active,
  icon,
  onClick,
  children,
}: {
  active: boolean;
  icon: ReactNode;
  onClick: () => void;
  children: string;
}) {

  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm [&_svg]:size-4 [&_svg]:shrink-0",
        active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
      onClick={onClick}
    >
      {icon}
      {children}
    </button>
  );
}

function useAnalyticsPreference(persistPrefs: (patch: Partial<AppPrefs>) => Promise<boolean>) {
  const analyticsAllowed = useAnalyticsSessionAllowed();
  const [analyticsSaving, setAnalyticsSaving] = useState(false);
  const [analyticsSaveFailed, setAnalyticsSaveFailed] = useState(false);
  const analyticsSaveBusy = useRef(false);
  const analyticsFeedback = analyticsSaving ? t("analytics.saving") : analyticsSaveFailed ? t("analytics.saveFailed") : null;

  async function changeAnalytics(enabled: boolean) {
    if (analyticsSaveBusy.current) return;
    analyticsSaveBusy.current = true;
    setAnalyticsSaving(true);
    setAnalyticsSaveFailed(false);
    if (!enabled) setAnalyticsSessionAllowed(false);
    try {
      const saved = await persistPrefs({ analyticsEnabled: enabled });
      if (saved) setAnalyticsSessionAllowed(enabled);
      else setAnalyticsSaveFailed(true);
    } finally {
      analyticsSaveBusy.current = false;
      setAnalyticsSaving(false);
    }
  }

  return { allowed: analyticsAllowed, saving: analyticsSaving, failed: analyticsSaveFailed, feedback: analyticsFeedback, change: changeAnalytics };
}
