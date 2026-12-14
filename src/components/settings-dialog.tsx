import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExecutablePicker, useExecutableSetting } from "./executable-picker";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  ActivityIcon,
  GlobeIcon,
  InfoIcon,
  KeyRoundIcon,
  KeyboardIcon,
  ListIcon,
  Loader2Icon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { ShortcutsSettings } from "@/components/shortcuts-settings";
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

type SettingsSection = "git" | "perforce" | "ssh" | "general" | "shortcuts" | "network" | "diagnostics" | "about";
type GuiTool = { id: string; name: string; installed: boolean };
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
  const analyticsAllowed = useAnalyticsSessionAllowed();
  const [analyticsSaving, setAnalyticsSaving] = useState(false);
  const [analyticsSaveFailed, setAnalyticsSaveFailed] = useState(false);
  const analyticsSaveBusy = useRef(false);
  const analyticsFeedback = analyticsSaving ? t("analytics.saving") : analyticsSaveFailed ? t("analytics.saveFailed") : null;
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

  return (
    <>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-44 shrink-0 flex-col gap-1 border-r p-4">
          <NavButton active={section === "general"} icon={<SlidersHorizontalIcon />} onClick={() => setSection("general")}>
            {t("desktop.settingsDialog.general")}</NavButton>
          <NavButton active={section === "shortcuts"} icon={<KeyboardIcon />} onClick={() => setSection("shortcuts")}>
            {t("desktop.shortcutsSettings.title")}</NavButton>
          <NavButton active={section === "network"} icon={<GlobeIcon />} onClick={() => setSection("network")}>
            {t("desktop.settingsDialog.network")}</NavButton>
          <NavButton active={section === "git"} icon={<GitLogo />} onClick={() => setSection("git")}>
            Git
          </NavButton>
          <NavButton active={section === "perforce"} icon={<PerforceMark />} onClick={() => setSection("perforce")}>
            Perforce
          </NavButton>
          <NavButton active={section === "ssh"} icon={<KeyRoundIcon />} onClick={() => setSection("ssh")}>
            SSH
          </NavButton>
          <NavButton active={section === "diagnostics"} icon={<ActivityIcon />} onClick={() => setSection("diagnostics")}>
            {t("desktop.settingsDialog.diagnostics")}</NavButton>
          <NavButton active={section === "about"} icon={<InfoIcon />} onClick={() => setSection("about")}>
            {t("desktop.appMenu.about")}</NavButton>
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
          ) : section === "shortcuts" ? (
            <>
              <DialogHeader><DialogTitle>{t("desktop.shortcutsSettings.title")}</DialogTitle></DialogHeader>
              <div className="mt-6">
                <ShortcutsSettings value={prefs.shortcutOverrides} onSave={(shortcutOverrides) => persistPrefs({ shortcutOverrides })} />
              </div>
            </>
          ) : section === "network" ? (
            <>
              <DialogHeader><DialogTitle>{t("desktop.settingsDialog.network")}</DialogTitle></DialogHeader>
              <div className="mt-6">{loaded ? <NetworkSettings value={prefs.httpProxy} onSave={(httpProxy) => persistPrefs({ httpProxy })} /> : <div role="status" aria-label={t("common.loadingNamed", {name:t("desktop.settingsDialog.network")})} className="grid gap-4"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div>}</div>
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
                        checked={prefs.analyticsEnabled && analyticsAllowed}
                        disabled={analyticsSaving}
                        onCheckedChange={(checked) => { void changeAnalytics(checked === true); }}
                      /> : <Skeleton className="size-4" />}
                      <span>{t("analytics.enabled")}</span>
                    </label>
                    <HoverTip label={analyticsFeedback ?? undefined}>
                      <span
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        tabIndex={analyticsSaveFailed ? 0 : -1}
                        role={analyticsFeedback ? "img" : undefined}
                        aria-label={analyticsFeedback ?? undefined}
                      >
                        {analyticsSaving ? <Loader2Icon className="size-3.5 motion-safe:animate-spin" /> : analyticsSaveFailed ? <XIcon className="size-3.5 text-destructive" /> : null}
                      </span>
                    </HoverTip>
                  </div>
                  <span role="status" className="sr-only">{analyticsFeedback}</span>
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

