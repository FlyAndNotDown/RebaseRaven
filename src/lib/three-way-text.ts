import { diffArrays } from "diff";
import { commonTextLength } from "./conflict-text";
export { hasConflictMarkers } from "./conflict-text";

interface Edit { start: number; end: number; lines: string[]; side: "ours" | "theirs" }
const normalize = (text: string) => text.replace(/\r\n/g, "\n");

function lines(text: string): string[] {
  if (!text.includes("\n")) return text ? [text] : [];
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// The diff starts by matching equal lines. Skip that shared prefix before
// allocating three arrays, keeping the entire first changed line in the diff.
function sharedLineOffset(base: string, yours: string, theirs: string) {
  if (!base.includes("\n")) return 0;
  const local = commonTextLength(base, yours, "start", theirs.length);
  const shared = commonTextLength(base, theirs, "start", local);
  return shared ? base.lastIndexOf("\n", shared - 1) + 1 : 0;
}

function edits(base: string[], next: string[], side: Edit["side"]): Edit[] {
  const changes = diffArrays(base, next, { timeout: 250 });
  if (!changes) return [{ start: 0, end: base.length, lines: next, side }];
  const result: Edit[] = [];
  let position = 0;
  let pending: Edit | null = null;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      if (pending) result.push(pending);
      pending = null;
      position += change.value.length;
    } else {
      pending ??= { start: position, end: position, lines: [], side };
      if (change.added) pending.lines = pending.lines.concat(change.value);
      else { position += change.value.length; pending.end = position; }
    }
  }
  if (pending) result.push(pending);
  return result.flatMap((edit) => {
    // Equal-length substitutions can be reviewed line by line. This keeps a
    // neighboring local edit outside a conflict on a different line.
    if (edit.end - edit.start === edit.lines.length && edit.lines.length > 1) {
      return edit.lines.map((line, index) => ({ start: edit.start + index, end: edit.start + index + 1, lines: [line], side }));
    }
    return [edit];
  });
}

function overlaps(a: Edit, b: Edit): boolean {
  if (a.start === a.end) return b.start <= a.start && a.start <= b.end;
  if (b.start === b.end) return a.start <= b.start && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

function apply(base: string[], start: number, end: number, changes: Edit[]): string {
  const result: string[] = [];
  let position = start;
  for (const change of changes) {
    result.push(base.slice(position, change.start).join(""), change.lines.join(""));
    position = change.end;
  }
  result.push(base.slice(position, end).join(""));
  return result.join("");
}

/** Merge independent edits; ambiguous edits stay explicit and editable as diff3 conflicts. */
export function threeWayText(baseText: string, yoursText: string, theirsText: string): string {
  const base = normalize(baseText), yours = normalize(yoursText), theirs = normalize(theirsText);
  if (yours === theirs || theirs === base) return yours;
  if (yours === base) return theirs;
  const offset = sharedLineOffset(base, yours, theirs);
  const original = lines(base.slice(offset));
  const pending = [...edits(original, lines(yours.slice(offset)), "ours"), ...edits(original, lines(theirs.slice(offset)), "theirs")]
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const result: string[] = [base.slice(0, offset)];
  let cursor = 0, index = 0;
  while (index < pending.length) {
    const first = pending[index++];
    const start = first.start;
    result.push(original.slice(cursor, start).join(""));
    if (index === pending.length || !overlaps(first, pending[index])) {
      result.push(first.lines.join(""));
      cursor = first.end;
      continue;
    }
    const ours = first.side === "ours" ? [first] : [];
    const incoming = first.side === "theirs" ? [first] : [];
    let edge = first;
    do {
      const edit = pending[index++];
      (edit.side === "ours" ? ours : incoming).push(edit);
      // Starts are sorted. On a tie retain the later edit so an insertion
      // at the right edge can connect the substitution that follows it.
      if (edit.end >= edge.end) edge = edit;
    } while (index < pending.length && overlaps(edge, pending[index]));
    const end = edge.end;
    const a = apply(original, start, end, ours), b = apply(original, start, end, incoming), common = original.slice(start, end).join("");
    if (!ours.length || a === common) result.push(b);
    else if (!incoming.length || b === common || a === b) result.push(a);
    else {
      const body = (text: string) => !text || text.endsWith("\n") ? text : `${text}\n`;
      result.push(`<<<<<<< Yours\n${body(a)}||||||| Base\n${body(common)}=======\n${body(b)}>>>>>>> Theirs\n`);
    }
    cursor = end;
  }
  result.push(original.slice(cursor).join(""));
  return result.join("");
}
