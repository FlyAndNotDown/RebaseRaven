export type ConflictSide = "ours" | "theirs" | "both" | "none";

export interface ConflictHunk {
  ours: string;
  theirs: string;
  base: string;
  hasBase: boolean;
  start: number;
  end: number;
  oursStart: number;
  oursEnd: number;
  theirsStart: number;
  theirsEnd: number;
}

export type ConflictSegment =
  | { kind: "text"; start: number; end: number; text: string }
  | { kind: "conflict"; index: number; hunk: ConflictHunk };

// Labels follow a space or tab. A divider only contains equals signs and
// optional whitespace, so headings with text after the signs remain editable.
const unresolvedMarker = /^(?:<{7,}|\|{7,}|>{7,})(?=[ \t]|$)/m;
const hunkMarker = unresolvedMarker.source + "|^={7,}(?=[ \\t]*$)";

export function hasConflictMarkers(text: string): boolean {
  return unresolvedMarker.test(text);
}

// Compare whole stretches at a time. Once a prefix or suffix is known to
// match, skip it in later comparisons, including on very long lines.
export function commonTextLength(a: string, b: string, from: "start" | "end", maximum = Infinity) {
  const suffix = from === "end";
  let limit = Math.min(a.length, b.length, maximum);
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

function nextLine(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end < 0 ? text.length : end + 1;
}

export function conflictHunks(text: string): ConflictHunk[] {
  const hunks: ConflictHunk[] = [];
  const markers = new RegExp(hunkMarker, "gm");
  let start = -1, width = 0, base = -1, divider = -1;
  for (;;) {
    // Skip unchanged stretches without testing every line for all four markers.
    if (start < 0) {
      const next = text.indexOf("<<<<<<<", markers.lastIndex);
      if (next < 0) break;
      markers.lastIndex = next;
    }
    const match = markers.exec(text);
    if (!match) break;
    const token = match[0], at = match.index;
    if (start < 0) {
      if (token[0] !== "<") continue;
      start = at;
      width = token.length;
      base = divider = -1;
      continue;
    }
    if (token.length !== width) continue;
    if (token[0] === "|" && base < 0 && divider < 0) {
      base = at;
    } else if (token[0] === "=" && divider < 0) {
      divider = at;
    } else if (token[0] === ">" && divider >= 0) {
      const oursStart = nextLine(text, start);
      const oursEnd = base < 0 ? divider : base;
      const theirsStart = nextLine(text, divider);
      hunks.push({
        ours: text.slice(oursStart, oursEnd),
        theirs: text.slice(theirsStart, at),
        base: base < 0 ? "" : text.slice(nextLine(text, base), divider),
        hasBase: base >= 0,
        start,
        end: nextLine(text, at),
        oursStart,
        oursEnd,
        theirsStart,
        theirsEnd: at,
      });
      start = -1;
    } else {
      // A broken block must never consume the next conflict.
      break;
    }
  }
  return hunks;
}

export function conflictSegments(text: string, hunks = conflictHunks(text)): ConflictSegment[] {
  const segments: ConflictSegment[] = [];
  let cursor = 0;
  hunks.forEach((hunk, index) => {
    if (hunk.start > cursor) {
      segments.push({ kind: "text", start: cursor, end: hunk.start, text: text.slice(cursor, hunk.start) });
    }
    segments.push({ kind: "conflict", index, hunk });
    cursor = hunk.end;
  });
  if (cursor < text.length || segments.length === 0) {
    segments.push({ kind: "text", start: cursor, end: text.length, text: text.slice(cursor) });
  }
  return segments;
}

export function applyConflictChoice(text: string, index: number | ConflictHunk, side: ConflictSide): string {
  const hunk = typeof index === "number" ? conflictHunks(text)[index] : index;
  if (!hunk) return text;
  return text.slice(0, hunk.start) + sideText(hunk, side) + text.slice(hunk.end);
}

export function setConflictSide(text: string, index: number | ConflictHunk, side: "ours" | "theirs", value: string): string {
  const hunk = typeof index === "number" ? conflictHunks(text)[index] : index;
  if (!hunk) return text;
  // visibleBody hides the separator before the next marker. Newlines in
  // the editor belong to the user's text, including the last one.
  const body = value.length === 0 ? "" : value + "\n";
  if (side === "ours") return text.slice(0, hunk.oursStart) + body + text.slice(hunk.oursEnd);
  return text.slice(0, hunk.theirsStart) + body + text.slice(hunk.theirsEnd);
}

export function replaceRange(text: string, start: number, end: number, value: string): string {
  return text.slice(0, start) + value + text.slice(end);
}

export function visibleBody(raw: string): string {
  return raw.endsWith("\n") ? raw.slice(0, -1) : raw;
}

function sideText(hunk: ConflictHunk, side: ConflictSide): string {
  if (side === "none") return "";
  if (side === "ours") return hunk.ours;
  if (side === "theirs") return hunk.theirs;
  if (!hunk.ours) return hunk.theirs;
  if (!hunk.theirs) return hunk.ours;
  const gap = hunk.ours.endsWith("\n") ? "" : "\n";
  return `${hunk.ours}${gap}${hunk.theirs}`;
}
