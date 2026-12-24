import type { useGitRevisionDetails } from "./use-git-revision-details";
import type { GitSessionAccess } from "./repository-operations";
import { useWorkspacePick } from "./workspace-context";
import { type GitMutation } from "./git-mutations";
import type { useGitHistory } from "./use-git-history";
import { reportError } from "./repository-error";
import { useActivityActions } from "./activity-context";
import { useCallback } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { errorMessage, gitApi, historyRefs, isCancelled } from "@/lib/git";
import { sameRepoPath } from "@/lib/format";
import { DEFAULT_HISTORY_EXPANDED, renamedRemoteViews } from "@/lib/remote-refs";
import type { BranchDeletionOwner } from "@/lib/branch-deletion";
import { keepRemoteBranches } from "@/state/snapshot-compare";

interface RefOptions extends GitSessionAccess {
  runMutation: GitMutation;
  loadComparison: ReturnType<typeof useGitRevisionDetails>["loadComparison"];
  history: ReturnType<typeof useGitHistory>;
}

export function useGitRefs({ operations, sessionsRef, patchSession, runMutation, history, loadComparison }: RefOptions) {
  const { activeTabIdRef, tabsRef } = useWorkspacePick(["activeTabIdRef", "tabsRef"]);
  const { runActivity } = useActivityActions();
  const { ensureBranches, invalidateHistory, refetchStaleHistory, setHistoryRevs, setHistoryExpanded } = history;

  const checkoutDetached = useCallback(
    async (oid: string) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(
        t("operations.checking_out", { value: oid.slice(0, 7) }),
        (repoPath) => gitApi.checkoutDetached(repoPath, oid),
        t("operations.checked_out_without_a_branch", { value: oid.slice(0, 7) }),
      );
      if (ok && ownsSession()) {
        patchSession(tabId, { changeSelection: null, changeDiff: null });
      }
      return ok;
    },
    [activeTabIdRef, operations, patchSession, runMutation],
  );

  const checkoutBranch = useCallback(
    async (fullRef: string) => {
      const name = fullRef.replace(/^refs\/(heads|tags|remotes)\//, "");
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const ok = await runMutation(
        t("operations.checking_out", { value: name }),
        (repoPath) => gitApi.checkoutBranch(repoPath, fullRef),
        t("operations.checked_out", { value: name }),
      );
      if (!ok || !ownsSession()) return;
      patchSession(tabId, {
        changeSelection: null,
        changeDiff: null,
        commitsLoaded: false,
        commitsHasMore: true,
      });
      refetchStaleHistory(tabId);
    },
    [activeTabIdRef, operations, patchSession, refetchStaleHistory, runMutation],
  );

  const createBranch = useCallback(
    async (name: string, switchTo: boolean, start?: string) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        switchTo ? t("operations.creating_and_checking_out", { value: name }) : t("operations.creating", { value: name }),
        (repoPath) => gitApi.createBranch(repoPath, name, switchTo, start),
        switchTo ? t("operations.created_and_checked_out", { value: name }) : t("operations.created", { value: name }),
        { tabId },
      );
      if (!ok) return false;
      patchSession(tabId, {
        ...(switchTo
          ? {
              changeSelection: null,
              changeDiff: null,
            }
          : {}),
        commitsLoaded: false,
        commitsHasMore: true,
      });
      refetchStaleHistory(tabId);
      return true;
    },
    [activeTabIdRef, patchSession, refetchStaleHistory, runMutation],
  );

  const renameBranch = useCallback(
    async (name: string, newName: string) => {
      const tabId = activeTabIdRef.current;
      const branches = sessionsRef.current[tabId]?.snapshot?.branches;
      const ok = await runMutation(
        t("git.branch.renaming", { name }),
        (repoPath) => gitApi.renameBranch(repoPath, name, newName),
        t("git.branch.renamed", { name: newName }),
        { tabId },
      );
      if (!ok) return false;
      const current = sessionsRef.current[tabId];
      const revs = historyRefs(current?.historyRevs ?? [], branches);
      const ref = "refs/heads/" + name;
      if (revs.includes(ref)) {
        setHistoryRevs(revs.map(rev => rev === ref ? "refs/heads/" + newName : rev), tabId);
      } else {
        patchSession(tabId, { commitsLoaded: false, commitsHasMore: true });
        refetchStaleHistory(tabId);
      }
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, patchSession, refetchStaleHistory, runMutation, sessionsRef, setHistoryRevs],
  );

  const setBranchUpstream = useCallback(
    async (name: string, upstream: string | null) => {
      const tabId = activeTabIdRef.current;
      const ok = await runMutation(
        t("git.branch.settingUpstream", { name }),
        (repoPath) => gitApi.setBranchUpstream(repoPath, name, upstream),
        t("git.branch.upstreamUpdated", { name }),
        { tabId },
      );
      if (!ok) return false;
      patchSession(tabId, { commitsLoaded: false, commitsHasMore: true });
      refetchStaleHistory(tabId);
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, patchSession, refetchStaleHistory, runMutation],
  );

  const deleteTag = useCallback(
    async (name: string) => {
      const tabId = activeTabIdRef.current;
      const branches = sessionsRef.current[tabId]?.snapshot?.branches;
      const ok = await runMutation(
        t("operations.deleting_tag", { value: name }),
        (repoPath) => gitApi.deleteTag(repoPath, name),
        t("operations.deleted_tag", { value: name }),
        { tabId },
      );
      if (!ok) return false;
      const revs = historyRefs(sessionsRef.current[tabId]?.historyRevs ?? [], branches);
      const ref = "refs/tags/" + name;
      if (revs.includes(ref)) setHistoryRevs(revs.filter(rev => rev !== ref), tabId);
      return true;
    },
    [activeTabIdRef, runMutation, sessionsRef, setHistoryRevs],
  );

  const deleteBranch = useCallback(
    async (fullRef: string, force = false, owner?: BranchDeletionOwner) => {
      const tabId = owner?.tabId ?? activeTabIdRef.current;
      const tab = tabsRef.current.find(item => item.id === tabId);
      const repoPath = tab?.kind === "repo" ? tab.path : null;
      if (!repoPath || (owner && !sameRepoPath(repoPath, owner.repoPath))) return false;
      return operations.write<boolean | "unmerged">(tabId, false, async (ownsSession) => {
        const current = sessionsRef.current[tabId];
        const wasRemote = fullRef.startsWith("refs/remotes/");
        const name = fullRef.replace(/^refs\/(heads|remotes)\//, "");
        try {
          const snapshot = keepRemoteBranches(
            current?.snapshot,
            await runActivity(
              t("operations.deleting", { value: name }),
              current?.snapshot?.repo.name,
              (activityId) => gitApi.deleteBranch(repoPath, fullRef, activityId, force),
              wasRemote,
              tabId,
            ),
          );
          if (!ownsSession()) return true;
          patchSession(tabId, { snapshot });
          const next = sessionsRef.current[tabId];
          const revs = historyRefs(next?.historyRevs ?? [], current?.snapshot?.branches);
          if (revs.includes(fullRef)) {
            setHistoryRevs(revs.filter(rev => rev !== fullRef), tabId);
          } else {
            invalidateHistory(tabId, next?.view === "history");
          }
          if (wasRemote) await ensureBranches(true, tabId);
          toast.success(t("operations.deleted", { value: name }));
          return true;
        } catch (error) {
          const message = errorMessage(error);
          if (!wasRemote && !force && /not fully merged/i.test(message)) return "unmerged";
          if (isCancelled(error)) toast.info(t("operations.cancelled_deleting", { value: name }));
          else reportError(error);
          return false;
        }
      });
    },
    [activeTabIdRef, ensureBranches, invalidateHistory, operations, patchSession, runActivity, sessionsRef, setHistoryRevs, tabsRef],
  );

  const addRemote = useCallback(
    async (name: string, url: string) => {
      const tabId = activeTabIdRef.current;
      const ownsSession = operations.owner(tabId);
      const added = await runMutation(
        t("operations.adding", { value: name }),
        (repoPath) => gitApi.addRemote(repoPath, name, url),
        t("operations.added", { value: name }),
        { tabId },
      );
      if (!added || !ownsSession()) return false;
      await runMutation(
        t("operations.fetching_2", { value: name }),
        (repoPath, activityId) => gitApi.fetchRemote(repoPath, activityId, name),
        undefined,
        { cancellable: true, tabId },
      );
      if (!ownsSession()) return true;
      patchSession(tabId, {
        commitsLoaded: false,
        commitsHasMore: true,
      });
      refetchStaleHistory(tabId);
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, operations, patchSession, refetchStaleHistory, runMutation],
  );

  const renameRemote = useCallback(async (name: string, newName: string) => {
    const tabId = activeTabIdRef.current;
    const previous = sessionsRef.current[tabId]?.snapshot;
    const ok = await runMutation(t("git.remote.renaming", {name}), path => gitApi.renameRemote(path,name,newName), t("git.remote.renamed", {name:newName}), {tabId});
    if (!ok) return false;
    const current = sessionsRef.current[tabId];
    if (current) {
      const next = renamedRemoteViews(historyRefs(current.historyRevs, previous?.branches),current.historyExpanded ?? DEFAULT_HISTORY_EXPANDED,name,newName,previous?.branches.remote.map(branch => branch.name) ?? [],previous?.branches.local.map(branch => branch.name) ?? []);
      if (current.comparison) {
        const comparison = current.comparison;
        const base = {rev:next.renameRef(comparison.base.rev),label:next.renameRef(comparison.base.label)};
        const head = {rev:next.renameRef(comparison.head.rev),label:next.renameRef(comparison.head.label)};
        if (base.rev !== comparison.base.rev || head.rev !== comparison.head.rev) void loadComparison(base,head,tabId);
      }
      setHistoryRevs(next.revs,tabId);
      setHistoryExpanded(next.expanded,tabId);
      patchSession(tabId,{commitsLoaded:false,commitsHasMore:true});
      refetchStaleHistory(tabId);
    }
    await ensureBranches(true,tabId);
    return true;
  }, [activeTabIdRef, ensureBranches, loadComparison, patchSession, refetchStaleHistory, runMutation, sessionsRef, setHistoryExpanded, setHistoryRevs]);

  const deleteRemote = useCallback(
    async (name: string) => {
      const tabId = activeTabIdRef.current;
      const branches = sessionsRef.current[tabId]?.snapshot?.branches;
      const removed = await runMutation(
        t("operations.removing", { value: name }),
        (repoPath) => gitApi.deleteRemote(repoPath, name),
        t("operations.removed", { value: name }),
        { tabId },
      );
      if (!removed) return false;
      const prefix = `${name}/`;
      const snapshot = sessionsRef.current[tabId]?.snapshot;
      if (snapshot) {
        patchSession(tabId, {
          snapshot: {
            ...snapshot,
            remotes: snapshot.remotes.filter((remote) => remote.name !== name),
            branches: {
              ...snapshot.branches,
              remote: snapshot.branches.remote.filter((branch) => !branch.name.startsWith(prefix)),
            },
          },
        });
      }
      const next = sessionsRef.current[tabId];
      const revs = historyRefs(next?.historyRevs ?? [], branches);
      const kept = revs.filter(rev => !rev.startsWith("refs/remotes/" + prefix) && rev !== name && !rev.startsWith(prefix));
      if (kept.length !== revs.length) setHistoryRevs(kept, tabId);
      const expanded = next?.historyExpanded;
      if (expanded) {
        const folder = `remote:${name}`;
        const filtered = expanded.filter((id) => id !== folder && !id.startsWith(`${folder}/`));
        if (filtered.length !== expanded.length) setHistoryExpanded(filtered, tabId);
      }
      await ensureBranches(true, tabId);
      return true;
    },
    [activeTabIdRef, ensureBranches, patchSession, runMutation, sessionsRef, setHistoryExpanded, setHistoryRevs],
  );

  return {
    checkoutDetached, checkoutBranch, createBranch, renameBranch, setBranchUpstream, deleteTag, deleteBranch,
    addRemote, renameRemote, deleteRemote,
  };
}
