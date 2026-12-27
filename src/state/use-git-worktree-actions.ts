import { reportError } from "./repository-error";
import { useWorkspacePick } from "./workspace-context";
import type { useGitWorkspace } from "./use-git-workspace";
import { type GitMutation } from "./git-mutations";
import { useCallback } from "react";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import type { SparseCheckoutRequest, SparseCheckoutOutcome, SparseCheckoutUpdate } from "@/types/sparse-checkout";
import type { LfsAction, LfsOutcome, LfsUpdate } from "@/types/lfs";
import { sameRepoPath } from "@/lib/format";
import { findRepoTab, repoNameFromPath } from "@/state/session";
import type { SubmoduleChange, WorktreeRequest, WorktreePreview, WorktreeChange } from "@/types/git";

interface WorktreeOptions {
  runWithRecovery: GitMutation;
  retargetRepoTab: ReturnType<typeof useGitWorkspace>["retargetRepoTab"];
}

export function useGitWorktreeActions({ runWithRecovery, retargetRepoTab }: WorktreeOptions) {
  const { activeTabIdRef, tabsRef, refreshRecents } = useWorkspacePick(["activeTabIdRef", "tabsRef", "refreshRecents"]);
  const changeWorktree = useCallback(async (request: WorktreeRequest, preview: WorktreePreview) => {
    const tabId = activeTabIdRef.current;
    const received: { value?: WorktreeChange } = {};
    const ok = await runWithRecovery(t(`git.worktree.${request.kind}Activity`), async repoPath => {
      if (preview.tree && preview.destination && !sameRepoPath(preview.tree.path, preview.destination)) {
        const source = findRepoTab(tabsRef.current, preview.tree.path, "git");
        const destination = findRepoTab(tabsRef.current, preview.destination, "git");
        if (source && destination && source.id !== destination.id) throw new Error(t("git.worktree.duplicateTabs"));
      }
      received.value = await gitApi.changeWorktree(repoPath, request, preview.fingerprint);
      return received.value.snapshot;
    }, undefined, { tabId });
    const result = received.value;
    if (result?.previousPath && result.path && !sameRepoPath(result.previousPath, result.path)) {
      for (const tab of tabsRef.current) {
        if (tab.kind === "repo" && tab.vcs === "git" && sameRepoPath(tab.path, result.previousPath)) {
          retargetRepoTab(tab.id, result.path, repoNameFromPath(result.path), true);
        }
      }
      await refreshRecents();
    }
    return ok;
  }, [activeTabIdRef, refreshRecents, retargetRepoTab, runWithRecovery, tabsRef]);

  const changeSubmodule = useCallback((change: SubmoduleChange) => {
    const tabId = activeTabIdRef.current;
    return runWithRecovery(t(`git.submodule.${change.kind}Activity`), (repoPath, activityId) => {
      switch (change.kind) {
        case "add": return gitApi.addSubmodule(repoPath, change.request, change.fingerprint, activityId);
        case "edit": return gitApi.editSubmodule(repoPath, change.path, change.url, change.branch, change.fingerprint);
        case "sync": return gitApi.syncSubmodules(repoPath, change.paths, change.recursive);
        case "remove": return gitApi.removeSubmodule(repoPath, change.path, change.mode, change.force, change.fingerprint);
      }
    }, undefined, { tabId, cancellable: change.kind === "add" });
  }, [activeTabIdRef, runWithRecovery]);

  const runReviewed = useCallback(async <T extends SparseCheckoutOutcome | LfsOutcome>(
    scope: "sparse" | "lfs",
    expectedPath: string,
    action: (repoPath: string, activityId: string) => Promise<T>,
    cancellable: boolean,
    onActivity?: (id: string) => void,
  ): Promise<T | null> => {
    const tabId = activeTabIdRef.current;
    if (findRepoTab(tabsRef.current, expectedPath, "git")?.id !== tabId) {
      // No command started, so the newly focused repository needs no recovery.
      reportError(new Error(t(`git.${scope}.ownerChanged`)));
      return null;
    }
    let result: T | null = null;
    const ok = await runWithRecovery(t(`git.${scope}.activity`), async (repoPath, activityId) => {
      result = await action(repoPath, activityId);
      return result.snapshot;
    }, undefined, { tabId, cancellable, onActivity });
    return ok ? result : null;
  }, [activeTabIdRef, runWithRecovery, tabsRef]);

  const changeSparseCheckout = useCallback(async (
    expectedPath: string, request: SparseCheckoutRequest, fingerprint: string,
    allowIgnoredRemoval: boolean, onActivity?: (id: string) => void,
  ): Promise<SparseCheckoutUpdate | null> => {
    const result = await runReviewed("sparse", expectedPath,
      (path, id) => gitApi.applySparseCheckout(path, request, fingerprint, allowIgnoredRemoval, id),
      true, onActivity);
    return result && { state: result.state, report: result.report };
  }, [runReviewed]);

  const changeLfs = useCallback(async (
    expectedPath: string, action: LfsAction, fingerprint: string, onActivity?: (id: string) => void,
  ): Promise<LfsUpdate | null> => {
    const result = await runReviewed("lfs", expectedPath,
      (path, id) => gitApi.lfsAction(path, action, fingerprint, id),
      action.kind !== "untrack", onActivity);
    return result && { state: result.state, report: result.report, locks: result.locks };
  }, [runReviewed]);

  return { changeWorktree, changeSubmodule, changeSparseCheckout, changeLfs };
}
