import { useEffect, useMemo, useState } from "react";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { HoverTip } from "@/components/ui/tooltip";
import { t, useTranslation } from "@/i18n";
import {
  effectiveShortcuts,
  findConflict,
  recordCombo,
  withShortcut,
  withShortcutMoved,
  type ShortcutOverrides,
} from "@/lib/shortcut-config";
import { SHORTCUTS, formatCombo, type KeyCombo, type ShortcutId } from "@/lib/shortcuts";

const IDS = Object.keys(SHORTCUTS) as ShortcutId[];

type Pending = { id: ShortcutId; combo: KeyCombo; other: ShortcutId };

/** Lists every bindable command and lets the user record a different key for it. */
export function ShortcutsSettings({ value, onSave }: { value: ShortcutOverrides; onSave: (next: ShortcutOverrides) => Promise<boolean> }) {
  useTranslation();
  const table = useMemo(() => effectiveShortcuts(value), [value]);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const label = (id: ShortcutId) => t(`desktop.shortcutsSettings.commands.${id}`);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        setRecording(null);
        setError(null);
        return;
      }
      const recorded = recordCombo(event);
      if ("error" in recorded) {
        // A bare modifier is only the first half of a chord, so keep listening quietly.
        if (recorded.error !== "modifierOnly") setError(t(`desktop.shortcutsSettings.errors.${recorded.error}`, { key: event.key }));
        return;
      }
      const other = findConflict(table, recording, recorded.combo);
      setRecording(null);
      if (other) {
        setError(null);
        setPending({ id: recording, combo: recorded.combo, other });
      } else {
        setError(null);
        void onSave(withShortcut(value, recording, [recorded.combo]));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, table, value, onSave]);

  const customized = Object.keys(value).length > 0;

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{t("desktop.shortcutsSettings.hint")}</p>
      <div role="status" aria-live="polite" className="min-h-5 text-xs text-destructive">{error}</div>
      {pending ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">
            {t("desktop.shortcutsSettings.conflict", { key: formatCombo(pending.combo), command: label(pending.other) })}
          </span>
          <Button size="sm" onClick={() => { void onSave(withShortcutMoved(value, pending.id, pending.combo)); setPending(null); }}>
            {t("desktop.shortcutsSettings.replace")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPending(null)}>{t("desktop.shortcutsSettings.cancel")}</Button>
        </div>
      ) : null}
      <ul className="grid gap-1">
        {IDS.map((id) => {
          const combos = table[id];
          const changed = id in value;
          const active = recording === id;
          return (
            <li key={id} className="flex min-h-9 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted/50">
              <span className="min-w-0 flex-1 truncate">{label(id)}</span>
              <span className="flex shrink-0 items-center gap-1">
                {active ? (
                  <span className="text-xs text-muted-foreground">{t("desktop.shortcutsSettings.recording")}</span>
                ) : combos.length > 0 ? (
                  combos.map((combo) => <Kbd key={formatCombo(combo)}>{formatCombo(combo)}</Kbd>)
                ) : (
                  <span className="text-xs text-muted-foreground">{t("desktop.shortcutsSettings.none")}</span>
                )}
              </span>
              <Button
                size="xs"
                variant={active ? "secondary" : "outline"}
                aria-label={`${t("desktop.shortcutsSettings.change")}: ${label(id)}`}
                onClick={() => { setPending(null); setError(null); setRecording(active ? null : id); }}
              >
                {t("desktop.shortcutsSettings.change")}
              </Button>
              <HoverTip label={t("desktop.shortcutsSettings.remove")}>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={combos.length === 0}
                  aria-label={`${t("desktop.shortcutsSettings.remove")}: ${label(id)}`}
                  onClick={() => void onSave(withShortcut(value, id, []))}
                >
                  <XIcon />
                </Button>
              </HoverTip>
              <HoverTip label={t("desktop.shortcutsSettings.reset")}>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={!changed}
                  aria-label={`${t("desktop.shortcutsSettings.reset")}: ${label(id)}`}
                  onClick={() => void onSave(withShortcut(value, id, SHORTCUTS[id]))}
                >
                  <RotateCcwIcon />
                </Button>
              </HoverTip>
            </li>
          );
        })}
      </ul>
      <div>
        <Button size="sm" variant="outline" disabled={!customized} onClick={() => void onSave({})}>
          {t("desktop.shortcutsSettings.resetAll")}
        </Button>
      </div>
    </div>
  );
}
