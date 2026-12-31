import { useEffect, useState, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, InfoIcon, ListIcon } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { gitApi } from "@/lib/git";
import { cn } from "@/lib/utils";
import type { TerminalOption } from "@/types/git";
import { t, useTranslation } from "@/i18n";

export type GuiTool = { id: string; name: string; installed: boolean };
export function AppPicker({
  id,
  label,
  options,
  catalog,
  value,
  fallback,
  onChange,
  ready,
}: {
  id: string;
  label: string;
  options: TerminalOption[];
  catalog: TerminalOption[];
  value: string;
  fallback: string;
  onChange: (value: string) => void;
  ready: boolean;
}) {
  useTranslation();
  if (!ready) return <PickerSkeleton id={id} label={label} accessory />;
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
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

export function FieldGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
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

export function ToolPicker({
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

export function SelectField<T extends string>({
  id,
  hint,
  label,
  value,
  options,
  onChange,
  ready = true,
}: {
  id: string;
  label: string;
  hint?: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
  ready?: boolean;
}) {
  if (!ready) return <PickerSkeleton id={id} label={label} />;
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {hint && <HoverTip label={hint}>
          <Button variant="ghost" size="icon-xs" aria-label={t("common.aboutNamed", { name: label })} className="text-muted-foreground">
            <InfoIcon />
          </Button>
        </HoverTip>}
      </div>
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

export function PickerSkeleton({id, label, accessory = false}: {id:string; label:string; accessory?:boolean}) {
  return <div className="grid gap-2" role="status" aria-label={t("common.loadingNamed", {name:label})}>
    <Label htmlFor={id}>{label}</Label>
    <div className="flex items-center gap-2"><Skeleton className="h-8 min-w-0 flex-1" />{accessory ? <Skeleton className="size-8 shrink-0" /> : null}</div>
  </div>;
}
