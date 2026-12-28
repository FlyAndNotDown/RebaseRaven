import { CommitMessage } from "@/components/commit-message";
import { t, useTranslation } from "@/i18n";
import { useCallback } from "react";
import { ArrowLeftRightIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { AuthorAvatar } from "@/components/author-avatar";
import { CommitFilesSkeleton, FileRowsSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { CommitFileList } from "@/components/commit-file-list";
import { formatAbsoluteTime } from "@/lib/format";
import { useGitPick } from "@/state/git-context";

export function CommitFiles() {
  useTranslation();
  const {
    historyDiffError,
    commitDetails,
    historySelection,
    selectCommitFile,
    comparison,
    swapComparison,
    closeComparison,
    selectCompareFile,
    closeCommit,
    openInEditor,
    revealRepoFile,
  } = useGitPick([
    "historyDiffError",
    "commitDetails",
    "historySelection",
    "selectCommitFile",
    "comparison",
    "swapComparison",
    "closeComparison",
    "selectCompareFile",
    "closeCommit",
    "openInEditor",
    "revealRepoFile",
  ]);
  const selectedPath = comparison ? comparison.path : historySelection?.path;
  const onSelect = useCallback(
    (path: string) => {
      if (!commitDetails) return;
      void selectCommitFile(commitDetails.commit.id, path);
    },
    [commitDetails, selectCommitFile],
  );
  if (comparison) {
    return (
      <div className="absolute inset-0 flex min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{t("git-files.compare")}</div>
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <HoverTip label={comparison.base.rev}>
                <span className="min-w-0 truncate font-mono">{comparison.base.label}</span>
              </HoverTip>
              <HoverTip label={t("git-files.swapSides")}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("git-files.swapSides")}
                  type="button"
                  className="flex size-5 shrink-0 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                  onClick={swapComparison}
                >
                  <ArrowLeftRightIcon className="size-3.5" />
                </Button>
              </HoverTip>
              <HoverTip label={comparison.head.rev}>
                <span className="min-w-0 truncate font-mono">{comparison.head.label}</span>
              </HoverTip>
            </div>
          </div>
          <HoverTip label={t("git-files.closeCompare")}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("git-files.closeComparison")}
              type="button"
              className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={closeComparison}
            >
              <XIcon className="size-3.5" />
            </Button>
          </HoverTip>
        </div>
        {comparison.files === null ? (
          historyDiffError != null ? null : <FileRowsSkeleton className="border-t" />
        ) : comparison.files.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center border-t p-4 text-sm text-muted-foreground">
            {t("git-files.noDifferences")}
          </div>
        ) : (
          <CommitFileList onOpenEditor={openInEditor} onReveal={revealRepoFile} className="border-t" files={comparison.files} selectedPath={selectedPath} onSelect={selectCompareFile} />
        )}
      </div>
    );
  }
  if (!commitDetails) {
    return (
      historySelection ? (
        historyDiffError != null ? null : <CommitFilesSkeleton />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-sm text-muted-foreground">
          {t("git-files.selectCommitFiles")}
        </div>
      )
    );
  }
  const commit = commitDetails.commit;

  async function copyText(value: string, success: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(success);
    } catch {
      toast.error(t("git-files.copyError"));
    }
  }

  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <CommitMessage key={commit.id} message={commitDetails.message} actions={<>
          <HoverTip label={t("git-files.close")}>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={t("git-files.close")} onClick={closeCommit}>
              <XIcon />
            </Button>
          </HoverTip>
      </>} metadata={
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <HoverTip label={t("git-files.copyAuthor")}>
          <button
            type="button"
            className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-muted hover:text-foreground"
            onClick={() => void copyText(commit.authorName, t("git-files.copiedAuthor"))}
          >
            <AuthorAvatar
              name={commit.authorName}
              email={commit.authorEmail}
            />
            <span className="truncate">{commit.authorName}</span>
          </button>
          </HoverTip>
          <HoverTip label={t("git-files.copyTime")}>
          <button
            type="button"
            className="truncate rounded-md px-1 py-0.5 tabular-nums hover:bg-muted hover:text-foreground"
            onClick={() => void copyText(formatAbsoluteTime(commit.timestamp), t("git-files.copiedTime"))}
          >
            {formatAbsoluteTime(commit.timestamp)}
          </button>
          </HoverTip>
          <HoverTip label={t("git-files.copyHash")}>
          <button
            type="button"
            className="rounded-md px-1 py-0.5 font-mono hover:bg-muted hover:text-foreground"
            onClick={() => void copyText(commit.id, t("git-files.copiedHash"))}
          >
            {commit.shortId}
          </button>
          </HoverTip>
        </div>
      } />
      <CommitFileList onOpenEditor={openInEditor} onReveal={revealRepoFile} className="border-t" files={commitDetails.files} selectedPath={selectedPath} onSelect={onSelect} />
    </div>
  );
}
