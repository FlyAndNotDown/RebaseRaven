import { joinRoot } from "@/lib/file-search";
import { reportError } from "./repository-error";
import { useMemo, type RefObject } from "react";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import { errorCode } from "@/lib/native-error";
import type { ReviewedHead, StatusSnapshot, WorkspaceSnapshot } from "@/types/git";
import { commitEditorSubmission } from "./commit-editor";
import { replayCommitBatch } from "./repository-actions";
import { reviewedCheckout, reviewedHead, type HeadScope } from "./use-head-scope";
import type { GitActions } from "./git-context";
import type { RepoSession } from "./session";

export type GitMutation = (
  label: string,
  action: (repoPath: string, activityId: string) => Promise<WorkspaceSnapshot | StatusSnapshot>,
  success?: string,
  options?: { cancellable?: boolean; tabId?: string; onActivity?: (id: string) => void; paths?: string[] },
) => Promise<boolean>;

export function reviewedWrite<T>(write: Promise<T>, message = "operations.selected_changes_changed") {
  return write.catch((error: unknown) => {
    if (errorCode(error) === "staleReview") throw new Error(t(message));
    throw error;
  });
}

type Mutations = Pick<GitActions,
  | "stage" | "unstage" | "applyLines" | "ignorePaths" | "resolveConflict" | "saveConflict" | "runMergetool"
  | "createTag" | "pushTag" | "setRemoteUrl" | "setRemotePushUrls"
  | "stashSave" | "stashApply" | "stashPop" | "stashDrop"
>;

/** Commands that need no session changes beyond the snapshot returned to the caller. */
export function useGitMutations(run: GitMutation): Mutations {
  return useMemo<Mutations>(() => ({
    async stage(paths) {
      await run(t("operations.staging_files"), path => gitApi.stagePaths(path, paths), undefined, { paths });
    },
    async unstage(paths) {
      await run(t("operations.unstaging_files"), path => gitApi.unstagePaths(path, paths), undefined, { paths });
    },
    applyLines(path, staged, action, lines, fingerprint) {
      const value = t("operations.lineCount", { count: lines.length });
      const label = action === "stage" ? t("operations.staging", { value })
        : action === "unstage" ? t("operations.unstaging", { value }) : t("operations.discarding", { value });
      return run(label, repo => gitApi.applyLines(repo, path, staged, action, lines, fingerprint),
        action === "discard" ? t("operations.discarded", { value }) : undefined, { paths: [path] });
    },
    ignorePaths: patterns => run(t("operations.updating_gitignore"), repo => gitApi.ignorePatterns(repo, patterns),
      patterns.length === 1 ? t("operations.ignored", { value: patterns[0] }) : t("operations.ignoredPatterns", { count: patterns.length })),
    resolveConflict: (path, side) => run(t("operations.resolving_conflict"),
      repo => gitApi.resolveConflict(repo, path, side), t("operations.conflict_resolved")),
    saveConflict: (path, text, fingerprint) => run(t("operations.saving_resolution"),
      repo => reviewedWrite(gitApi.saveConflict(repo, path, text, fingerprint), "git-files.conflictChanged"),
      t("operations.conflict_resolved")),
    runMergetool: path => run(t("operations.waiting_for_the_merge_tool", { value: path }), repo => gitApi.runMergetool(repo, path)),
    createTag: (name, message, target) => run(t("operations.creating_tag", { value: name }),
      repo => gitApi.createTag(repo, name, message, target), t("operations.created_tag", { value: name })),
    pushTag: (remote, name) => run(t("operations.pushing_tag", { value: name }),
      (repo, id) => gitApi.pushTag(repo, remote, name, id), t("operations.pushed_tag", { value: name }), { cancellable: true }),
    setRemoteUrl: (name, url) => run(t("git.remote.updating", { name }),
      repo => gitApi.setRemoteUrl(repo, name, url), t("git.remote.updated", { name })),
    setRemotePushUrls: (name, urls, fingerprint) => run(t("git.remote.updatingPush", { name }),
      repo => gitApi.setRemotePushUrls(repo, name, urls, fingerprint), t("git.remote.pushUpdated", { name })),
    stashSave: (message, untracked, expected) => run(t("operations.saving_stash"),
      repo => reviewedWrite(gitApi.stashSave(repo, message, untracked, expected)), t("operations.saved_stash")),
    async stashApply(entryId) {
      await run(t("operations.applying_stash"), repo => gitApi.stashApply(repo, entryId), t("operations.applied_stash"));
    },
    async stashPop(entryId) {
      await run(t("operations.popping_stash"), repo => gitApi.stashPop(repo, entryId), t("operations.popped_stash"));
    },
    async stashDrop(entryId) {
      await run(t("operations.dropping_stash"), repo => gitApi.stashDrop(repo, entryId), t("operations.dropped_stash"));
    },
  }), [run]);
}

const OPERATION_FINISHED: Record<string, string> = {
  get merge() { return t("operations.merge_finished"); },
  get rebase() { return t("operations.rebase_finished"); },
  get "cherry-pick"() { return t("operations.cherry_pick_finished"); },
  get revert() { return t("operations.revert_finished"); },
};

