import { replaceRange } from "./conflict-text";

interface Replacement {
  start: number;
  end: number;
  value: string;
}

function copyRange(text: string, start: number, end: number) {
  const value = text.slice(start, end);
  // A short substring can retain its entire parent document in a WebView.
  // Copy partial deletions without re-encoding UTF-16 selection boundaries.
  if (!value || value.length === text.length || typeof structuredClone !== "function") return value;
  return structuredClone(value);
}

// Compare whole stretches at a time. Once a prefix or suffix is known to
// match, skip it in later comparisons, including on very long lines.
function commonLength(a: string, b: string, limit: number, suffix: boolean) {
  let matched = 0;
  while (matched < limit) {
    const middle = Math.ceil((matched + limit) / 2);
    const equal = suffix
      ? a.slice(a.length - middle, a.length - matched) === b.slice(b.length - middle, b.length - matched)
      : a.slice(matched, middle) === b.slice(matched, middle);
    if (equal) matched = middle;
    else limit = middle - 1;
  }
  return matched;
}

/** Retain only the range needed to reverse each edit, including a whole-file replacement. */
export class ConflictHistory {
  private past: Replacement[] = [];
  private future: Replacement[] = [];
  private current: { text: string; canUndo: boolean; canRedo: boolean };

  constructor(text: string) {
    this.current = { text, canUndo: false, canRedo: false };
  }

  get state() {
    return this.current;
  }

  edit(text: string) {
    const previous = this.current.text;
    if (text === previous) return this.current;
    const limit = Math.min(previous.length, text.length);
    const start = commonLength(previous, text, limit, false);
    const suffix = commonLength(previous, text, limit - start, true);
    this.past.push({ start, end: text.length - suffix, value: copyRange(previous, start, previous.length - suffix) });
    if (this.past.length > 200) this.past.shift();
    this.future.length = 0;
    return this.publish(text);
  }

  undo() {
    return this.replay(this.past, this.future);
  }

  redo() {
    return this.replay(this.future, this.past);
  }

  private replay(from: Replacement[], to: Replacement[]) {
    const change = from.pop();
    if (!change) return this.current;
    const { start, end, value } = change;
    const { text } = this.current;
    to.push({ start, end: start + value.length, value: copyRange(text, start, end) });
    return this.publish(replaceRange(text, start, end, value));
  }

  private publish(text: string) {
    this.current = { text, canUndo: this.past.length > 0, canRedo: this.future.length > 0 };
    return this.current;
  }
}