function AppPicker({
  id,
  options,
  catalog,
  value,
  fallback,
  onChange,
  ready,
}: {
  id: string;
  options: TerminalOption[];
  catalog: TerminalOption[];
  value: string;
  fallback: string;
  onChange: (value: string) => void;
  ready: boolean;
}) {
  useTranslation();
  if (!ready) return <PickerSkeleton id={id} label={t("desktop.settingsDialog.application")} accessory />;
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{t("desktop.settingsDialog.application")}</Label>
      <div className="flex items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button id={id} type="button" variant="outline" className="min-w-0 flex-1 justify-between font-normal">
              <span className="truncate">{value === "system" ? t("desktop.settingsDialog.system_default_app") : value === "auto" ? t("desktop.settingsDialog.system_default") : options.find((item) => item.id === value)?.name ?? catalog.find((item) => item.id === value)?.name ?? (value || fallback)}</span>
              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
            {options.map((option) => (
              <DropdownMenuItem key={option.id} onClick={() => onChange(option.id)}>
                <span className="min-w-4">{option.id === value ? <CheckIcon className="size-3.5" /> : null}</span>
                <span className="truncate">{option.id === "system" ? t("desktop.settingsDialog.system_default_app") : option.id === "auto" ? t("desktop.settingsDialog.system_default") : option.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <SupportList items={catalog} />
      </div>
    </div>
  );
}

function SupportList({ items }: { items: { id: string; name: string; available: boolean }[] }) {
  useTranslation();
  const installed = items.filter((item) => item.available);
  const missing = items.filter((item) => !item.available);
  return (
    <DropdownMenu>
      <HoverTip label={t("desktop.settingsDialog.supported_tools")}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label={t("desktop.settingsDialog.supported_tools")}>
            <ListIcon />
          </Button>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end" className="w-64">
        <SupportGroup title={t("desktop.settingsDialog.installed")} items={installed} />
        <DropdownMenuSeparator />
        <SupportGroup title={t("desktop.settingsDialog.not_installed")} items={missing} muted />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SupportGroup({
  title,
  items,
  muted = false,
}: {
  title: string;
  items: { id: string; name: string }[];
  muted?: boolean;
}) {
  useTranslation();
  return (
    <>
      <DropdownMenuLabel>{title}</DropdownMenuLabel>
      {items.length === 0 ? (
        <p className="px-1.5 py-1 text-xs text-muted-foreground">{t("desktop.settingsDialog.none")}</p>
      ) : (
        items.map((item) => (
          <div key={item.id} className={cn("truncate px-1.5 py-1 text-sm", muted && "text-muted-foreground")}>
            {item.name}
          </div>
        ))
      )}
    </>
  );
}

function FieldGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  useTranslation();
  return (
    <section className="grid gap-4">
      <h3 className="flex items-center gap-3 text-sm font-semibold tracking-wide text-foreground">
        <span>{title}</span>
        {hint ? (
          <HoverTip label={hint}>
            <Button variant="ghost" size="icon-xs" aria-label={t("common.aboutNamed", { name: title })} className="text-muted-foreground">
              <InfoIcon />
            </Button>
          </HoverTip>
        ) : null}
        <span className="h-px flex-1 bg-border" />
      </h3>
      {children}
    </section>
  );
}

const CUSTOM_TOOL = "__custom__";

function ToolPicker({
  id,
  label,
  value,
  tools,
  ready,
  onChange,
  emptyLabel,
}: {
  emptyLabel?: string;
  id: string;
  label: string;
  value: string;
  tools: GuiTool[];
  ready: boolean;
  onChange: (value: string) => void;
}) {
  useTranslation();
  const [customOverride, setCustomOverride] = useState<boolean | null>(null);
  const [probe, setProbe] = useState<{ value: string; found: boolean } | null>(null);
  const known = tools.some((tool) => tool.id === value);
  const choices = tools.filter((tool) => tool.installed);
  const custom = customOverride ?? (ready && value !== "" && !known);
  const trimmed = value.trim();
  const missing = custom && trimmed !== "" && probe?.value === trimmed && !probe.found;

  useEffect(() => {
    if (!custom || !trimmed) return;
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void gitApi
        .guiToolFound(trimmed)
        .then((found) => {
          if (!cancelled) setProbe({ value: trimmed, found });
        })
        .catch(() => {
          if (!cancelled) setProbe({ value: trimmed, found: true });
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [custom, trimmed]);

  const selected = custom ? CUSTOM_TOOL : value;
  const selectedLabel = custom
    ? t("desktop.settingsDialog.custom_executable")
    : (tools.find((tool) => tool.id === value)?.name ?? (value ? value : (emptyLabel ?? t("desktop.settingsDialog.none"))));

  if (!ready) {
    return <PickerSkeleton id={id} label={label} accessory />;
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id={id} type="button" variant="outline" className="min-w-0 flex-1 justify-between font-normal">
            <span className="truncate">{selectedLabel}</span>
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          <DropdownMenuItem
            onClick={() => {
              setCustomOverride(false);
              onChange("");
            }}
          >
            <span className="min-w-4">{selected === "" ? <CheckIcon className="size-3.5" /> : null}</span>
            {(emptyLabel ?? t("desktop.settingsDialog.none"))}</DropdownMenuItem>
          {choices.map((tool) => (
            <DropdownMenuItem
              key={tool.id}
              onClick={() => {
                setCustomOverride(false);
                onChange(tool.id);
              }}
            >
              <span className="min-w-4">{selected === tool.id ? <CheckIcon className="size-3.5" /> : null}</span>
              {tool.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              setCustomOverride(true);
              if (tools.some((tool) => tool.id === value)) onChange("");
            }}
          >
            <span className="min-w-4">{selected === CUSTOM_TOOL ? <CheckIcon className="size-3.5" /> : null}</span>
            {t("desktop.settingsDialog.custom_executable")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SupportList items={tools.map((tool) => ({ id: tool.id, name: tool.name, available: tool.installed }))} />
      </div>
      {custom ? (
        <div className="flex gap-2">
          <Input
            aria-label={t("common.executablePath", { name: label })}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={t("desktop.settingsDialog.path_to_an_executable")}
            spellCheck={false}
            className="min-w-0 flex-1"
          />
          <span className="size-8 shrink-0" />
        </div>
      ) : null}
      {missing ? (
        <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
          <CircleAlertIcon className="size-3.5 shrink-0" />
          {t("desktop.settingsDialog.executable_not_found")}</p>
      ) : null}
    </div>
  );
}

function SelectField<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
  ready = true,
}: {
  id: string;
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
  ready?: boolean;
}) {
  if (!ready) return <PickerSkeleton id={id} label={label} />;
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            className="w-full justify-between font-normal"
          >
            <span>{options.find((option) => option.id === value)?.label ?? options[0]?.label}</span>
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          {options.map((option) => (
            <DropdownMenuItem key={option.id} onClick={() => onChange(option.id)}>
              <span className="min-w-4">
                {option.id === value ? <CheckIcon className="size-3.5" /> : null}
              </span>
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function PickerSkeleton({id, label, accessory = false}: {id:string; label:string; accessory?:boolean}) {
  return <div className="grid gap-2" role="status" aria-label={t("common.loadingNamed", {name:label})}>
    <Label htmlFor={id}>{label}</Label>
    <div className="flex items-center gap-2"><Skeleton className="h-8 min-w-0 flex-1" />{accessory ? <Skeleton className="size-8 shrink-0" /> : null}</div>
  </div>;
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
