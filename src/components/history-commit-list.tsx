import { t, useTranslation } from "@/i18n";
import { memo, useMemo } from "react";
import {
  ArrowLeftRightIcon,
  CopyIcon,
  CopyPlusIcon,
  FileDiffIcon,
  GitBranchIcon,
  ListOrderedIcon,
  TagIcon,
  HashIcon,
  MailIcon,
  MessageSquareTextIcon,
  RotateCcwIcon,
  Undo2Icon,
  UndoDotIcon,
  UserIcon,
} from "lucide-react";
import { HistoryMetadata } from "@/components/revision-meta";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { HistorySkeleton } from "@/components/skeletons";
import { graphWidth, laneColor, type GraphRow } from "@/lib/commit-graph";
import { cn } from "@/lib/utils";
import type { CommitRef, CommitSummary } from "@/types/git";
import { toast } from "sonner";

export type CommitRowAction =
  | { type: "select"; id: string }
  | { type: "branch"; commit: CommitSummary }
  | { type: "tag"; commit: CommitSummary }
  | { type: "copy-message"; commit: CommitSummary }
  | { type: "compare"; commits: CommitSummary[] }
  | { type: "revert-many"; commits: CommitSummary[] }
  | { type: "cherry-pick-many"; commits: CommitSummary[] }
  | { type: "copy-hashes"; commits: CommitSummary[] }
  | { type: "revert"; commit: CommitSummary }
  | { type: "cherry-pick"; commit: CommitSummary }
  | { type: "reset"; commit: CommitSummary }
  | { type: "patch"; commit: CommitSummary }
  | { type: "rebase"; commit: CommitSummary }
  | { type: "merge"; commit: CommitSummary }
  | { type: "interactive"; commit: CommitSummary }
  | { type: "undo" };

export const ROW_HEIGHT = 32;
const LANE_GAP = 14;
const NODE_RADIUS = 4.5;
const LINE_WIDTH = 2;
const CORNER_RADIUS = 5;

export const CommitList = memo(function CommitList({
  commits,
  graph,
  showGraph,
  selectedIds,
  start,
  end,
  before,
  after,
  loading,
  searchingMode,
  hasMore,
  canResetBranch,
  canRebase,
  onSelect,
  onAction,
  getSelectedCommits,
}: {
  commits: CommitSummary[];
  graph: GraphRow[];
  showGraph: boolean;
  selectedIds: string[];
  start: number;
  end: number;
  before: number;
  after: number;
  loading: boolean;
  searchingMode: boolean;
  hasMore: boolean;
  canResetBranch: boolean;
  canRebase: boolean;
  onSelect: (id: string, mode: "single" | "toggle" | "range") => void;
  onAction: (action: CommitRowAction) => void;
  getSelectedCommits: () => CommitSummary[];
}) {
  useTranslation();
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const multi = selectedIds.length > 1;

  return (
    <>
      <div style={{ height: before }} />
      {commits.slice(start, end).map((commit, offset) => (
        <CommitRow
          key={commit.id}
          commit={commit}
          selected={selected.has(commit.id)}
          multi={multi && selected.has(commit.id)}
          graph={showGraph ? graph[start + offset] : undefined}
          previous={showGraph ? graph[start + offset - 1] : undefined}
          canResetBranch={canResetBranch}
          canRebase={canRebase}
          onSelect={onSelect}
          onAction={onAction}
          getSelectedCommits={getSelectedCommits}
        />
      ))}
      <div style={{ height: after }} />
      {loading ? (
        <HistorySkeleton
          rows={3}
          label={searchingMode ? t("git.ui.searching") : t("git.ui.loading_history")}
        />
      ) : hasMore ? (
        <div className="px-3 py-2 text-center text-[11px] text-muted-foreground">{t("git.ui.scroll_for_earlier_commits")}</div>
      ) : null}
    </>
  );
});

