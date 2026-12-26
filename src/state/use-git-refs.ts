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
import type { RefDeletionOwner } from "@/lib/branch-deletion";
import type { WorkspaceSnapshot } from "@/types/git";
import { keepRemoteBranches, sameRevs } from "@/state/snapshot-compare";

interface RefOptions extends GitSessionAccess {
  runMutation: GitMutation;
  loadComparison: ReturnType<typeof useGitRevisionDetails>["loadComparison"];
  history: ReturnType<typeof useGitHistory>;
}

export function useGitRefs({ operations, sessionsRef, patchSession, runMutation, history, loadComparison }: RefOptions) {
  const { activeTabIdRef, tabsRef } = useWorkspacePick(["activeTabIdRef", "tabsRef"]);
  const { runActivity } = useActivityActions();
  const { ensureBranches, invalidateHistory, refetchStaleHistory, setHistoryRevs, setHistoryExpanded } = history;

  const targetRepo = useCallback((owner?: RefDeletionOwner) => {
    const tabId = owner?.tabId ?? activeTabIdRef.current;
    const tab = tabsRef.current.find(item => item.id === tabId);
    if (tab?.kind !== "repo" || tab.vcs !== "git" || !tab.path) return null;
    if (owner && !sameRepoPath(tab.path, owner.repoPath)) return null;
    return { tabId, repoPath: tab.path };
  }, [activeTabIdRef, tabsRef]);

  // The native write can finish after the same path has been reopened. Only
  // the session that initiated it may update the current views and saved refs.
  const changeRef = useCallback(async (
    label: string,
    action: Parameters<GitMutation>[1],
    success: string,
    apply: (tabId: string, previous: WorkspaceSnapshot | null, ownsSession: () => boolean) => void | Promise<void>,
    owner?: RefDeletionOwner,
  ) => {
    const target = targetRepo(owner);
    if (!target) return false;
    const { tabId } = target;
    const ownsSession = operations.owner(tabId);
    const previous = sessionsRef.current[tabId]?.snapshot ?? null;
    const ok = await runMutation(label, action, success, { tabId });
    if (!ok || !ownsSession()) return false;
    await apply(tabId, previous, ownsSession);
    return true;
  }, [operations, runMutation, sessionsRef, targetRepo]);

  const clearSelection = useCallback((tabId: string) => {
    operations.invalidateRead(tabId, "change");
    patchSession(tabId, { changeSelection: null, changeDiff: null, changeDiffError: null });
  }, [operations, patchSession]);

  const resetHistory = useCallback((tabId: string) => {
    patchSession(tabId, { commitsLoaded: false, commitsHasMore: true });
    refetchStaleHistory(tabId);
  }, [patchSession, refetchStaleHistory]);

  const checkoutDetached = useCallback((oid: string) => changeRef(
    t("operations.checking_out", { value: oid.slice(0, 7) }),
    repoPath => gitApi.checkoutDetached(repoPath, oid),
    t("operations.checked_out_without_a_branch", { value: oid.slice(0, 7) }),
    clearSelection,
  ), [changeRef, clearSelection]);

  const checkoutBranch = useCallback(async (fullRef: string) => {
    const name = fullRef.replace(/^refs\/(heads|tags|remotes)\//, "");
    await changeRef(
      t("operations.checking_out", { value: name }),
      repoPath => gitApi.checkoutBranch(repoPath, fullRef),
      t("operations.checked_out", { value: name }),
      tabId => {
        clearSelection(tabId);
        resetHistory(tabId);
      },
    );
  }, [changeRef, clearSelection, resetHistory]);

  const createBranch = useCallback((name: string, switchTo: boolean, start?: string) => changeRef(
    switchTo ? t("operations.creating_and_checking_out", { value: name }) : t("operations.creating", { value: name }),
    repoPath => gitApi.createBranch(repoPath, name, switchTo, start),
    switchTo ? t("operations.created_and_checked_out", { value: name }) : t("operations.created", { value: name }),
    tabId => {
      if (switchTo) clearSelection(tabId);
      resetHistory(tabId);
    },
  ), [changeRef, clearSelection, resetHistory]);

  const renameBranch = useCallback((name: string, newName: string) => changeRef(
    t("git.branch.renaming", { name }),
    repoPath => gitApi.renameBranch(repoPath, name, newName),
    t("git.branch.renamed", { name: newName }),
    async (tabId, previous) => {
      const revs = historyRefs(sessionsRef.current[tabId]?.historyRevs ?? [], previous?.branches);
      const ref = "refs/heads/" + name;
      if (revs.includes(ref)) {
        setHistoryRevs(revs.map(rev => rev === ref ? "refs/heads/" + newName : rev), tabId);
      } else {
        resetHistory(tabId);
      }
      await ensureBranches(true, tabId);
    },
  ), [changeRef, ensureBranches, resetHistory, sessionsRef, setHistoryRevs]);

  const setBranchUpstream = useCallback((name: string, upstream: string | null) => changeRef(
    t("git.branch.settingUpstream", { name }),
    repoPath => gitApi.setBranchUpstream(repoPath, name, upstream),
    t("git.branch.upstreamUpdated", { name }),
    async tabId => {
      resetHistory(tabId);
      await ensureBranches(true, tabId);
    },
  ), [changeRef, ensureBranches, resetHistory]);

  const deleteTag = useCallback((name: string, remotes: readonly string[] = [], owner?: RefDeletionOwner) => changeRef(
    t("operations.deleting_tag", { value: name }),
    repoPath => gitApi.deleteTag(repoPath, name),
    t("operations.deleted_tag", { value: name }),
    async (tabId, previous, ownsSession) => {
      const revs = historyRefs(sessionsRef.current[tabId]?.historyRevs ?? [], previous?.branches);
      const ref = "refs/tags/" + name;
      if (revs.includes(ref)) setHistoryRevs(revs.filter(rev => rev !== ref), tabId);
      else resetHistory(tabId);
      // Each push keeps its own progress and cancellation, but none may be
      // redirected to the currently active tab or a reopened repository.
      for (const remote of new Set(remotes)) {
        if (!ownsSession()) break;
        await runMutation(
          t("operations.deleting_tag_from", { value: name, value2: remote }),
          (path, id) => gitApi.deleteRemoteTag(path, remote, name, id),
          t("operations.deleted_tag_from", { value: name, value2: remote }),
          { cancellable: true, tabId },
        );
      }
    },
    owner,
  ), [changeRef, resetHistory, runMutation, sessionsRef, setHistoryRevs]);

  const deleteBranch = useCallback(
    async (fullRef: string, force = false, owner?: RefDeletionOwner) => {
      const target = targetRepo(owner);
      if (!target) return false;
      const { tabId, repoPath } = target;
      return operations.write<boolean | "unmerged">(tabId, false, async (ownsSession) => {
        const current = sessionsRef.current[tabId];
        const wasRemote = fullRef.startsWith("refs/remotes/");
        const name = fullRef.replace(/^refs\/(heads|remotes)\//, "");
        try {
          const result = await runActivity(
            t("operations.deleting", { value: name }),
            current?.snapshot?.repo.name,
            async activityId => ownsSession() ? gitApi.deleteBranch(repoPath, fullRef, activityId, force) : null,
            wasRemote,
            tabId,
          );
          // A true result also authorizes the next branch in the reviewed batch.
          if (!result || !ownsSession()) return false;
          const snapshot = keepRemoteBranches(current?.snapshot, result);
          patchSession(tabId, { snapshot });
          const next = sessionsRef.current[tabId];
          const revs = historyRefs(next?.historyRevs ?? [], current?.snapshot?.branches);
          if (revs.includes(fullRef)) {
            setHistoryRevs(revs.filter(rev => rev !== fullRef), tabId);
          } else {
            invalidateHistory(tabId, next?.view === "history");
          }
          if (wasRemote) await ensureBranches(true, tabId);
          if (!ownsSession()) return false;
          toast.success(t("operations.deleted", { value: name }));
          return true;
        } catch (error) {
          if (!ownsSession()) return false;
          const message = errorMessage(error);
          if (!wasRemote && !force && /not fully merged/i.test(message)) return "unmerged";
          if (isCancelled(error)) toast.info(t("operations.cancelled_deleting", { value: name }));
          else reportError(error);
          return false;
        }
      });
    },
    [ensureBranches, invalidateHistory, operations, patchSession, runActivity, sessionsRef, setHistoryRevs, targetRepo],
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
      resetHistory(tabId);
      await ensureBranches(true, tabId);
      // A fetch can outlive the dialog, a tab switch, or newer folder choices.
      if (ownsSession()) {
        const expanded = sessionsRef.current[tabId]?.historyExpanded ?? DEFAULT_HISTORY_EXPANDED;
        setHistoryExpanded([...expanded, "section:remotes", `remote:${name}`], tabId);
      }
      return true;
    },
    [activeTabIdRef, ensureBranches, operations, resetHistory, runMutation, sessionsRef, setHistoryExpanded],
  );

  const renameRemote = useCallback((name: string, newName: string) => changeRef(
    t("git.remote.renaming", { name }),
    path => gitApi.renameRemote(path, name, newName),
    t("git.remote.renamed", { name: newName }),
    async (tabId, previous) => {
      const current = sessionsRef.current[tabId];
      if (!current) return;
      const next = renamedRemoteViews(
        historyRefs(current.historyRevs, previous?.branches),
        current.historyExpanded ?? DEFAULT_HISTORY_EXPANDED,
        name, newName,
        previous?.branches.remote.map(branch => branch.name) ?? [],
        previous?.branches.local.map(branch => branch.name) ?? [],
      );
      if (current.comparison) {
        const { base, head } = current.comparison;
        const renamedBase = { rev: next.renameRef(base.rev), label: next.renameRef(base.label) };
        const renamedHead = { rev: next.renameRef(head.rev), label: next.renameRef(head.label) };
        if (renamedBase.rev !== base.rev || renamedHead.rev !== head.rev) {
          void loadComparison(renamedBase, renamedHead, tabId);
        }
      }
      // A changed filter already fetches the new history page.
      if (sameRevs(current.historyRevs, next.revs)) resetHistory(tabId);
      else setHistoryRevs(next.revs, tabId);
      setHistoryExpanded(next.expanded, tabId);
      await ensureBranches(true, tabId);
    },
  ), [changeRef, ensureBranches, loadComparison, resetHistory, sessionsRef, setHistoryExpanded, setHistoryRevs]);

  const deleteRemote = useCallback((name: string, owner?: RefDeletionOwner) => changeRef(
    t("operations.removing", { value: name }),
    repoPath => gitApi.deleteRemote(repoPath, name),
    t("operations.removed", { value: name }),
    async (tabId, previous) => {
      const branches = previous?.branches;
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
    },
    owner,
  ), [changeRef, ensureBranches, patchSession, sessionsRef, setHistoryExpanded, setHistoryRevs]);

  return {
    checkoutDetached, checkoutBranch, createBranch, renameBranch, setBranchUpstream, deleteTag, deleteBranch,
    addRemote, renameRemote, deleteRemote,
  };
}
