import type { P4StreamOption } from "@/types/p4";

export function matchingStreams(streams: P4StreamOption[] | null, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matches: P4StreamOption[] = [];
  for (const item of streams ?? []) {
    if (!needle || item.path.toLowerCase().includes(needle)) matches.push(item);
    if (matches.length === limit) break;
  }
  return matches;
}

const NAME_LIMIT = 80;

/** Keep a complete user or client name selectable even after 80 partial hits.
 * Prefer the server spelling that exactly matches the case the user entered. */
export function matchingNames(options: string[], query: string, pinned?: string) {
  const typed = query.trim();
  const needle = typed.toLowerCase();
  const shown: string[] = [];
  let exact: string | undefined;
  for (const option of options) {
    if (needle) {
      const folded = option.toLowerCase();
      if (folded === needle && (!exact || option === typed)) exact = option;
      if (!folded.includes(needle)) continue;
    }
    if (option !== pinned && shown.length < NAME_LIMIT) shown.push(option);
    if (shown.length === NAME_LIMIT && (!needle || exact === typed)) break;
  }
  if (exact && exact !== pinned && !shown.includes(exact)) shown[NAME_LIMIT - 1] = exact;
  return { shown, canUseTyped: Boolean(needle && !exact) };
}
