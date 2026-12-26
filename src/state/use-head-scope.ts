import { useCallback, useMemo, useState } from "react";
import type { ReviewedCheckout, ReviewedHead, WorkspaceSnapshot } from "@/types/git";
import { checkedOutBranch } from "./session";

export function captureHead(tabId: string, snapshot: WorkspaceSnapshot | null | undefined) {
  return {
    tabId,
    repoPath: snapshot?.repo.path,
    branch: checkedOutBranch(snapshot),
    headId: snapshot?.repo.headId,
  };
}

export type HeadScope = ReturnType<typeof captureHead>;

/** A status refresh can leave the reviewed HEAD intact. Changing tabs, paths,
 * branches or tips invalidates any confirmation opened for the previous HEAD. */
export function useHeadScope(tabId: string, snapshot: WorkspaceSnapshot | null): HeadScope {
  const { repoPath, branch, headId } = captureHead(tabId, snapshot);
  return useMemo(() => ({ tabId, repoPath, branch, headId }), [tabId, repoPath, branch, headId]);
}

/** Once a checkout changes, returning to the same ref must not reopen a dialog. */
export function useHeadConfirmation<T>(scope: HeadScope | null) {
  const [pending, setPending] = useState<{ scope: HeadScope; target: T } | null>(null);
  const current = pending?.scope === scope ? pending : null;
  if (pending && !current) setPending(null);
  const setTarget = useCallback((target: T | null) => {
    setPending(scope && target !== null ? { scope, target } : null);
  }, [scope]);
  return [current?.target ?? null, setTarget] as const;
}

export function reviewedCheckout(
  scope: HeadScope,
  tabId: string,
  snapshot: WorkspaceSnapshot | null | undefined,
): ReviewedCheckout | null {
  const { repoPath, branch, headId } = scope;
  if (!snapshot || scope.tabId !== tabId || repoPath !== snapshot.repo.path) return null;
  if (branch !== checkedOutBranch(snapshot) || headId !== snapshot.repo.headId) return null;
  return { branch, headId };
}

export function reviewedHead(
  scope: HeadScope,
  activeTabId: string,
  snapshot: WorkspaceSnapshot | null | undefined,
): ReviewedHead | null {
  const expected = reviewedCheckout(scope, activeTabId, snapshot);
  return expected?.branch && expected.headId ? { branch: expected.branch, headId: expected.headId } : null;
}
