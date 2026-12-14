import { SHORTCUTS, isMac, isPlatformModifier, isWebViewShortcut, type KeyCombo, type ShortcutId } from "@/lib/shortcuts";

/** Only commands the user changed are stored. An empty list unbinds the command. */
export type ShortcutOverrides = Partial<Record<ShortcutId, KeyCombo[]>>;

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "Dead"]);
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;

export function normalizeCombo(raw: unknown): KeyCombo | null {
  if (!raw || typeof raw !== "object") return null;
  const { key, mod, shift, alt } = raw as Record<string, unknown>;
  if (typeof key !== "string" || key.length === 0 || key.length > 16 || MODIFIER_KEYS.has(key)) return null;
  const combo: KeyCombo = { key: key.length === 1 ? key.toLowerCase() : key };
  if (mod === true) combo.mod = true;
  if (shift === true) combo.shift = true;
  if (alt === true) combo.alt = true;
  return combo;
}

export function comboId(combo: KeyCombo) {
  return `${combo.mod ? "m" : ""}${combo.alt ? "a" : ""}${combo.shift ? "s" : ""}+${combo.key.toLowerCase()}`;
}

function sameCombos(left: KeyCombo[], right: KeyCombo[]) {
  return left.length === right.length && left.every((combo, index) => comboId(combo) === comboId(right[index]));
}

/** Drops unknown commands and malformed bindings, so a damaged preference file cannot break the keyboard. */
export function normalizeShortcutOverrides(raw: unknown): ShortcutOverrides {
  if (!raw || typeof raw !== "object") return {};
  const out: ShortcutOverrides = {};
  for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
    const value = (raw as Record<string, unknown>)[id];
    if (!Array.isArray(value)) continue;
    const seen = new Set<string>();
    const combos: KeyCombo[] = [];
    for (const item of value) {
      const combo = normalizeCombo(item);
      if (!combo || seen.has(comboId(combo))) continue;
      seen.add(comboId(combo));
      combos.push(combo);
    }
    if (!sameCombos(combos, SHORTCUTS[id])) out[id] = combos;
  }
  return out;
}

/** The binding table in effect: the defaults, with the user's changes applied. */
export function effectiveShortcuts(overrides: ShortcutOverrides | undefined): Record<ShortcutId, KeyCombo[]> {
  return { ...SHORTCUTS, ...overrides };
}

/** Another command that already uses this binding, if any. */
export function findConflict(table: Record<ShortcutId, KeyCombo[]>, id: ShortcutId, combo: KeyCombo): ShortcutId | null {
  const wanted = comboId(combo);
  for (const other of Object.keys(table) as ShortcutId[]) {
    if (other !== id && table[other].some((item) => comboId(item) === wanted)) return other;
  }
  return null;
}

/** Binds a command to the given combos; going back to the default removes the override. */
export function withShortcut(overrides: ShortcutOverrides, id: ShortcutId, combos: KeyCombo[]): ShortcutOverrides {
  const next = { ...overrides };
  if (sameCombos(combos, SHORTCUTS[id])) delete next[id];
  else next[id] = combos;
  return next;
}

/** Takes a binding from another command; that command is left unbound. */
export function withShortcutMoved(overrides: ShortcutOverrides, id: ShortcutId, combo: KeyCombo): ShortcutOverrides {
  const table = effectiveShortcuts(overrides);
  const wanted = comboId(combo);
  let next = overrides;
  for (const other of Object.keys(table) as ShortcutId[]) {
    if (other === id || !table[other].some((item) => comboId(item) === wanted)) continue;
    next = withShortcut(next, other, table[other].filter((item) => comboId(item) !== wanted));
  }
  return withShortcut(next, id, [combo]);
}

export type RecordedCombo = { combo: KeyCombo } | { error: "modifierOnly" | "needsModifier" | "reserved" };

/** Turns a key press into a binding, or says why it cannot be one. */
export function recordCombo(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">, mac = isMac): RecordedCombo {
  if (MODIFIER_KEYS.has(event.key)) return { error: "modifierOnly" };
  const combo = normalizeCombo({
    key: event.key,
    mod: isPlatformModifier(event, mac),
    shift: event.shiftKey,
    alt: event.altKey,
  });
  if (!combo || (mac ? event.ctrlKey : event.metaKey)) return { error: "modifierOnly" };
  if (!combo.mod && !combo.alt && !FUNCTION_KEY.test(combo.key)) return { error: "needsModifier" };
  if (isWebViewShortcut(event, mac)) return { error: "reserved" };
  return { combo };
}
