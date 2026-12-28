// Compare whole stretches at a time. Once a prefix or suffix is known to
// match, skip it in later comparisons, including on very long lines.
export function commonTextLength(a: string, b: string, from: "start" | "end", maximum = Infinity) {
  const suffix = from === "end";
  let limit = Math.min(a.length, b.length, maximum);
  let matched = 0;
  while (limit - matched > 64) {
    const middle = Math.ceil((matched + limit) / 2);
    const equal = suffix
      ? a.slice(a.length - middle, a.length - matched) === b.slice(b.length - middle, b.length - matched)
      : a.slice(matched, middle) === b.slice(matched, middle);
    if (equal) matched = middle;
    else limit = middle - 1;
  }
  // Short lines and the last few code units need no substring allocations.
  const aEnd = a.length - 1;
  const bEnd = b.length - 1;
  while (matched < limit && a.charCodeAt(suffix ? aEnd - matched : matched) === b.charCodeAt(suffix ? bEnd - matched : matched)) {
    matched++;
  }
  return matched;
}

function splitsPair(text: string, offset: number) {
  return offset > 0 && (text.codePointAt(offset - 1) ?? 0) > 0xffff;
}

/** Non-overlapping shared edges, measured in UTF-16 units on whole code points. */
export function commonTextEdges(before: string, after: string) {
  let start = commonTextLength(before, after, "start");
  if (splitsPair(before, start) || splitsPair(after, start)) start--;
  const remaining = Math.min(before.length, after.length) - start;
  let suffix = commonTextLength(before, after, "end", remaining);
  if (splitsPair(before, before.length - suffix) || splitsPair(after, after.length - suffix)) suffix--;
  return { start, suffix };
}
