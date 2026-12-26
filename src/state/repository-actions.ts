import { t } from "@/i18n";
import type { HeadScope } from "./use-head-scope";

/** A notification can outlive its tab, even if the same path is opened again. */
export function repositoryUndoAction(
  scope: HeadScope,
  ownsSession: () => boolean,
  undo: (scope: HeadScope) => Promise<boolean>,
) {
  return { label: t("operations.undo"), onClick: () => { if (ownsSession()) void undo(scope); } };
}

/** The history list supplies selected rows in Git order, descendant first. */
export function comparisonPair<T>(rows: readonly T[]) {
  const [head, base] = rows;
  return { base, head };
}

/** Git date-order keeps children before parents, even when author timestamps tie or move backwards. */
export function orderReplayCommits<T>(commits: readonly T[], operation: "revert" | "cherry-pick"): T[] {
  return operation === "cherry-pick" ? [...commits].reverse() : [...commits];
}

/** A tab switch must not redirect the remaining commits of an ordered batch. */
export async function replayCommitBatch(
  tabId: string,
  commits: readonly { id: string }[],
  replay: (oid: string, tabId: string) => Promise<boolean>,
) {
  for (const commit of commits) {
    if (!await replay(commit.id, tabId)) return false;
  }
  return true;
}
