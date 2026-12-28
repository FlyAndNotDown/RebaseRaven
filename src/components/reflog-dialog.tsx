import { t, useTranslation } from "@/i18n";
import { memo, useCallback, useMemo, useState } from "react";
import { useHeadScope } from "@/state/use-head-scope";
import { useReadRequest } from "@/state/use-read-request";
import { ArrowDownToLineIcon, EllipsisIcon, FileDiffIcon, GitBranchIcon, HistoryIcon, ListChecksIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { CreateBranchDialog } from "@/components/create-ref-dialogs";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format";
import { errorMessage, gitApi } from "@/lib/git";
import { useGitPick, type ResetMode } from "@/state/git-context";
import type { ReflogEntry } from "@/types/git";

export function ReflogDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(40rem,calc(100vh-4rem))] flex-col gap-3 overflow-hidden sm:max-w-4xl">
        {/* Mounted per open so the list is read fresh each time. */}
        <ReflogList onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

function splitMessage(message: string) {
  const colon = message.indexOf(": ");
  if (colon <= 0) return { action: "", detail: message };
  return { action: message.slice(0, colon), detail: message.slice(colon + 2) };
}

function ReflogList({ onClose }: { onClose: () => void }) {
  useTranslation();
  const { activeTabId, snapshot, resetCommit, checkoutDetached, selectCommit } = useGitPick([
    "activeTabId",
    "snapshot",
    "resetCommit",
    "checkoutDetached",
    "selectCommit",
  ]);
  const scope = useHeadScope(activeTabId, snapshot);
  const { branch } = scope;
  const load = useMemo(() => {
    const { repoPath } = scope;
    return repoPath ? () => gitApi.headReflog(repoPath) : null;
  }, [scope]);
  const { result } = useReadRequest(load);
  const entries = result?.status === "ready" ? result.value : null;
  const error = result?.status === "error"
    ? errorMessage(result.error).trim() || t("git.ui.reflogFailed") : null;
  const [branchFrom, setBranchFrom] = useState<ReflogEntry | null>(null);
  const [hardReset, setHardReset] = useState<ReflogEntry | null>(null);
  if (!entries && branchFrom) setBranchFrom(null);
  if (!entries && hardReset) setHardReset(null);

  const actOnEntry = useCallback((entry: ReflogEntry, action: EntryAction) => {
    if (action === "create") return setBranchFrom(entry);
    if (action === "hard") return setHardReset(entry);
    onClose();
    if (action === "history") void selectCommit(entry.id);
    else if (action === "checkout") void checkoutDetached(entry.id);
    else void resetCommit(entry.id, action, scope);
  }, [checkoutDetached, onClose, resetCommit, scope, selectCommit]);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("git.ui.reflog")}</DialogTitle>
        <DialogDescription>{t("git.ui.recover_work_from_recent_head_positions")}</DialogDescription>
      </DialogHeader>
      <ScrollArea className="min-h-0 flex-1 rounded-md border">
        <div className="sticky top-0 z-10 flex h-8 items-center gap-3 border-b bg-popover px-3 text-[11px] text-muted-foreground">
          <span className="w-24 shrink-0">{t("git.ui.ref")}</span>
          <span className="w-16 shrink-0">{t("git.ui.commit")}</span>
          <span className="min-w-0 flex-1">{t("git.ui.description")}</span>
          <span className="w-20 shrink-0 text-right">{t("git.ui.when")}</span>
          <span className="size-6 shrink-0" />
        </div>
        {error ? <p role="alert" className="p-4 text-sm text-destructive">{error}</p> : null}
        {!error && entries === null ? <p role="status" className="p-4 text-sm text-muted-foreground">{t("git.ui.loading")}</p> : null}
        {entries?.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t("git.ui.the_reflog_is_empty")}</p> : null}
        {entries?.map(entry => (
          <ReflogRow key={entry.selector} entry={entry} branch={branch} onAction={actOnEntry} />
        ))}
      </ScrollArea>
      <CreateBranchDialog
        open={branchFrom !== null}
        onOpenChange={(open) => !open && setBranchFrom(null)}
        commit={branchFrom ? { id: branchFrom.id, shortId: branchFrom.shortId, summary: branchFrom.summary } : null}
      />
      <Dialog open={hardReset !== null} onOpenChange={(open) => !open && setHardReset(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("git.dynamic.hardResetTitle", { branch })}</DialogTitle>
            <DialogDescription>
              {t("git.dynamic.hardResetDescription", { branch, target: hardReset?.shortId })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHardReset(null)}>{t("git.ui.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                const entry = hardReset;
                setHardReset(null);
                if (!entry) return;
                onClose();
                void resetCommit(entry.id, "hard", scope);
              }}
            >{t("git.ui.reset")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

type EntryAction = "history" | "create" | "checkout" | Extract<ResetMode, "soft" | "mixed" | "hard">;

const ReflogRow = memo(function ReflogRow({ entry, branch, onAction }: {
  entry: ReflogEntry;
  branch: string | null;
  onAction: (entry: ReflogEntry, action: EntryAction) => void;
}) {
  const { t } = useTranslation();
  const { action, detail } = splitMessage(entry.message);
  const title = [entry.message, entry.summary].filter(Boolean).join("\n");
  return (
    <div className="flex h-8 items-center gap-3 border-b px-3 last:border-b-0 hover:bg-muted/50">
      <span className="w-24 shrink-0 truncate font-mono text-[11px] text-muted-foreground">{entry.selector}</span>
      <span className="w-16 shrink-0 font-mono text-[11px]">{entry.shortId}</span>
      <HoverTip label={title}>
        <div className="min-w-0 flex-1 truncate text-sm">
          {action ? <span className="mr-1.5 font-medium">{action}</span> : null}
          <span className="text-muted-foreground">{detail}</span>
        </div>
      </HoverTip>
      <HoverTip label={formatAbsoluteTime(entry.timestamp)}>
        <span className="w-20 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
          {formatRelativeTime(entry.timestamp)}
        </span>
      </HoverTip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={t("git.dynamic.reflogActions", { ref: entry.selector })}>
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <EntryActions branch={branch} choose={action => onAction(entry, action)} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
});

function EntryActions({ branch, choose }: { branch: string | null; choose: (action: EntryAction) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuItem onClick={() => choose("history")}><HistoryIcon />{t("git.ui.show_in_history")}</DropdownMenuItem>
      <DropdownMenuItem onClick={() => choose("create")}><GitBranchIcon />{t("git.ui.create_branch_here")}</DropdownMenuItem>
      <DropdownMenuItem onClick={() => choose("checkout")}><ArrowDownToLineIcon />{t("git.ui.check_out_without_a_branch")}</DropdownMenuItem>
      {branch ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><RotateCcwIcon />{t("git.dynamic.resetHere", { branch })}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onClick={() => choose("soft")}><ListChecksIcon />{t("git.ui.soft_keep_changes_staged")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => choose("mixed")}><FileDiffIcon />{t("git.ui.mixed_keep_changes_unstaged")}</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => choose("hard")}><Trash2Icon />{t("git.ui.hard_discard_changes")}</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </>
      ) : null}
    </>
  );
}