const CommitRow = memo(function CommitRow({
  commit,
  selected,
  multi,
  graph,
  previous,
  canResetBranch,
  canRebase,
  onSelect,
  onAction,
  getSelectedCommits,
}: {
  commit: CommitSummary;
  selected: boolean;
  multi: boolean;
  graph?: GraphRow;
  previous?: GraphRow;
  canResetBranch: boolean;
  canRebase: boolean;
  onSelect: (id: string, mode: "single" | "toggle" | "range") => void;
  onAction: (action: CommitRowAction) => void;
  getSelectedCommits: () => CommitSummary[];
}) {
  useTranslation();
  const isHead = (commit.refs ?? []).some((ref) => ref.kind === "head");

  async function copyText(value: string, success: string) {
    if (!value) {
      toast.error(t("git.ui.nothing_to_copy"));
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      toast.success(success);
    } catch {
      toast.error(t("git.ui.could_not_copy"));
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-8 w-full items-center gap-2 px-2 text-left hover:bg-muted/70",
            selected && "bg-muted",
          )}
          onClick={(event) =>
            onSelect(commit.id, event.shiftKey ? "range" : event.ctrlKey || event.metaKey ? "toggle" : "single")
          }
          onContextMenu={() => {
            if (!selected) onSelect(commit.id, "single");
          }}
        >
          {graph ? (
            <GraphCell
              width={rowGraphWidth(graph, previous)}
              row={graph}
              previous={previous}
              selected={selected}
            />
          ) : null}
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <CommitRefs refs={commit.refs ?? []} />
            <span
              title={commit.summary}
              className={cn(
                "min-w-0 truncate text-sm",
                commit.onCurrentBranch === false && "text-muted-foreground/50",
              )}
            >
              {commit.summary || t("git.ui.no_message")}
            </span>
          </span>
          <HistoryMetadata name={commit.authorName} email={commit.authorEmail} time={commit.timestamp} />
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        {multi ? (
          <MultiCommitMenu getCommits={getSelectedCommits} onAction={onAction} />
        ) : (
        <>
        {isHead ? (
          <ContextMenuItem onClick={() => onAction({ type: "undo" })}>
            <UndoDotIcon />{t("git.ui.undo")}</ContextMenuItem>
        ) : null}
        {canResetBranch ? (
          <ContextMenuItem onClick={() => onAction({ type: "reset", commit })}>
            <RotateCcwIcon />{t("git.ui.reset")}</ContextMenuItem>
        ) : null}
        {commit.onCurrentBranch !== false ? null : (
          <ContextMenuItem onClick={() => onAction({ type: "cherry-pick", commit })}>
            <CopyPlusIcon />{t("git.ui.cherry_pick")}</ContextMenuItem>
        )}
        {canRebase && commit.onCurrentBranch === false ? (
          <ContextMenuItem onClick={() => onAction({ type: "merge", commit })}>
            <GitBranchIcon />{t("git.ui.merge")}</ContextMenuItem>
        ) : null}
        {commit.onCurrentBranch ? (
          <ContextMenuItem onClick={() => onAction({ type: "revert", commit })}>
            <Undo2Icon />{t("git.ui.revert")}</ContextMenuItem>
        ) : null}
        {canRebase && commit.onCurrentBranch === false ? (
          <ContextMenuItem onClick={() => onAction({ type: "rebase", commit })}>
            <GitBranchIcon />{t("git.ui.rebase_onto")}</ContextMenuItem>
        ) : null}
        {canRebase && commit.onCurrentBranch && !commit.refs.some((ref) => ref.kind === "head") ? (
          <ContextMenuItem onClick={() => onAction({ type: "interactive", commit })}>
            <ListOrderedIcon />{t("git.ui.interactive_rebase")}</ContextMenuItem>
        ) : null}
        <ContextMenuItem onClick={() => onAction({ type: "branch", commit })}>
          <GitBranchIcon />{t("git.ui.create_branch")}</ContextMenuItem>
        <ContextMenuItem onClick={() => onAction({ type: "tag", commit })}>
          <TagIcon />{t("git.ui.create_tag")}</ContextMenuItem>
        <ContextMenuItem onClick={() => onAction({ type: "patch", commit })}>
          <FileDiffIcon />{t("git.ui.create_patch")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <CopyIcon />{t("git.ui.copy")}</ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-44">
            <ContextMenuItem onClick={() => void copyText(commit.authorName, t("git.ui.copied_author"))}>
              <UserIcon />{t("git.ui.author")}</ContextMenuItem>
            {commit.authorEmail ? (
              <ContextMenuItem onClick={() => void copyText(commit.authorEmail, t("git.ui.copied_email"))}>
                <MailIcon />{t("git.ui.email")}</ContextMenuItem>
            ) : null}
            <ContextMenuItem onClick={() => void copyText(commit.id, t("git.ui.copied_commit_hash"))}>
              <HashIcon />{t("git.ui.hash")}</ContextMenuItem>
            {commit.summary || commit.body ? (
              <ContextMenuItem onClick={() => onAction({type:"copy-message",commit})}>
                <MessageSquareTextIcon />{t("git.ui.message")}</ContextMenuItem>
            ) : null}
          </ContextMenuSubContent>
        </ContextMenuSub>
        </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
});

function MultiCommitMenu({
  getCommits,
  onAction,
}: {
  getCommits: () => CommitSummary[];
  onAction: (action: CommitRowAction) => void;
}) {
  useTranslation();
  const commits = getCommits();
  const canCherryPick = commits.every((commit) => commit.onCurrentBranch === false);
  const canRevert = commits.every((commit) => commit.onCurrentBranch);
  return (
    <>
      {commits.length === 2 ? (
        <ContextMenuItem onClick={() => onAction({ type: "compare", commits })}>
          <ArrowLeftRightIcon />{t("git.ui.compare")}</ContextMenuItem>
      ) : null}
      {canCherryPick ? (
        <ContextMenuItem onClick={() => onAction({ type: "cherry-pick-many", commits })}>
          <CopyPlusIcon />{t("git.ui.cherry_pick")}</ContextMenuItem>
      ) : null}
      {canRevert ? (
        <ContextMenuItem onClick={() => onAction({ type: "revert-many", commits })}>
          <Undo2Icon />{t("git.ui.revert")}</ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onAction({ type: "copy-hashes", commits })}>
        <HashIcon />{t("git.ui.copy_hashes")}</ContextMenuItem>
    </>
  );
}

function CommitRefs({ refs }: { refs: CommitRef[] }) {
  useTranslation();
  if (refs.length === 0) return null;

  return (
    <span className="flex max-w-[45%] shrink-0 items-center gap-1 overflow-hidden" title={refs.map(ref => ref.name).join(", ")}>
      {refs.map((ref) => (
        <span
          key={`${ref.kind}:${ref.name}`}
          className={cn(
            "h-4 truncate rounded px-1.5 font-sans text-[10px] leading-4 font-medium",
            ref.kind === "head" && "bg-[var(--ref-head)] text-[var(--ref-head-fg)]",
            ref.kind === "branch" && "bg-[var(--ref-branch)] text-[var(--ref-branch-fg)]",
            ref.kind === "tag" && "bg-[var(--ref-tag)] text-[var(--ref-tag-fg)]",
            ref.kind !== "head" && ref.kind !== "branch" && ref.kind !== "tag" && "bg-muted text-muted-foreground",
          )}
        >
          {ref.name}
        </span>
      ))}
    </span>
  );
}

function rowGraphWidth(row: GraphRow, previous?: GraphRow): number {
  let maxLane = row.lane;
  for (const line of row.lines) {
    maxLane = Math.max(maxLane, line.from, line.to);
  }
  for (const line of row.merges) {
    maxLane = Math.max(maxLane, line.from, line.to);
  }
  if (previous) {
    for (const line of previous.lines) {
      maxLane = Math.max(maxLane, line.to);
    }
  }
  return graphWidth(maxLane + 1, LANE_GAP) + 8;
}

function GraphCell({
  width,
  row,
  previous,
  selected,
}: {
  width: number;
  row: GraphRow;
  previous?: GraphRow;
  selected: boolean;
}) {
  useTranslation();
  const mid = ROW_HEIGHT / 2;
  const color = laneColor(row.lane);
  const mergeFrom = new Set(row.merges.map((line) => line.from));
  const incoming = previous
    ? [...new Map(previous.lines.map((line) => [line.to, line])).values()]
    : [];

  return (
    <svg
      width={width}
      height={ROW_HEIGHT}
      className="shrink-0 overflow-visible"
      aria-hidden
    >
      {incoming.map((line) =>
        mergeFrom.has(line.to) ? null : (
          <line
            key={`in-${line.to}`}
            x1={line.to * LANE_GAP + LANE_GAP / 2}
            y1="0"
            x2={line.to * LANE_GAP + LANE_GAP / 2}
            y2={mid}
            stroke={laneColor(line.color)}
            strokeWidth={LINE_WIDTH}
            strokeLinecap="round"
          />
        ),
      )}
      {row.merges.map((line, index) => (
        <path
          key={`merge-${index}`}
          d={mergeIn(line.from, line.to, mid)}
          fill="none"
          stroke={laneColor(line.color)}
          strokeWidth={LINE_WIDTH}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {row.lines.map((line, index) => (
        <path
          key={`out-${index}`}
          d={branchOut(line.from, line.to, mid, ROW_HEIGHT)}
          fill="none"
          stroke={laneColor(line.color)}
          strokeWidth={LINE_WIDTH}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      <circle
        cx={row.lane * LANE_GAP + LANE_GAP / 2}
        cy={mid}
        r={NODE_RADIUS}
        fill={selected ? color : "var(--background)"}
        stroke={color}
        strokeWidth={LINE_WIDTH}
      />
    </svg>
  );
}

function laneX(lane: number): number {
  return lane * LANE_GAP + LANE_GAP / 2;
}

function mergeIn(from: number, to: number, mid: number): string {
  const x1 = laneX(from);
  const x2 = laneX(to);
  if (x1 === x2) return `M ${x1} 0 L ${x2} ${mid}`;
  const dx = x2 - x1;
  const radius = Math.min(CORNER_RADIUS, Math.abs(dx) / 2, mid / 2);
  const sign = dx > 0 ? 1 : -1;
  return `M ${x1} 0 L ${x1} ${mid - radius} Q ${x1} ${mid} ${x1 + sign * radius} ${mid} L ${x2} ${mid}`;
}

function branchOut(from: number, to: number, y1: number, y2: number): string {
  const x1 = laneX(from);
  const x2 = laneX(to);
  if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const dx = x2 - x1;
  const radius = Math.min(CORNER_RADIUS, Math.abs(dx) / 2, (y2 - y1) / 2);
  const sign = dx > 0 ? 1 : -1;
  return `M ${x1} ${y1} L ${x2 - sign * radius} ${y1} Q ${x2} ${y1} ${x2} ${y1 + radius} L ${x2} ${y2}`;
}
