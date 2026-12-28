export interface TextMatch {
  id: number;
  line: number;
  start: number;
  end: number;
}

/** Half-open match id ranges per line, plus one UTF-16 start offset per match. */
export interface TextIndex {
  rows: Uint32Array;
  offsets: Uint32Array;
  width: number;
  length: number;
}

export interface SearchJob { lines: string[]; query: string; matchCase: boolean }

export function indexText({ lines, query, matchCase }: SearchJob): TextIndex {
  const rows = new Uint32Array(lines.length + 1);
  let offsets = new Uint32Array(64);
  const width = query.length;
  let length = 0;
  if (!query) return { rows, offsets, width, length };
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "gu" : "giu");
  lines.forEach((text, line) => {
    // A literal match has a fixed width. Read the end from the global
    // expression without materializing a match array for every occurrence.
    while (pattern.test(text)) {
      if (length === offsets.length) {
        const larger = new Uint32Array(offsets.length * 2);
        larger.set(offsets);
        offsets = larger;
      }
      offsets[length++] = pattern.lastIndex - width;
    }
    rows[line + 1] = length;
  });
  return { rows, offsets, width, length };
}

export function matchAt(index: TextIndex, id: number): TextMatch | undefined {
  if (id < 0 || id >= index.length) return;
  let lo = 0, hi = index.rows.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (index.rows[mid] <= id) lo = mid;
    else hi = mid;
  }
  return readMatch(index, id, lo);
}

function readMatch({ offsets, width }: TextIndex, id: number, line: number): TextMatch {
  const start = offsets[id];
  return { id, line, start, end: start + width };
}

/** Always mount the navigation target, even before the viewport scrolls to it. */
export function lineMatches(index: TextIndex, line: number, active?: TextMatch, start = 0, end = Infinity) {
  let lo = index.rows[line], hi = index.rows[line + 1];
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (index.offsets[mid] + index.width <= start) lo = mid + 1;
    else hi = mid;
  }
  const result: TextMatch[] = [];
  if (active?.line === line && active.id < lo) result.push(active);
  for (; lo < index.rows[line + 1] && index.offsets[lo] < end; lo++) {
    result.push(readMatch(index, lo, line));
  }
  if (active?.line === line && active.id >= lo) result.push(active);
  return result;
}

/** Search marks can cross syntax tokens and character-change spans. */
export function searchSpans<T extends { text: string }>(spans: T[], matches: TextMatch[]) {
  const result: (T & { match: number | null })[] = [];
  let offset = 0;
  let next = 0;
  for (const span of spans) {
    const end = offset + span.text.length;
    let cursor = offset;
    while (cursor < end) {
      while (next < matches.length && matches[next].end <= cursor) next += 1;
      const match = matches[next];
      const inside = match && match.start <= cursor;
      const stop = inside ? Math.min(end, match.end) : Math.min(end, match?.start ?? end);
      result.push({ ...span, text: span.text.slice(cursor - offset, stop - offset), match: inside ? match.id : null });
      cursor = stop;
    }
    offset = end;
  }
  return result;
}
