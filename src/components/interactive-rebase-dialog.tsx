import { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon, ArrowDownIcon, ArrowUpIcon, CombineIcon, GitCommitHorizontalIcon,
  InfoIcon, PencilLineIcon, RotateCcwIcon, Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChoiceSelect, type ChoiceOption } from "@/components/ui/choice-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { HoverTip } from "@/components/ui/tooltip";
import { useTranslation } from "@/i18n";
import { errorMessage, gitApi } from "@/lib/git";
import { rebasePlanIssue, type RebasePlanStep } from "@/lib/rebase-plan";
import { cn } from "@/lib/utils";
import { useGitPick } from "@/state/git-context";
import { useHeadScope } from "@/state/use-head-scope";
import { useReadRequest } from "@/state/use-read-request";
import type { RebaseAction, RebaseCommit } from "@/types/git";

const ACTIONS: { id: RebaseAction; labelKey: string; icon: typeof GitCommitHorizontalIcon }[] = [
  { id: "pick", labelKey: "git.ui.pick", icon: GitCommitHorizontalIcon },
  { id: "reword", labelKey: "git.ui.reword", icon: PencilLineIcon },
  { id: "squash", labelKey: "git.ui.squash", icon: CombineIcon },
  { id: "fixup", labelKey: "git.ui.fixup", icon: CombineIcon },
  { id: "drop", labelKey: "git.rebasePlan.drop", icon: Trash2Icon },
];

type Onto = { id: string; label: string };
type DialogProps = { onto: Onto | null; onOpenChange: (open: boolean) => void };
type StepEdit = Partial<Pick<RebasePlanStep, "action" | "message">>;
type StepProps = Omit<RebasePlanStep, "message"> & {
  index: number;
  last: boolean;
  selected: boolean;
  issue?: string;
  options: ChoiceOption<RebaseAction>[];
  onSelect: (id: string) => void;
  onEdit: (id: string, patch: StepEdit) => void;
  onMove: (id: string, direction: -1 | 1) => void;
};

// The editor owns the message. Typing in it does not change the row's subject
// or action, and should not rebuild the dropdown for each commit in the plan.
const StepRow = memo(function StepRow({
  id, shortId, summary, action, index, last, selected, issue, options, onSelect, onEdit, onMove,
}: StepProps) {
  const { t } = useTranslation();
  const up = t("git.ui.move_up");
  const down = t("git.ui.move_down");
  return (
    <div
      role="listitem"
      data-rebase-step={id}
      className={cn("flex min-w-0 items-center gap-1 rounded-md py-1 pr-1 pl-2 hover:bg-muted/50", selected && "bg-muted")}
    >
      <span className="w-5 shrink-0 text-center text-[10px] tabular-nums text-muted-foreground">{index + 1}</span>
      <ChoiceSelect
        aria-label={t("git.dynamic.rebaseAction", { id: shortId })}
        value={action}
        onValueChange={value => onEdit(id, { action: value })}
        className="h-7 w-28 shrink-0 border-transparent bg-transparent"
        options={options}
      />
      <button
        type="button"
        aria-pressed={selected}
        className="min-w-0 flex-1 px-1 py-1 text-left"
        title={summary}
        onClick={() => onSelect(id)}
        onKeyDown={event => {
          if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
          event.preventDefault();
          onMove(id, event.key === "ArrowUp" ? -1 : 1);
        }}
      >
        <span className={cn("block truncate text-xs", action === "drop" && "text-muted-foreground line-through")}>
          {summary || t("git.ui.no_message")}
        </span>
        <span className="font-mono text-[10px] text-muted-foreground">{shortId}</span>
      </button>
      {issue ? (
        <HoverTip label={issue}><AlertTriangleIcon className="size-3.5 shrink-0 text-destructive" /></HoverTip>
      ) : null}
      <div className="flex shrink-0 flex-col">
        <HoverTip label={up}>
          <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={up}
            disabled={index === 0} onClick={() => onMove(id, -1)}>
            <ArrowUpIcon className="size-3" />
          </Button>
        </HoverTip>
        <HoverTip label={down}>
          <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={down}
            disabled={last} onClick={() => onMove(id, 1)}>
            <ArrowDownIcon className="size-3" />
          </Button>
        </HoverTip>
      </div>
    </div>
  );
});

function StepMessage({ step, onEdit }: { step: RebasePlanStep; onEdit: StepProps["onEdit"] }) {
  const { t } = useTranslation();
  const editable = step.action === "reword" || step.action === "squash";
  const label = ACTIONS.find(item => item.id === step.action)!.labelKey;
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 p-4">
      <div className="flex shrink-0 items-center gap-2">
        <code className="text-xs text-muted-foreground">{step.shortId}</code>
        <span className="ml-auto text-xs font-medium">{t(label)}</span>
      </div>
      <p className="shrink-0 text-xs leading-5 text-muted-foreground">{t(`git.rebasePlan.${step.action}Hint`)}</p>
      {editable ? (
        <Textarea
          className="min-h-0 flex-1 resize-none font-mono text-xs leading-5 [field-sizing:fixed]"
          aria-label={t(step.action === "reword" ? "git.ui.new_message" : "git.ui.squash_message")}
          value={step.message}
          onChange={event => onEdit(step.id, { message: event.target.value })}
        />
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/15 p-3 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
          {step.message || t("git.ui.no_message")}
        </pre>
      )}
    </div>
  );
}

