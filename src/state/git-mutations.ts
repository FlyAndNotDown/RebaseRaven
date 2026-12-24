import { joinRoot } from "@/lib/file-search";
import { reportError } from "./repository-error";
import { useMemo, type RefObject } from "react";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import type { StatusSnapshot, WorkspaceSnapshot } from "@/types/git";
import { commitEditorSubmission } from "./commit-editor";
import type { GitActions } from "./git-context";
import type { RepoSession } from "./session";

export type GitMutation = (
  label: string,
  action: (repoPath: string, activityId: string) => Promise<WorkspaceSnapshot | StatusSnapshot>,
  success?: string,
  options?: { cancellable?: boolean; tabId?: string; onActivity?: (id: string) => void; paths?: string[] },
) => Promise<boolean>;

type Mutations = Pick<GitActions,
  | "stage" | "unstage" | "applyLines" | "ignorePaths" | "resolveConflict" | "saveConflict" | "runMergetool"
  | "createTag" | "deleteRemoteTag" | "pushTag" | "setRemoteUrl" | "setRemotePushUrls"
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
    saveConflict: (path, text) => run(t("operations.saving_resolution"),
      repo => gitApi.saveConflict(repo, path, text), t("operations.conflict_resolved")),
    runMergetool: path => run(t("operations.waiting_for_the_merge_tool", { value: path }), repo => gitApi.runMergetool(repo, path)),
    createTag: (name, message, target) => run(t("operations.creating_tag", { value: name }),
      repo => gitApi.createTag(repo, name, message, target), t("operations.created_tag", { value: name })),
    deleteRemoteTag: (remote, name) => run(t("operations.deleting_tag_from", { value: name, value2: remote }),
      (repo, id) => gitApi.deleteRemoteTag(repo, remote, name, id),
      t("operations.deleted_tag_from", { value: name, value2: remote }), { cancellable: true }),
    pushTag: (remote, name) => run(t("operations.pushing_tag", { value: name }),
      (repo, id) => gitApi.pushTag(repo, remote, name, id), t("operations.pushed_tag", { value: name }), { cancellable: true }),
    setRemoteUrl: (name, url) => run(t("git.remote.updating", { name }),
      repo => gitApi.setRemoteUrl(repo, name, url), t("git.remote.updated", { name })),
    setRemotePushUrls: (name, urls, fingerprint) => run(t("git.remote.updatingPush", { name }),
      repo => gitApi.setRemotePushUrls(repo, name, urls, fingerprint), t("git.remote.pushUpdated", { name })),
    stashSave: (message, untracked, paths) => run(t("operations.saving_stash"),
      repo => gitApi.stashSave(repo, message, untracked, paths), t("operations.saved_stash")),
    async stashApply(id) {
      await run(t("operations.applying_stash"), repo => gitApi.stashApply(repo, id), t("operations.applied_stash"));
    },
    async stashPop(id) {
      await run(t("operations.popping_stash"), repo => gitApi.stashPop(repo, id), t("operations.popped_stash"));
    },
    async stashDrop(id) {
      await run(t("operations.dropping_stash"), repo => gitApi.stashDrop(repo, id), t("operations.dropped_stash"));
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
  | "revertCommit" | "cherryPickCommit" | "rebaseOnto" | "rebaseInteractive" | "mergeRef"
  | "rebaseContinue" | "rebaseSkip" | "rebaseAbort" | "operationContinue" | "operationAbort"
>;

export function useGitReplay(
  active: RefObject<string>,
  sessions: RefObject<Record<string, RepoSession>>,
  run: GitMutation,
  refresh: (tabId: string) => Promise<void>,
  clearEditor: (tabId: string, submission: ReturnType<typeof commitEditorSubmission>) => void,
) {
  return useMemo<Replay>(() => {
    // A failed replay may leave conflicts. Refresh the original tab even if focus moved.
    async function replay(label: string, action: Parameters<GitMutation>[1], success: string, tabId = active.current) {
      const ok = await run(label, action, success, { tabId });
      if (!ok) await refresh(tabId);
      return ok;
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
      revertCommit: (oid, tab) => replay(t("operations.reverting", { value: oid.slice(0, 7) }),
        repo => gitApi.revertCommit(repo, oid), t("operations.reverted_commit"), tab),
      cherryPickCommit: (oid, tab) => replay(t("operations.cherry_picking", { value: oid.slice(0, 7) }),
        repo => gitApi.cherryPickCommit(repo, oid), t("operations.cherry_picked_commit"), tab),
      mergeRef: (onto, value) => replay(t("operations.merging", { value }),
        repo => gitApi.mergeRef(repo, onto), t("operations.merged", { value })),
      rebaseOnto: (onto, value, upstream) => replay(t("operations.rebasing_onto", { value }),
        repo => gitApi.rebaseOnto(repo, onto, upstream), t("operations.rebased_onto", { value })),
      rebaseInteractive: (onto, steps) => replay(t("operations.rebasing_commits"),
        repo => gitApi.rebaseInteractive(repo, onto, steps), t("operations.rebased_commits")),
      rebaseSkip: () => replay(t("operations.skipping_commit"), repo => gitApi.rebaseSkip(repo), t("operations.skipped_commit")),
      rebaseContinue: () => resume(true),
      operationContinue: message => resume(false, message),
      rebaseAbort: () => run(t("operations.aborting_rebase"), repo => gitApi.rebaseAbort(repo), t("operations.rebase_aborted")),
      operationAbort: () => run(t("operations.aborting"), repo => gitApi.operationAbort(repo), t("operations.aborted")),
    };
  }, [active, sessions, run, refresh, clearEditor]);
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
