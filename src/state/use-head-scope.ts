import { useMemo } from "react";
import type { ReviewedHead, WorkspaceSnapshot } from "@/types/git";
import { checkedOutBranch } from "./session";

/** A status refresh can leave the reviewed HEAD intact. Changing tabs, paths,
 * branches or tips invalidates any confirmation opened for the previous HEAD. */
export function useHeadScope(tabId: string, snapshot: WorkspaceSnapshot | null) {
  const repoPath = snapshot?.repo.path;
  const branch = checkedOutBranch(snapshot);
  const headId = snapshot?.repo.headId;
  return useMemo(() => ({ tabId, repoPath, branch, headId }), [tabId, repoPath, branch, headId]);
}

export type HeadScope = ReturnType<typeof useHeadScope>;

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
