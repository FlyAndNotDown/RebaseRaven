import { t, useTranslation } from "@/i18n";
import { useId, useRef, useState } from "react";
import { CableIcon, CheckIcon, ChevronDownIcon, LoaderCircleIcon, MonitorIcon, SaveIcon, SlidersHorizontalIcon, XIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SettingsRow } from "./settings-row";
import { HoverTip } from "@/components/ui/tooltip";
import { normalizeHttpProxy, proxyValidationError, type HttpProxy } from "@/lib/network";
import { acceptProxyDraft, createProxyDraft, editProxyDraft, proxyDraftChanged, reconcileProxyDraft } from "@/lib/proxy-draft";

const modes: { id: HttpProxy["mode"]; label: string; icon: LucideIcon }[] = [
  { id: "system", icon: MonitorIcon, get label() { return t("desktop.networkSettings.system_proxy"); } },
  { id: "none", icon: CableIcon, get label() { return t("desktop.networkSettings.no_proxy"); } },
  { id: "manual", icon: SlidersHorizontalIcon, get label() { return t("desktop.networkSettings.manual_proxy"); } },
];

export function NetworkSettings({ value, onSave }: { value: HttpProxy; onSave: (proxy: HttpProxy) => Promise<boolean> }) {
  useTranslation();
  const id = useId();
  const [state, setState] = useState(() => createProxyDraft(value));
  const current = reconcileProxyDraft(state, value);
  if (current !== state) setState(current);
  const draft = current.value;
  const [status, setStatus] = useState<"idle" | "invalid" | "saving" | "saved" | "failed">("idle");
  const saving = status === "saving";
  const saved = status === "saved";
  const busy = useRef(false);
  const urlInput = useRef<HTMLInputElement>(null);
  const next = normalizeHttpProxy(draft);
  const changed = proxyDraftChanged(current);
  const selectedMode = modes.find((mode) => mode.id === draft.mode) ?? modes[0];
  const ModeIcon = selectedMode.icon;
  const error = status === "invalid" ? proxyValidationError(next)
    : status === "failed" ? t("desktop.networkSettings.could_not_save_the_proxy_your_entries_are") : null;
  const feedback = saving ? t("desktop.networkSettings.saving")
    : error ?? (saved ? t("desktop.networkSettings.proxy_saved") : "");

  function edit(patch: Partial<HttpProxy>) {
    setState((current) => editProxyDraft(current, patch));
    setStatus("idle");
  }

  async function apply() {
    if (busy.current) return;
    if (proxyValidationError(next)) {
      setStatus("invalid");
      urlInput.current?.focus();
      return;
    }
    busy.current = true;
    setStatus("saving");
    try {
      const submitted = { ...next, url: next.mode === "manual" ? new URL(next.url.trim()).toString() : "" };
      const accepted = await onSave(submitted);
      if (accepted) setState(current => acceptProxyDraft(current, submitted));
      setStatus(accepted ? "saved" : "failed");
    } catch {
      setStatus("failed");
    } finally {
      busy.current = false;
    }
  }

  return (
    <section aria-labelledby={`${id}-mode-label`}>
      <form className="divide-y" noValidate onSubmit={(event) => { event.preventDefault(); if (changed) void apply(); }}>
        <SettingsRow label={t("desktop.networkSettings.proxy")} labelId={`${id}-mode-label`} htmlFor={`${id}-mode`}
          hintLabel={t("desktop.networkSettings.about_proxy")}
          hint={[
            t("desktop.networkSettings.uses_operating_system_proxy_settings_on_windows_and"),
            t("desktop.networkSettings.applies_to_application_http_requests_git_and_perforce"),
          ].join("\n")}>
          <div className="flex min-w-0 items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  id={`${id}-mode`}
                  variant="outline"
                  className="min-w-0 flex-1 justify-between font-normal"
                  aria-labelledby={`${id}-mode-label ${id}-mode-choice`}
                  disabled={saving}
                >
                  <span id={`${id}-mode-choice`} className="flex min-w-0 items-center gap-2">
                    <ModeIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{selectedMode.label}</span>
                  </span>
                  <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-(--radix-dropdown-menu-trigger-width)">
                <DropdownMenuRadioGroup value={draft.mode} onValueChange={(mode) => {
                  if (!busy.current && (mode === "system" || mode === "none" || mode === "manual")) edit({ mode });
                }}>
                  {modes.map(({ id: mode, label, icon: Icon }) => (
                    <DropdownMenuRadioItem key={mode} value={mode} disabled={saving}>
                      <Icon aria-hidden="true" className="size-3.5" />{label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <HoverTip label={feedback || t("desktop.networkSettings.apply_proxy")}>
              <span className="inline-flex rounded-md focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50" tabIndex={!changed && !!feedback ? 0 : undefined} role={!changed && !!feedback ? "group" : undefined} aria-label={!changed && !!feedback ? feedback : undefined}>
                <Button type="submit" variant={changed ? "default" : "outline"} size="icon" disabled={saving || !changed} aria-label={t("desktop.networkSettings.apply_proxy")} aria-busy={saving} aria-describedby={feedback ? `${id}-feedback` : undefined}>
                  {saving ? <LoaderCircleIcon className="motion-safe:animate-spin" aria-hidden="true" />
                    : error ? <XIcon aria-hidden="true" />
                    : saved ? <CheckIcon aria-hidden="true" /> : <SaveIcon aria-hidden="true" />}
                </Button>
              </span>
            </HoverTip>
          </div>
        </SettingsRow>
        {draft.mode === "manual" ? (
          <SettingsRow label={t("desktop.networkSettings.proxy_url")} htmlFor={`${id}-url`}
            hintLabel={t("desktop.networkSettings.about_proxy_url")}
            hint={t("desktop.networkSettings.http_https_socks5_or_socks5h_credentials_are_not")}>
            <Input ref={urlInput} id={`${id}-url`} type="url" className="font-mono text-xs" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="http://127.0.0.1:8080" value={draft.url} disabled={saving} onChange={(event) => edit({ url: event.target.value })} aria-invalid={!!error} aria-describedby={error ? `${id}-feedback` : undefined} />
          </SettingsRow>
        ) : null}
      </form>
      <span id={`${id}-feedback`} role="status" aria-atomic="true" className="sr-only">{feedback}</span>
    </section>
  );
}
