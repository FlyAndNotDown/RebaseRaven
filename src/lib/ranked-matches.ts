/** Keep a short, stable prefix of the best matches without sorting the full list. */
export function rankedMatches<T, M>(
  items: readonly T[],
  limit: number,
  match: (item: T) => M | null,
  compare: (left: M, right: M) => number,
): M[] {
  const matches: M[] = [];
  if (limit <= 0) return matches;
  for (const item of items) {
    const candidate = match(item);
    if (candidate === null) continue;
    if (matches.length === limit && compare(candidate, matches[limit - 1]) >= 0) continue;

    // Insert after equal matches so ties keep the original input order.
    let low = 0;
    let high = matches.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compare(matches[mid], candidate) <= 0) low = mid + 1;
      else high = mid;
    }
    matches.splice(low, 0, candidate);
    if (matches.length > limit) matches.pop();
  }
  return matches;
}
