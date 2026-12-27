import { useWorkspacePick } from "./workspace-context";
import type { GitMutation } from "./git-mutations";
import { useGitAutoFetch, type AutoFetchOptions } from "./use-git-auto-fetch";
import { useCallback } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import { checkedOutBranch, defaultFetchRemote, primaryRemote, type PublishPrompt } from "@/state/session";
import type { PushOptions } from "@/types/git";

interface RemoteOptions extends AutoFetchOptions {
  runMutation: GitMutation;
  setPublishPrompt: (prompt: PublishPrompt) => void;
  ensureBranches: (force: boolean, tabId: string) => Promise<void>;
  refreshAfterReplay: (tabId: string) => Promise<void>;
}

export function useGitRemotes({
  operations, sessionsRef, activeRepoPath, patchSession, invalidateHistory,
  runMutation, setPublishPrompt, ensureBranches, refreshAfterReplay,
}: RemoteOptions) {
  const { activeTabIdRef, tabsRef, prefsRef } = useWorkspacePick(["activeTabIdRef", "tabsRef", "prefsRef"]);
  const markFetched = useGitAutoFetch({ operations, sessionsRef, activeRepoPath, patchSession, invalidateHistory });
  const runFetch = useCallback(async (
    kind: "fetch" | "pull", tabId: string, label: string, action: Parameters<GitMutation>[1], success: string,
  ) => {
    const repoPath = activeRepoPath();
    const ownsSession = operations.owner(tabId);
    const ok = await runMutation(label, action, success, { cancellable: true, tabId });
    if (!ownsSession()) return;
    if (ok) markFetched(repoPath);
    await ensureBranches(true, tabId);
    if (!ownsSession()) return;
    if (ok) invalidateHistory(tabId, sessionsRef.current[tabId]?.view === "history");
    else if (kind === "pull") await refreshAfterReplay(tabId);
  }, [activeRepoPath, ensureBranches, invalidateHistory, markFetched, operations, refreshAfterReplay, runMutation, sessionsRef]);

  const fetch = useCallback(async (all: boolean, remote?: string) => {
    const tabId = activeTabIdRef.current;
    const named = remote?.trim() || undefined;
    const target = named || defaultFetchRemote(sessionsRef.current[tabId]?.snapshot);
    await runFetch(
      "fetch", tabId,
      all ? t("operations.fetching_all_remotes") : target ? t("operations.fetching_2", { value: target }) : t("operations.fetching"),
      (path, id) => gitApi.fetchRemote(path, id, named, all, { prune: prefsRef.current.fetchPrune }),
      all ? t("operations.fetched_all_remotes") : target ? t("operations.fetched_2", { value: target }) : t("operations.fetched"),
    );
  }, [activeTabIdRef, prefsRef, runFetch, sessionsRef]);

  const fetchRemote = useCallback((remote?: string) => fetch(false, remote), [fetch]);
  const fetchAllRemotes = useCallback(() => fetch(true), [fetch]);

  const pullRemote = useCallback(async (remote?: string, rebase = false) => {
    const tabId = activeTabIdRef.current;
    const snapshot = sessionsRef.current[tabId]?.snapshot;
    const target = remote?.trim() || primaryRemote(snapshot);
    if (!target) {
      toast.error(t("operations.add_a_remote_before_pulling"));
      return;
    }
    await runFetch(
      "pull", tabId,
      rebase ? t("operations.rebasing_onto", { value: target }) : t("operations.pulling_from", { value: target }),
      (path, activityId) => gitApi.pullRemote(path, activityId, target, rebase),
      rebase ? t("operations.rebased_onto", { value: target }) : t("operations.pulled_from", { value: target }),
    );
  }, [activeTabIdRef, runFetch, sessionsRef]);

  const pushRemote = useCallback(
    async (options?: PushOptions, tabId = activeTabIdRef.current) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      const snapshot = sessionsRef.current[tabId]?.snapshot;
      if (tab?.kind !== "repo" || tab.vcs !== "git" || !snapshot) return false;
      const remote = options?.remote?.trim() || primaryRemote(snapshot);
      if (!remote) {
        toast.error(t("operations.add_a_remote_before_pushing"));
        return false;
      }
      const branch = checkedOutBranch(snapshot);
      if (!branch) {
        toast.error(t("operations.cannot_push_while_head_is_detached"));
        return false;
      }
      if (options?.expectedBranch !== undefined && options.expectedBranch !== branch) {
        toast.error(t("git.ui.push_branch_changed"));
        return false;
      }
      if (!snapshot.repo.upstream && !options?.setUpstream) {
        setPublishPrompt({ tabId, name: snapshot.repo.name, branch, remote });
        return false;
      }
      const publishing = Boolean(options?.setUpstream);
      const force = Boolean(options?.force) && !publishing;
      const label = force ? t("operations.force_pushing") : publishing ? t("operations.publishing_to", { value: remote }) : t("operations.pushing_to", { value: remote });
      const success = force ? t("operations.force_pushed") : publishing ? t("operations.published_to", { value: remote }) : t("operations.pushed_to", { value: remote });
      return runMutation(
        label,
        (repoPath, activityId) =>
          gitApi.pushRemote(repoPath, activityId, {
            remote,
            force,
            setUpstream: publishing,
            expectedBranch: branch,
          }),
        success,
        { cancellable: true, tabId },
      );
    },
    [activeTabIdRef, runMutation, sessionsRef, setPublishPrompt, tabsRef],
  );

  return { fetchRemote, fetchAllRemotes, pullRemote, pushRemote };
}
