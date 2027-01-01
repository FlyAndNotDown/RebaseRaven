import { useCallback, useState } from "react";
import { usePathPicker } from "@/state/use-path-picker";
import { toast } from "sonner";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { t, useTranslation } from "@/i18n";
import { displayPath } from "@/lib/format";
import { isExecutableFileName, sameExecutablePath } from "@/lib/prefs";
import { errorMessage } from "@/lib/native-error";
import { Button } from "./ui/button";
import { HoverTip } from "./ui/tooltip";
import { Skeleton } from "./ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "./ui/dropdown-menu";

export function useExecutableSetting(
  tool: "git" | "p4",
  initialPath: string,
  initialExtras: string[],
  validate: (path: string) => Promise<void>,
  save: (path: string, extras?: string[]) => Promise<boolean>,
) {
  const [systemPath, setSystemPath] = useState<string | null>(null);
  const [selected, setSelected] = useState(initialPath);
  const [extras, setExtras] = useState(initialExtras);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const pickPath = usePathPicker();

  const load = useCallback((onPath: string | null, applyPrefs: boolean, path: string, savedExtras: string[]) => {
    setSystemPath(onPath);
    setReady(true);
    if (!applyPrefs) return;
    const choice = onPath && sameExecutablePath(path, onPath) ? "" : path;
    const custom = savedExtras.filter(item => !onPath || !sameExecutablePath(item, onPath));
    setSelected(choice);
    setExtras(choice && !custom.some(item => sameExecutablePath(item, choice)) ? [choice, ...custom] : custom);
  }, []);

  function choose(path: string, paths?: string[]) {
    setSelected(path);
    if (paths) setExtras(paths);
    void save(path, paths);
  }

  async function onAdd() {
    const picked = await pickPath("file", { title: t(`desktop.settingsDialog.${tool}_executable`) });
    if (!picked) return;
    if (!isExecutableFileName(picked, tool)) {
      const windows = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
      toast.error(windows ? t(`desktop.settingsDialog.choose_a_file_named_${tool}_on_windows_choose`)
        : t(`desktop.settingsDialog.choose_a_file_named_${tool}`));
      return;
    }
    if (systemPath && sameExecutablePath(picked, systemPath)) {
      choose("");
      return;
    }
    setBusy(true);
    try {
      await validate(picked);
      choose(picked, extras.some(item => sameExecutablePath(item, picked)) ? extras : [...extras, picked]);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function onRemove(path: string) {
    choose(sameExecutablePath(selected, path) ? "" : selected, extras.filter(item => !sameExecutablePath(item, path)));
  }
  return { tool, ready, busy, systemPath, selected, extras, load, onAdd, onRemove, onSelect: (path: string) => choose(path, extras) };
}

export function ExecutablePicker({ setting, id }: { id: string; setting: ReturnType<typeof useExecutableSetting> }) {
  useTranslation();
  const { tool, ready, busy, systemPath, selected, extras, onAdd, onSelect, onRemove } = setting;
  const unusable = ready && !systemPath && selected === "";
  const selectedCustom = extras.find((path) => sameExecutablePath(path, selected));
  const selectedPath = selectedCustom ?? (systemPath && selected === "" ? systemPath : null);
  if (!ready) {
    return (
      <Skeleton className="h-8 w-full" role="status" aria-label={t(`desktop.settingsDialog.loading_${tool}_executable`)} />
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            className="w-full justify-between font-normal"
            disabled={busy}
          >
            {selectedPath ? (
              <ExecutableLabel path={selectedPath} pathTag={!selectedCustom} />
            ) : (
              <span className="truncate text-muted-foreground">{t("desktop.settingsDialog.not_found")}</span>
            )}
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          {systemPath ? (
            <DropdownMenuItem className="min-w-0" onClick={() => onSelect("")}>
              <span className="min-w-4">{selected === "" ? <CheckIcon className="size-3.5" /> : null}</span>
              <ExecutableLabel path={systemPath} pathTag />
            </DropdownMenuItem>
          ) : null}
          {extras.map((path) => (
            <DropdownMenuItem
              key={path}
              className="min-w-0"
              onClick={() => onSelect(path)}
            >
              <span className="min-w-4">
                {sameExecutablePath(selected, path) ? <CheckIcon className="size-3.5" /> : null}
              </span>
              <ExecutableLabel path={path} />
            </DropdownMenuItem>
          ))}
          {systemPath || extras.length > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem onClick={() => window.setTimeout(onAdd, 0)}>
            <span className="min-w-4">
              <PlusIcon className="size-3.5" />
            </span>
            {t(`desktop.settingsDialog.add_${tool}_executable`)}</DropdownMenuItem>
          <ExecutableRemovalMenu paths={extras} onRemove={onRemove} />
        </DropdownMenuContent>
      </DropdownMenu>
      {unusable ? (
        <p className="flex items-start gap-1.5 text-xs text-destructive" role="alert">
          <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {extras.length === 0
              ? t(`desktop.settingsDialog.${tool}_executable_was_not_found_add_one_to`)
              : t(`desktop.settingsDialog.${tool}_executable_was_not_found_select_one_of`)}
          </span>
        </p>
      ) : null}
    </>
  );
}

function ExecutableLabel({ path, pathTag = false }: { path: string; pathTag?: boolean }) {
  const label = displayPath(path);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <HoverTip label={label}>
        <span className="min-w-0 truncate font-mono text-xs">{label}</span>
      </HoverTip>
      {pathTag ? (
        <span className="inline-flex h-4 shrink-0 items-center rounded border bg-background px-1.5 font-sans text-[10px] leading-none text-muted-foreground">
          PATH
        </span>
      ) : null}
    </span>
  );
}

function ExecutableRemovalMenu({ paths, onRemove }: { paths: string[]; onRemove: (path: string) => void }) {
  useTranslation();
  if (paths.length === 0) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Trash2Icon />
        {t("desktop.settingsDialog.remove_executable")}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 max-w-96 overflow-y-auto [scrollbar-width:thin]">
        {paths.map((path) => (
          <DropdownMenuItem key={path} onSelect={() => onRemove(path)}>
            <Trash2Icon />
            <ExecutableLabel path={path} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
