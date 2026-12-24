import { useWorkspacePick } from "./workspace-context";
import type { useGitWorkspace } from "./use-git-workspace";
import type { useGitRefresh } from "./use-git-refresh";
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
  runMutation: GitMutation;
  refreshAfterReplay: ReturnType<typeof useGitRefresh>["refreshAfterReplay"];
  retargetRepoTab: ReturnType<typeof useGitWorkspace>["retargetRepoTab"];
}

export function useGitWorktreeActions({ runMutation, refreshAfterReplay, retargetRepoTab }: WorktreeOptions) {
  const { activeTabIdRef, tabsRef, refreshRecents } = useWorkspacePick(["activeTabIdRef", "tabsRef", "refreshRecents"]);
  const changeWorktree = useCallback(async (request: WorktreeRequest, preview: WorktreePreview) => {
    const tabId = activeTabIdRef.current;
    const received: { value?: WorktreeChange } = {};
    const ok = await runMutation(t(`git.worktree.${request.kind}Activity`), async repoPath => {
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
    if (!ok) await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, refreshAfterReplay, refreshRecents, retargetRepoTab, runMutation, tabsRef]);

  const changeSubmodule = useCallback(async (change: SubmoduleChange) => {
    const tabId = activeTabIdRef.current;
    const ok = await runMutation(t(`git.submodule.${change.kind}Activity`), (repoPath, activityId) => {
      switch (change.kind) {
        case "add": return gitApi.addSubmodule(repoPath, change.request, change.fingerprint, activityId);
        case "edit": return gitApi.editSubmodule(repoPath, change.path, change.url, change.branch, change.fingerprint);
        case "sync": return gitApi.syncSubmodules(repoPath, change.paths, change.recursive);
        case "remove": return gitApi.removeSubmodule(repoPath, change.path, change.mode, change.force, change.fingerprint);
      }
    }, undefined, { tabId, cancellable: change.kind === "add" });
    if (!ok) await refreshAfterReplay(tabId);
    return ok;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const changeSparseCheckout = useCallback(async (expectedPath: string, request: SparseCheckoutRequest, fingerprint: string, allowIgnoredRemoval: boolean, onActivity?: (id: string) => void): Promise<SparseCheckoutUpdate | null> => {
    const tabId = activeTabIdRef.current;
    const received: {value: SparseCheckoutOutcome | null} = {value:null};
    const ok = await runMutation(t("git.sparse.activity"), async (repoPath, activityId) => {
      if (!sameRepoPath(expectedPath, repoPath)) throw new Error(t("git.sparse.ownerChanged"));
      received.value = await gitApi.applySparseCheckout(repoPath, request, fingerprint, allowIgnoredRemoval, activityId);
      return received.value.snapshot;
    }, undefined, { tabId, cancellable: true, onActivity });
    if (!ok) await refreshAfterReplay(tabId);
    return ok && received.value ? {state:received.value.state, report:received.value.report} : null;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  const changeLfs = useCallback(async (expectedPath: string, action: LfsAction, fingerprint: string, onActivity?: (id: string) => void): Promise<LfsUpdate | null> => {
    const tabId = activeTabIdRef.current;
    const received: {value:LfsOutcome | null} = {value:null};
    const ok = await runMutation(t("git.lfs.activity"), async (repoPath, activityId) => {
      if (!sameRepoPath(expectedPath, repoPath)) throw new Error(t("git.lfs.ownerChanged"));
      received.value = await gitApi.lfsAction(repoPath, action, fingerprint, activityId);
      return received.value.snapshot;
    }, undefined, { tabId, cancellable: action.kind !== "untrack", onActivity });
    if (!ok) await refreshAfterReplay(tabId);
    return ok && received.value ? {state:received.value.state, report:received.value.report, locks:received.value.locks} : null;
  }, [activeTabIdRef, refreshAfterReplay, runMutation]);

  return { changeWorktree, changeSubmodule, changeSparseCheckout, changeLfs };
}