type Replay = Pick<GitActions,
  | "replayCommits" | "rebaseOnto" | "rebaseInteractive" | "mergeRef"
  | "rebaseContinue" | "rebaseSkip" | "rebaseAbort" | "operationContinue" | "operationAbort"
>;

export function useGitReplay(
  active: RefObject<string>,
  sessions: RefObject<Record<string, RepoSession>>,
  run: GitMutation,
  runWithRecovery: GitMutation,
  clearEditor: (tabId: string, submission: ReturnType<typeof commitEditorSubmission>) => void,
) {
  return useMemo<Replay>(() => {
    function replay(label: string, action: Parameters<GitMutation>[1], success: string, tabId = active.current) {
      return runWithRecovery(label, action, success, { tabId });
    }

    function integrate(
      scope: HeadScope,
      label: string,
      action: (repo: string, expected: ReviewedHead) => Promise<WorkspaceSnapshot>,
      success: string,
    ) {
      return replay(label, async repo => {
        const expected = reviewedHead(scope, scope.tabId, sessions.current[scope.tabId]?.snapshot);
        if (!expected) throw new Error(t("operations.checkout_changed"));
        return reviewedWrite(action(repo, expected), "operations.checkout_changed");
      }, success, scope.tabId);
    }

    async function resume(rebase: boolean, message?: string) {
      const tabId = active.current;
      const session = sessions.current[tabId];
      const submission = commitEditorSubmission(session, message);
      const kind = session?.snapshot?.repo.operation?.kind;
      const ok = rebase
        ? await replay(t("operations.continuing_rebase"), repo => gitApi.rebaseContinue(repo), t("operations.rebase_finished"), tabId)
        : await replay(kind ? t("operations.continuing_2", { value: kind }) : t("operations.continuing"),
          repo => gitApi.operationContinue(repo, message), (kind && OPERATION_FINISHED[kind]) || t("operations.operation_finished"), tabId);
      if (ok) clearEditor(tabId, submission);
      return ok;
    }

    return {
      replayCommits(action, commits, scope) {
        const revert = action === "revert";
        let target: HeadScope | null = scope;
        return replayCommitBatch(scope.tabId, commits, (oid, tabId) => replay(
          t(revert ? "operations.reverting" : "operations.cherry_picking", { value: oid.slice(0, 7) }),
          async repo => {
            const expected = target && reviewedCheckout(target, tabId, sessions.current[tabId]?.snapshot);
            if (!expected) throw new Error(t("operations.checkout_changed"));
            const result = await reviewedWrite(gitApi.replayCommit(repo, oid, action, expected), "operations.checkout_changed");
            // Only the tip may advance between steps, and only by one commit
            // extending the checkout that was verified for the last step.
            const head = result.headCommit;
            target = head && head.id === result.repo.headId && (head.parents[0] ?? null) === expected.headId
              ? { ...scope, headId: head.id } : null;
            return result;
          },
          t(revert ? "operations.reverted_commit" : "operations.cherry_picked_commit"),
          tabId,
        ));
      },
      mergeRef: (onto, value, scope) => integrate(scope, t("operations.merging", { value }),
        (repo, expected) => gitApi.mergeRef(repo, onto, expected), t("operations.merged", { value })),
      rebaseOnto: (onto, value, upstream, scope) => integrate(scope, t("operations.rebasing_onto", { value }),
        (repo, expected) => gitApi.rebaseOnto(repo, onto, upstream, expected), t("operations.rebased_onto", { value })),
      rebaseInteractive: (onto, steps, scope) => integrate(scope, t("operations.rebasing_commits"),
        (repo, expected) => gitApi.rebaseInteractive(repo, onto, steps, expected), t("operations.rebased_commits")),
      rebaseSkip: () => replay(t("operations.skipping_commit"), repo => gitApi.rebaseSkip(repo), t("operations.skipped_commit")),
      rebaseContinue: () => resume(true),
      operationContinue: message => resume(false, message),
      rebaseAbort: () => run(t("operations.aborting_rebase"), repo => gitApi.rebaseAbort(repo), t("operations.rebase_aborted")),
      operationAbort: () => run(t("operations.aborting"), repo => gitApi.operationAbort(repo), t("operations.aborted")),
    };
  }, [active, sessions, run, runWithRecovery, clearEditor]);
}

export function createGitFileActions(activeRepoPath: () => string | null): Pick<GitActions,
  "openRepoFile" | "revealRepoFile" | "openInEditor" | "openDifftool"
> {
  async function run(path: string | undefined, open: (target: string) => Promise<unknown>) {
    const root = activeRepoPath();
    if (!root) return;
    try {
      await open(path ? joinRoot(root, path) : root);
    } catch (error) {
      reportError(error);
    }
  }
  return {
    openRepoFile: path => run(path, target => gitApi.openInFileManager(target)),
    revealRepoFile: path => run(path, target => gitApi.revealInFileManager(target)),
    openInEditor: (path, line) => run(path, target => gitApi.openInEditor(target, line)),
    openDifftool: source => run(undefined, root => gitApi.openDifftool(root, source)),
  };
}
