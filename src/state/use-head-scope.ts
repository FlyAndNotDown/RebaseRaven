import { useMemo } from "react";
import type { ReviewedHead, WorkspaceSnapshot } from "@/types/git";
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

export function reviewedHead(
  scope: HeadScope,
  activeTabId: string,
  snapshot: WorkspaceSnapshot | null | undefined,
): ReviewedHead | null {
  const { tabId, repoPath, branch, headId } = scope;
  if (!branch || !headId || !snapshot || tabId !== activeTabId || repoPath !== snapshot.repo.path) return null;
  if (branch !== checkedOutBranch(snapshot) || headId !== snapshot.repo.headId) return null;
  return { branch, headId };
}
