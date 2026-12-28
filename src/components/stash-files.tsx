import { formatNumber, t, useTranslation } from "@/i18n";
import { useCallback } from "react";
import { LayersArrowDownIcon, LayersArrowUpIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { FileRowsSkeleton } from "@/components/skeletons";
import { CommitFileList } from "@/components/commit-file-list";
import { useGitPick } from "@/state/git-context";

export function StashFiles() {
  useTranslation();
  const { stashDiffError, stashSelection, stashDetails, stashes, selectStashFile, stashApply, stashPop, closeStash, openInEditor, revealRepoFile } = useGitPick([
    "stashDiffError",
    "stashSelection",
    "stashDetails",
    "stashes",
    "selectStashFile",
    "stashApply",
    "stashPop",
    "closeStash",
    "openInEditor",
    "revealRepoFile",
  ]);
  const onSelect = useCallback(
    (path: string) => {
      if (!stashSelection) return;
      void selectStashFile(stashSelection.entryId, path);
    },
    [selectStashFile, stashSelection],
  );

  if (!stashSelection) {
    return (
      <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-muted-foreground">
        {t("git-files.selectStash")}
      </div>
    );
  }

  const ready = stashDetails?.id === stashSelection.id ? stashDetails : null;
  const listed = stashes.find(stash => stash.entryId === stashSelection.entryId);
  const message = listed?.message || ready?.message || t("git-files.noMessage");
  const count = ready?.files.length;
  const reference = `stash@{${stashSelection.index}}`;

  return (
    <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <HoverTip label={message}>
          <span className="min-w-0 flex-1 truncate text-sm">{message}</span>
        </HoverTip>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{reference}</span>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{stashSelection.id.slice(0, 7)}</span>
        {count != null ? (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {t("git-files.fileCount", { count, value: formatNumber(count) })}
          </span>
        ) : null}
        <HoverTip label={t("git-files.apply")}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("git-files.apply")}
            onClick={() => void stashApply(stashSelection.entryId)}
          >
            <LayersArrowDownIcon />
          </Button>
        </HoverTip>
        <HoverTip label={t("git-files.pop")}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("git-files.pop")}
            onClick={() => void stashPop(stashSelection.entryId)}
          >
            <LayersArrowUpIcon />
          </Button>
        </HoverTip>
        <HoverTip label={t("git-files.close")}>
          <Button type="button" size="icon-xs" variant="ghost" aria-label={t("git-files.close")} onClick={closeStash}>
            <XIcon />
          </Button>
        </HoverTip>
      </div>
      {!ready ? (
        stashDiffError != null ? null : <FileRowsSkeleton label={t("git-files.loadingStash")} />
      ) : ready.files.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-sm text-muted-foreground">
          {t("git-files.emptyStash")}
        </div>
      ) : (
        <CommitFileList onOpenEditor={openInEditor} onReveal={revealRepoFile} files={ready.files} selectedPath={stashSelection.path} onSelect={onSelect} />
      )}
    </div>
  );
}