export function InteractiveRebaseDialog({ onto, onOpenChange }: DialogProps) {
  const { activeTabId, snapshot } = useGitPick(["activeTabId", "snapshot"]);
  return (
    <Dialog open={Boolean(onto)} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(46rem,86vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        {onto ? (
          <InteractiveRebaseForm
            key={`${activeTabId}:${snapshot?.repo.path}:${onto.id}`}
            onto={onto}
            onOpenChange={onOpenChange}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function initialSteps(commits: RebaseCommit[]): RebasePlanStep[] {
  return commits.map(commit => ({ ...commit, action: "pick" }));
}

function InteractiveRebaseForm({ onto, onOpenChange }: DialogProps & { onto: Onto }) {
  const { t } = useTranslation();
  const { activeTabId, snapshot, rebaseInteractive } = useGitPick(["activeTabId", "snapshot", "rebaseInteractive"]);
  const scope = useHeadScope(activeTabId, snapshot);
  const [planHead, setPlanHead] = useState(scope);
  const repoPath = scope.repoPath;
  const load = useMemo(() => repoPath ? async (signal: AbortSignal) => {
    await Promise.resolve();
    signal.throwIfAborted();
    return gitApi.rebasePlan(repoPath, onto.id, signal);
  } : null, [repoPath, onto.id]);
  const { result, loading, retry } = useReadRequest(load);
  const error = result?.status === "error"
    ? errorMessage(result.error).trim() || t("git.rebasePlan.loadFailed") : null;
  const original = useMemo(() => result?.status === "ready" ? initialSteps(result.value) : [], [result]);
  const [draft, setDraft] = useState<RebasePlanStep[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const starting = useRef(false);
  const steps = draft ?? original;
  const selected = steps.find(step => step.id === selectedId) ?? steps[0];
  const stale = planHead !== scope || Boolean(snapshot?.repo.operation);
  const problem = rebasePlanIssue(steps);
  const issue = problem ? t(`git.rebasePlan.${problem.key}`) : undefined;
  const options = useMemo(() => ACTIONS.map(({ id, icon: Icon, labelKey }) => ({
    value: id,
    label: <span className="flex items-center gap-1.5">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />{t(labelKey)}
    </span>,
  })), [t]);

  function reset() {
    setDraft(null);
    setSelectedId(null);
  }

  function reload() {
    reset();
    setPlanHead(scope);
    retry();
  }

  const update = useCallback((id: string, patch: StepEdit) => {
    setSelectedId(id);
    setDraft(current => (current ?? original).map(step => step.id === id ? { ...step, ...patch } : step));
  }, [original]);

  const move = useCallback((id: string, direction: -1 | 1) => {
    setSelectedId(id);
    setDraft(current => {
      const steps = current ?? original;
      const index = steps.findIndex(step => step.id === id);
      const next = index + direction;
      if (index < 0 || next < 0 || next >= steps.length) return current;
      const copy = [...steps];
      [copy[index], copy[next]] = [copy[next], copy[index]];
      return copy;
    });
  }, [original]);

  const canStart = steps.length > 0 && !loading && !error && !problem && !stale;
  function start() {
    if (!canStart || starting.current) return;
    starting.current = true;
    onOpenChange(false);
    void rebaseInteractive(onto.id, steps.map(({ id, action, message }) => ({ id, action, message })), planHead);
  }

  return <>
    <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
      <DialogTitle>{t("git.ui.interactive_rebase")}</DialogTitle>
      <DialogDescription className="truncate" title={onto.label}>
        {t("git.rebasePlan.onto", { target: onto.label })}
      </DialogDescription>
    </DialogHeader>
    <div className="flex h-10 shrink-0 items-center gap-2 border-b px-4 text-xs">
      <span className="font-medium">{t("git.rebasePlan.commits", { count: steps.length })}</span>
      <HoverTip label={t("git.dynamic.interactiveDescription", { target: onto.label })}>
        <InfoIcon className="size-3.5 text-muted-foreground" />
      </HoverTip>
      <span className="text-muted-foreground">{t("git.rebasePlan.oldestFirst")}</span>
      <Button size="xs" variant="ghost" className="ml-auto" disabled={loading || !steps.length || stale} onClick={reset}>
        <RotateCcwIcon />{t("git.rebasePlan.reset")}
      </Button>
    </div>
    {loading || error || !selected ? (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-5 text-sm text-muted-foreground">
        {loading ? <p role="status">{t("git.ui.loading_commits")}</p> : error ? (
          <>
            <p role="alert" className="max-w-full whitespace-pre-wrap break-words text-destructive">{error}</p>
            <Button size="sm" variant="outline" onClick={reload}>{t("common.retry")}</Button>
          </>
        ) : t("git.ui.nothing_to_rebase")}
      </div>
    ) : (
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.4fr)_minmax(18rem,1fr)]">
        <div className="min-h-0 overflow-auto border-r p-1.5" role="list" aria-label={t("git.rebasePlan.sequence")}>
          {steps.map(({ id, shortId, summary, action }, index) => (
            <StepRow
              key={id}
              id={id}
              shortId={shortId}
              summary={summary}
              action={action}
              index={index}
              last={index === steps.length - 1}
              selected={selected.id === id}
              issue={problem?.id === id ? issue : undefined}
              options={options}
              onSelect={setSelectedId}
              onEdit={update}
              onMove={move}
            />
          ))}
        </div>
        <StepMessage step={selected} onEdit={update} />
      </div>
    )}
    <DialogFooter className="mx-0 mb-0 shrink-0 items-center border-t px-5 py-3 sm:justify-between">
      <div className="min-w-0 flex-1 text-xs text-destructive" role={stale || problem ? "alert" : undefined}>
        {stale ? (
          <span>{t("git.rebasePlan.stale")} <Button size="xs" variant="link" onClick={reload}>
            {t("git.rebasePlan.reload")}
          </Button></span>
        ) : issue}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("git.ui.cancel")}</Button>
        <Button type="button" disabled={!canStart} onClick={start}>{t("git.ui.start_rebase")}</Button>
      </div>
    </DialogFooter>
  </>;
}
