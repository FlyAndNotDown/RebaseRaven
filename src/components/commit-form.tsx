import { useMemo, useRef, useState } from "react";
import { ArrowUpFromLineIcon, ChevronDownIcon, FilePenLineIcon, Maximize2Icon, Minimize2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { HoverTip } from "@/components/ui/tooltip";
import { t, useTranslation } from "@/i18n";
import { createExclusiveAction } from "@/lib/async-scope";
import { isComposingKey } from "@/lib/shortcuts";
import { resolveCommitEditor } from "@/state/commit-editor";
import { useGitPick } from "@/state/git-context";
import type { WorkspaceSnapshot } from "@/types/git";

const CONTINUE_LABEL: Record<string, string> = {
  merge: "git.ui.continue_merge",
  rebase: "git.ui.continue_rebase",
  "cherry-pick": "git.ui.continue_cherry_pick",
  revert: "git.ui.continue_revert",
};

function headCommitMessage(snapshot: WorkspaceSnapshot) {
  const head = snapshot.headCommit;
  if (!head) return "";
  return head.body ? `${head.summary}\n\n${head.body}` : head.summary;
}

// Subscribe to keystrokes here so editing a message leaves the file list alone.
export function CommitForm() {
  useTranslation();
  const {
    activeTabId, snapshot, commitDraft, commitEditor, setCommitEditor, commit, commitAndPush, operationContinue,
  } = useGitPick([
    "activeTabId", "snapshot", "commitDraft", "commitEditor", "setCommitEditor",
    "commit", "commitAndPush", "operationContinue",
  ]);
  const operation = snapshot?.repo.operation ?? null;
  const editor = resolveCommitEditor({ snapshot, commitDraft, commitEditor });
  const { text: message, amend, preparedMessage } = editor;
  const [submission] = useState(createExclusiveAction);
  const [committing, setCommitting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const expandLabel = t(expanded ? "git.ui.collapseMessage" : "git.ui.expandMessage");
  const unstaged = snapshot?.status.unstaged;
  const conflicted = useMemo(() => unstaged?.some(file => file.kind === "conflicted"), [unstaged]);
  const canAmend = Boolean(snapshot?.headCommit) && !operation;
  const stagedCount = snapshot?.status.staged.length ?? 0;
  const canCommit = !committing && (operation
    ? !conflicted
    : message.trim().length > 0 && (amend ? canAmend : stagedCount > 0));
  const canCommitAndPush = !operation && canCommit && Boolean(snapshot?.repo.currentBranch && snapshot.remotes.length);
  const primaryLabel = operation
    ? t(CONTINUE_LABEL[operation.kind] ?? "git.ui.continue")
    : amend
      ? t("git.ui.amend")
      : stagedCount ? t("git.dynamic.commitFiles", { count: stagedCount }) : t("git.ui.commit");

  function submitCommit(push = false) {
    if (push ? !canCommitAndPush : !canCommit) return;
    void submission.run(async () => {
      setCommitting(true);
      try {
        if (operation) {
          const edited = message.trim() && message.trim() !== preparedMessage.trim() ? message : undefined;
          await operationContinue(edited);
        } else {
          await (push ? commitAndPush : commit)(message, amend);
        }
      } finally {
        setCommitting(false);
      }
    });
  }

  function toggleAmend(next: boolean) {
    setCommitEditor(activeTabId, {
      ...editor,
      amend: next,
      text: next && snapshot && !message.trim() ? headCommitMessage(snapshot) : message,
    });
  }

  return (
    <form
      className="shrink-0 border-t p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submitCommit();
      }}
    >
      <Textarea
        ref={field}
        aria-label={t("git.ui.commit_message")}
        value={message}
        onChange={(event) => setCommitEditor(activeTabId, { ...editor, text: event.target.value })}
        placeholder={t("git.ui.commit_message")}
        className={expanded
          ? "h-[42vh] resize-none overflow-y-auto"
          : "max-h-[calc(6lh+1.125rem)] min-h-20 resize-none overflow-y-auto"}
        onKeyDown={(event) => {
          if (isComposingKey(event.nativeEvent)) return;
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            submitCommit();
          }
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <HoverTip label={expandLabel}>
          <Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground"
            aria-label={expandLabel} aria-expanded={expanded}
            onClick={() => { setExpanded(!expanded); field.current?.focus({ preventScroll: true }); }}>
            {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
        </HoverTip>
        <div className="inline-flex overflow-hidden rounded-lg">
          <HoverTip label={operation && conflicted ? t("git.ui.resolve_every_conflict_first") : undefined}>
            <span className="inline-flex">
              <Button type="submit" disabled={!canCommit} className="rounded-none">
                {primaryLabel}
              </Button>
            </span>
          </HoverTip>
          {operation ? null : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  disabled={committing}
                  aria-label={t("git.ui.commit_options")}
                  className="rounded-none border-l border-primary-foreground/20 px-1.5"
                >
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-max">
                <DropdownMenuItem
                  className="whitespace-nowrap"
                  disabled={!canCommitAndPush}
                  onClick={() => submitCommit(true)}
                ><ArrowUpFromLineIcon />{t(amend ? "git.ui.amend_and_push" : "git.ui.commit_and_push")}</DropdownMenuItem>
                <DropdownMenuCheckboxItem
                  checked={amend}
                  disabled={!canAmend}
                  className="whitespace-nowrap"
                  onCheckedChange={(checked) => toggleAmend(checked === true)}
                ><FilePenLineIcon />{t("git.ui.amend_last_commit")}</DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </form>
  );
}
