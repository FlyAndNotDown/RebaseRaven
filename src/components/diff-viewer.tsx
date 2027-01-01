import { t, useTranslation } from "@/i18n";
import { memo, useMemo } from "react";
import { CornerDownLeftIcon, HistoryIcon, InfoIcon, PilcrowIcon, XIcon } from "lucide-react";
import { DiffSearchBar, DiffSearchScope, useDiffSearch } from "@/components/diff-search";
import { DiffCode, type DiffLineActions } from "@/components/diff-code";
import { ConflictEditor } from "@/components/conflict-editor";
import { ImageDiff, isImagePath } from "@/components/image-diff";
import { DiffReadError } from "@/components/diff-read-error";
import { DiffSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { DiffToolbar } from "@/components/diff-toolbar";
import { FileStatusIcon } from "@/components/file-status-icon";
import { PathLabel } from "@/components/path-label";
import { useWorkspaceSelect } from "@/state/workspace-context";
import { useGitPick, useGitSelect } from "@/state/git-context";
import type { FileDiff } from "@/types/diff";
import type { FileSource } from "@/types/git";

export type { DiffLineActions } from "@/components/diff-code";
export type DiffSource = "changes" | "history" | "stash";

/** File kinds whose diff lines can be staged one by one. */
const LINE_KINDS = new Set(["modified", "added", "untracked"]);

const paneKeys = {
  changes: ["changeSelection", "changeDiff", "changeDiffError"],
  history: ["historySelection", "historyDiff", "historyDiffError", "commitDetails", "comparison"],
  stash: ["stashSelection", "stashDiff", "stashDiffError", "stashDetails"],
} as const;

export function DiffViewer({ source }: { source: DiffSource }) {
  useTranslation();
  const { applyLines, retryRevision, selectChange, closeFile, setView } =
    useGitPick(["applyLines", "retryRevision", "selectChange", "closeFile", "setView"]);
  const {
    changeSelection, changeDiff, changeDiffError,
    historySelection, historyDiff, historyDiffError, commitDetails, comparison,
    stashSelection, stashDiff, stashDiffError, stashDetails,
  } = useGitPick(paneKeys[source]);
  const ignoreWhitespace = useGitSelect(state => state.prefs.diffIgnoreWhitespace);
  const repoPath = useGitSelect(state => state.snapshot?.repo.path ?? "");
  const rebasing = useGitSelect(state => source === "changes" && state.snapshot?.repo.operation?.kind === "rebase");
  const empty = useGitSelect(state => source === "changes" && !!state.snapshot &&
    !state.snapshot.status.staged.length && !state.snapshot.status.unstaged.length);
  const operation = useGitSelect(state => source === "changes" && !!state.snapshot?.repo.operation);
  const hasHistory = useGitSelect(state => source === "changes" && !!state.snapshot?.repo.headId);
  const comparing = source === "history" && comparison != null;
  const selection = comparing
    ? comparison.path
      ? { type: "commit" as const, id: comparison.head.rev, path: comparison.path }
      : null
    : source === "changes"
      ? changeSelection
      : source === "stash"
        ? stashSelection
        : historySelection;
  const diff = source === "changes" ? changeDiff : source === "stash" ? stashDiff : historyDiff;
  const title = selection?.path ?? t("git-files.diff");
  const changePath = changeSelection?.path;
  const changeStaged = changeSelection?.staged ?? false;
  const files = useGitSelect(state =>
    changePath ? state.snapshot?.status[changeStaged ? "staged" : "unstaged"] : null);
  const selectedFiles = source === "changes" ? files : source === "stash" ? stashDetails?.files
    : comparing ? comparison.files : commitDetails?.files;
  const selectedPath = selection?.path;
  const selectedKind = useMemo(() => selectedFiles?.find(file => file.path === selectedPath)?.kind, [selectedFiles, selectedPath]);
  const changeKind = source === "changes" ? selectedKind : undefined;
  const conflicted = changeKind === "conflicted";
  const fingerprint = changeDiff?.fingerprint;
  const lineActions = useMemo<DiffLineActions | undefined>(() => {
    // A whitespace-blind diff cannot be turned back into a patch that applies.
    if (!fingerprint || ignoreWhitespace || !changePath || !changeKind || !LINE_KINDS.has(changeKind)) return undefined;
    return {
      staged: changeStaged,
      allowDiscard: !changeStaged && changeKind !== "untracked",
      onApply: (action, lines) => applyLines(changePath, changeStaged, action, lines, fingerprint),
    };
  }, [applyLines, changeKind, changePath, changeStaged, fingerprint, ignoreWhitespace]);
  const textual = Boolean(diff && !diff.binary && !conflicted);
  let fileSource: FileSource | null = null;
  if (diff && selection) {
    if (selection.type === "change") {
      fileSource = { kind: "workdir", path: selection.path, staged: selection.staged };
    } else if (comparing && comparison.path) {
      fileSource = {
        kind: "compare",
        base: comparison.base.rev,
        head: comparison.head.rev,
        path: comparison.path,
        oldPath: diff.oldPath,
      };
    } else if (selection.type === "stash" && selection.path) {
      fileSource = { kind: "stash", oid: selection.id, path: selection.path };
    } else if (selection.type === "commit" && selection.path) {
      fileSource = { kind: "commit", oid: selection.id, path: selection.path, oldPath: diff.oldPath };
    }
  }
  const imageSource = diff?.binary && isImagePath(diff.path) ? fileSource : null;

  const readError = source === "changes" ? changeDiffError : source === "history" ? historyDiffError : stashDiffError;
  if (readError != null && !conflicted && (selection || comparing)) {
    return <DiffReadError message={readError} retry={() => {
      if (source !== "changes") void retryRevision(source);
      else if (changeSelection) void selectChange(changeSelection.path, changeSelection.staged);
    }} />;
  }

  if (source === "stash") {
    if (!stashSelection) return null;
    if (!stashDetails || stashDetails.id !== stashSelection.id) {
      return <DiffSkeleton fill label={t("git-files.loadingFiles")} />;
    }
    if (!stashSelection.path) {
      return (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground">
          {stashDetails.files.length === 0 ? t("git-files.emptyStash") : t("git-files.selectDiff")}
        </div>
      );
    }
  } else if (comparing && comparison.files === null) {
    return <DiffSkeleton fill label={t("git-files.loadingFiles")} />;
  } else if (comparing && !comparison.path) {
    return (
      <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
        {comparison.files?.length ? t("git-files.selectDiff") : t("git-files.noDifferences")}
      </div>
    );
  } else if (!selection || (selection.type === "commit" && !selection.path)) {
    const loadingFiles =
      selection?.type === "commit" &&
      (!commitDetails || commitDetails.commit.id !== selection.id);
    if (loadingFiles) return <DiffSkeleton fill label={t("git-files.loadingFiles")} />;
    if (source === "history" && !selection) return null;
    if (empty && operation) return null;
    if (empty) {
      return <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <p role="status">{t("git.ui.working_tree_is_clean")}</p>
        {hasHistory && <Button size="sm" variant="outline" onClick={() => setView("history")}>
          <HistoryIcon />{t("git.ui.viewHistory")}
        </Button>}
      </div>;
    }
    return (
      <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
        {source === "history" && !commitDetails?.files.length ? t("git-files.noDifferences") : t("git-files.selectDiff")}
      </div>
    );
  }

  if (!selection) return null;

  return (
    <DiffSearchScope lines={diff} enabled={textual} className="absolute inset-0">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b px-3">
        <div className="flex min-w-0 items-center gap-2">
          <FileStatusIcon status={selectedKind} withTip />
          <div className="min-w-0">
            <PathLabel path={title} className="text-sm" />
            {diff?.oldPath ? (
              <div className="truncate text-[11px] text-muted-foreground">
                {t(selectedKind === "copied" ? "git-files.copiedFrom" : "git-files.renamedFrom", { path: diff.oldPath })}
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {selection.type === "change" ? (
            <span className="mr-1 hidden text-[11px] text-muted-foreground @[24rem]/diff:inline">
              {selection.staged ? t("git-files.staged") : t("git-files.unstaged")}
            </span>
          ) : null}
          <DiffToolbar textual={textual} source={fileSource && repoPath ? {kind: "git", repoPath, source: fileSource} : null} line={diff?.lines.find(item => item.newLineno)?.newLineno ?? null} allowExternalDiff={!conflicted} />
          <HoverTip label={t("git-files.close")}>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t("git-files.close")}
              onClick={() => closeFile(source)}
            >
              <XIcon />
            </Button>
          </HoverTip>
        </div>
      </div>
      {textual ? <DiffSearchBar /> : null}
      {conflicted && selection.type === "change" ? (
        <ConflictEditor
          key={`${repoPath}:${selection.path}`}
          repoPath={repoPath}
          path={selection.path}
          rebasing={rebasing}
        />
      ) : imageSource ? (
        <ImageDiff repoPath={repoPath} source={imageSource} refreshIdentity={diff} />
      ) : diff?.binary ? (
        <p className="p-4 text-sm text-muted-foreground">{t("git-files.binaryFile")}</p>
      ) : !diff ? (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <DiffSkeleton fill />
        </div>
      ) : (
        <DiffLines
          key={`${source}:${title}`}
          diff={diff}
          lineActions={source === "changes" ? lineActions : undefined}
        />
      )}
    </DiffSearchScope>
  );
}

export const DiffLines = memo(function DiffLines({ diff, lineActions, split }: {
  diff: FileDiff;
  lineActions?: DiffLineActions;
  split?: boolean;
}) {
  const preferredSplit = useWorkspaceSelect((state) => state.prefs.diffSplit);
  const ignoreWhitespace = useWorkspaceSelect(state => state.prefs.diffIgnoreWhitespace);
  const preview = useDiffSearch()?.preview;
  const visible = preview?.diff ?? diff;
  useTranslation();
  return <>
    {diff.truncated && (
      <div role="status" className="flex shrink-0 items-center gap-1.5 border-b bg-muted/25 px-3 py-1.5 text-xs text-muted-foreground">
        <InfoIcon className="size-3.5 shrink-0" />{t("git-files.truncated")}
      </div>
    )}
    {preview?.direction && (
      <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-muted/25 px-3 py-1 text-xs text-muted-foreground">
        <CornerDownLeftIcon className="size-3.5" />
        <span>{t("git-files.endings")} <span className="font-mono">{preview.direction}</span></span>
        <Button type="button" size="xs" variant="ghost" className="ml-auto" onClick={preview.toggle}>
          {t(preview.hidden ? "git-files.restoreEndings" : "git-files.hideEndings")}
        </Button>
      </div>
    )}
    {visible.lines.length > 0 ? (
      <DiffCode diff={visible} lineActions={preview?.hidden ? undefined : lineActions} split={split ?? preferredSplit} />
    ) : !diff.truncated && (
      <div role="status" className="flex flex-1 flex-col items-center justify-center gap-1.5 p-4 text-center text-sm text-muted-foreground">
        {t(preview?.hidden ? "git-files.onlyEndings" : "git-files.noTextDiff")}
        {ignoreWhitespace && <span className="flex items-center gap-1 text-xs"><PilcrowIcon className="size-3" />{t("git-files.whitespaceHidden")}</span>}
      </div>
    )}
  </>;
});
