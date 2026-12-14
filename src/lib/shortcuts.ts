export interface KeyCombo {
  key: string;
  /** Ctrl, or Cmd on macOS. */
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** Default key bindings. Users override them in settings; read the effective table through `useShortcuts`. */
const DEFAULT_SHORTCUTS = {
  palette: [{ key: "k", mod: true }, { key: "F1" }],
  refresh: [{ key: "F5" }],
  nextDiff: [{ key: "F7" }],
  previousDiff: [{ key: "F7", shift: true }],
  toggleSplit: [],
  toggleFullContext: [],
  toggleWhitespace: [],
  toggleLineEndings: [],
  openRepository: [{ key: "o", mod: true }],
  closeRepository: [{ key: "w", mod: true }],
  nextTab: [{ key: "Tab", mod: true }, { key: "PageDown", mod: true }],
  previousTab: [{ key: "Tab", mod: true, shift: true }, { key: "PageUp", mod: true }],
  viewChanges: [{ key: "1", mod: true }],
  viewHistory: [{ key: "2", mod: true }],
  viewStash: [{ key: "3", mod: true }],
  viewFiles: [{ key: "4", mod: true }],
  fetch: [{ key: "f", mod: true, shift: true }],
  pull: [{ key: "l", mod: true, shift: true }],
  push: [{ key: "u", mod: true, shift: true }],
  newBranch: [{ key: "n", mod: true, shift: true }],
  stashAll: [{ key: "s", mod: true, shift: true }],
  reflog: [{ key: "r", mod: true, shift: true }],
  openInEditor: [{ key: "e", mod: true }],
  openTerminal: [{ key: "`", mod: true }],
  settings: [{ key: ",", mod: true }],
} satisfies Record<string, KeyCombo[]>;

export type ShortcutId = keyof typeof DEFAULT_SHORTCUTS;
export const SHORTCUTS: Record<ShortcutId, KeyCombo[]> = DEFAULT_SHORTCUTS;

/** Keys the WebView would act on itself (reload, caret browsing); the app must keep them from doing so. */
export function isWebViewFunctionKey(event: Pick<KeyboardEvent, "key">) {
  return event.key === "F5" || event.key === "F7";
}

/**
 * WebView find, print, reload, zoom, and history. Shifted forms belong to the
 * app (fetch, pull, reflog), so only the plain browser chord is swallowed.
 * Bindings that match this never reach the app.
 */
export function isWebViewShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">, mac = isMac) {
  if (event.key === "F3") return true;
  if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return true;
  if (!isPlatformModifier(event, mac) || event.altKey || event.shiftKey) return false;
  return WEBVIEW_MODIFIER_KEYS.has(event.key.toLowerCase());
}

const WEBVIEW_MODIFIER_KEYS = new Set(["f", "p", "g", "r", "s", "u", "n", "t", "h", "j", "d", "l", "+", "-", "=", "_", "0"]);

export function isPlatformModifier(event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">, mac = isMac) {
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** WebKit can report the IME confirmation key as 229 after isComposing resets. */
export function isComposingKey(event: Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>) {
  return event.isComposing === true || event.keyCode === 229;
}

export function matchesCombo(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> & Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>, combo: KeyCombo, mac = isMac) {
  if (isComposingKey(event)) return false;
  if (mac ? event.ctrlKey : event.metaKey) return false;
  const mod = isPlatformModifier(event, mac);
  return (
    event.key.toLowerCase() === combo.key.toLowerCase() &&
    Boolean(combo.mod) === mod &&
    Boolean(combo.shift) === event.shiftKey &&
    Boolean(combo.alt) === event.altKey
  );
}

export const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

export function formatCombo(combo: KeyCombo, mac = isMac): string {
  const key = combo.key === " " ? "Space" : combo.key.length === 1 ? combo.key.toUpperCase() : combo.key;
  if (mac) return `${combo.mod ? "⌘" : ""}${combo.alt ? "⌥" : ""}${combo.shift ? "⇧" : ""}${key}`;
  return [combo.mod && "Ctrl", combo.alt && "Alt", combo.shift && "Shift", key].filter(Boolean).join("+");
}

/** Whether keystrokes are going into a text field, where single-letter shortcuts must not fire. */
export function isEditableTarget(target: EventTarget | null) {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}
