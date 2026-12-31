import { memo, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type Ref } from "react";
import { formatNumber, useTranslation } from "@/i18n";
import { useDiffExpanded, useDiffSearch } from "@/components/diff-search";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { changeRange, hunkChanges, isChange, lineRefs, splitRows, type SplitRow } from "@/lib/diff-select";
import { diffLineSpans, hunkLabel, languageFor, styleSpans, textColumns, visibleDiffText, type StyledSpan, type TextSpan, type TokenRange } from "@/lib/diff-text";
import { useVisibleText } from "@/lib/use-visible-text";
import { lineMatches, searchSpans, type TextIndex, type TextMatch } from "@/lib/text-search";
import { useSyntax } from "@/lib/use-file-syntax";
import { useWindowedRows, type WindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";
import type { DiffLine, FileDiff } from "@/types/diff";
import type { LineAction, LineRef } from "@/types/git";

const DIFF_ROW_HEIGHT = 20;
const GUTTER_REM = 3;
const ROW_PADDING_REM = 1; // px-2 on both edges
const NO_PICKS: ReadonlySet<number> = new Set();

// Only offscreen rows need estimates. Let the grid size each mounted pair
// to its taller side, then reuse that height for scroll padding and search.
function useDiffRows(count: number, estimates: number[] | null) {
  const [measured, setMeasured] = useState<{ estimates: number[]; heights: number[] } | null>(null);
  if (measured && measured.estimates !== estimates) setMeasured(null);
  const heights = measured?.estimates === estimates ? measured.heights : estimates;
  const rows = useWindowedRows(heights ?? count, heights ? 8 : DIFF_ROW_HEIGHT);
  const { viewport, start, end } = rows;

  useLayoutEffect(() => {
    if (!viewport || !estimates) return;
    const observer = new ResizeObserver(entries => {
      setMeasured(previous => {
        const current = previous?.estimates === estimates ? previous.heights : estimates;
        let next: number[] | undefined;
        for (const { target, contentRect } of entries) {
          const index = Number((target as HTMLElement).dataset.splitRow);
          if (contentRect.height <= 0 || current[index] === contentRect.height) continue;
          next ??= current.slice();
          next[index] = contentRect.height;
        }
        return next ? { estimates, heights: next } : previous;
      });
    });
    viewport.querySelectorAll("[data-split-row]").forEach(row => observer.observe(row));
    return () => observer.disconnect();
  }, [viewport, start, end, estimates]);

  return rows;
}

function useSplitScrollAnchor(rows: WindowedRows, pairs: SplitRow[] | null, paneWidth: number, expanded: boolean) {
  const splitAnchor = useRef<{ pairs: SplitRow[]; index: number; inset: number } | null>(null);
  const lastLayout = useRef(expanded);
  const alignRow = useRef(false);
  // A split row may wrap differently in the expanded viewer. Keep the original
  // line in view once the virtual list has measured the new column width.
  useLayoutEffect(() => {
    const node = rows.viewport;
    if (!node || !pairs || expanded) return;
    return () => {
      const top = node.getBoundingClientRect().top;
      const row = Array.from(node.querySelectorAll<HTMLElement>("[data-split-row]"))
        .find(element => element.getBoundingClientRect().bottom > top);
      splitAnchor.current = row ? { pairs, index: Number(row.dataset.splitRow), inset: top - row.getBoundingClientRect().top } : null;
    };
  }, [rows.viewport, pairs, expanded]);
  useLayoutEffect(() => {
    const node = rows.viewport;
    if (!node || !pairs) return;
    const anchor = splitAnchor.current;
    if (!anchor || anchor.pairs !== pairs) return;
    if (lastLayout.current !== expanded) {
      if (paneWidth !== (node.querySelector("pre")?.clientWidth || node.clientWidth)) return;
      lastLayout.current = expanded;
      alignRow.current = true;
      node.scrollTo({ top: rows.offsetAt(anchor.index) + anchor.inset });
    } else if (alignRow.current) {
      const row = node.querySelector<HTMLElement>(`[data-split-row="${anchor.index}"]`);
      if (!row) return;
      const inset = anchor.inset < row.offsetHeight ? anchor.inset : 0;
      node.scrollBy({ top: row.getBoundingClientRect().top - node.getBoundingClientRect().top + inset });
      alignRow.current = false;
    }
  });
}

function useSyntaxRanges(diff: FileDiff) {
  const source = useMemo(() => {
    const language = languageFor(diff.path);
    if (!language) return null;
    const lines = diff.lines.map(line => ({
      kind: line.kind,
      text: visibleDiffText(line),
    }));
    return { kind: "diff" as const, language, lines };
  }, [diff]);
  return useSyntax(source);
}

export interface DiffLineActions {
  staged: boolean;
  allowDiscard: boolean;
  onApply: (action: LineAction, lines: LineRef[]) => Promise<boolean>;
}

export const DiffCode = memo(function DiffCode({
  diff,
  lineActions,
  split = false,
}: {
  diff: FileDiff;
  lineActions?: DiffLineActions;
  split?: boolean;
}) {
  const { t } = useTranslation();
  const staged = lineActions?.staged;
  const canDiscard = !staged && lineActions?.allowDiscard;
  const search = useDiffSearch();
  const lineSpans = useMemo(() => diffLineSpans(diff.lines), [diff]);
  const syntax = useSyntaxRanges(diff);
  // The text widths are independent of pane size, split mode and font metrics.
  const columns = useMemo(() => diff.lines.map(line =>
    textColumns(line.kind === "hunk" ? hunkLabel(line.content) : line.content),
  ), [diff.lines]);
  const widest = useMemo(() => columns.reduce((max, width) => Math.max(max, width), 0), [columns]);
  const canSelect = Boolean(lineActions);
  const hunks = useMemo(() => canSelect ? hunkChanges(diff.lines) : null, [diff.lines, canSelect]);
  const pairs = useMemo(() => (split ? splitRows(diff.lines) : null), [diff, split]);
  const [paneWidth, setPaneWidth] = useState(0);
  const [ch, setCh] = useState(7.2);
  const charsPerSide = useMemo(() => {
    if (!split || paneWidth <= 0) return 0;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const side = (paneWidth - ROW_PADDING_REM * rem) / 2 - GUTTER_REM * rem;
    return Math.max(1, Math.floor(side / ch) - 1);
  }, [ch, paneWidth, split]);
  const estimatedHeights = useMemo(() => {
    if (!pairs) return null;
    return pairs.map((row) => {
      if (row.kind === "hunk" || charsPerSide <= 0) return DIFF_ROW_HEIGHT;
      const left = row.left === null ? 0 : columns[row.left];
      const right = row.right === null ? 0 : columns[row.right];
      return Math.max(1, Math.ceil(Math.max(left, right) / charsPerSide)) * DIFF_ROW_HEIGHT;
    });
  }, [charsPerSide, columns, pairs]);
  const rows = useDiffRows(diff.lines.length, estimatedHeights);
  const expanded = useDiffExpanded();
  useSplitScrollAnchor(rows, pairs, paneWidth, expanded);
  const { id: matchId, line: matchLine, start: matchStart, end: matchEnd } = search?.active ?? {};
  const pendingJump = useRef<"requested" | "waitingForRow" | null>(null);
  const viewport = rows.viewport;
  const target = search?.preview?.line;
  const jumpToChange = search?.preview?.ownsScroll ? target : undefined;

  useLayoutEffect(() => {
    pendingJump.current = jumpToChange !== undefined || matchId === undefined ? null : "requested";
  }, [viewport, matchId, matchLine, matchStart, matchEnd, search?.navigationId, diff.path, split, jumpToChange]);

  // A distant match takes two renders: scroll to its virtual row, then align the mark once it mounts.
  useLayoutEffect(() => {
    if (!pendingJump.current || !viewport || matchId === undefined || matchLine === undefined) return;
    const mark = viewport.querySelector<HTMLElement>(`[data-search-match="${matchId}"]`);
    if (mark) {
      pendingJump.current = null;
      mark.scrollIntoView({ block: "nearest", inline: "center" });
    } else if (pendingJump.current === "requested") {
      const index = pairs ? pairs.findIndex(row => row.kind === "hunk" ? row.index === matchLine : row.left === matchLine || row.right === matchLine) : matchLine;
      if (index < 0) return;
      pendingJump.current = "waitingForRow";
      const top = rows.offsetAt(index);
      viewport.scrollTo({ top: Math.max(0, top - viewport.clientHeight / 2) });
    }
  });
  const targetRow = useMemo(() => {
    if (target === undefined) return -1;
    return pairs ? pairs.findIndex(row => row.kind === "pair" && (row.left === target || row.right === target)) : target;
  }, [pairs, target]);
  const targetTop = targetRow >= 0 ? rows.offsetAt(targetRow) : undefined;
  // Measurements refine offsets without issuing another navigation request.
  const scrollToChange = useEffectEvent((node: HTMLElement) => {
    if (targetTop !== undefined) node.scrollTo({ top: Math.max(0, targetTop - node.clientHeight / 3) });
  });
  useLayoutEffect(() => {
    if (viewport && jumpToChange !== undefined) scrollToChange(viewport);
  }, [viewport, jumpToChange, split]);

  // The same diff can become read-only or switch sides while a selection is open.
  const scope = useMemo(() => ({ diff, staged }), [diff, staged]);
  const [picks, setPicks] = useState<{ scope: typeof scope; set: ReadonlySet<number>; anchor: number | null }>(
    () => ({ scope, set: NO_PICKS, anchor: null }),
  );
  if (picks.scope !== scope) setPicks({ scope, set: NO_PICKS, anchor: null });
  const picked = picks.scope === scope ? picks.set : NO_PICKS;
  const anchor = picks.scope === scope ? picks.anchor : null;
  const drag = useRef<{ base: ReadonlySet<number>; from: number; adding: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDiscard, setConfirmDiscard] = useState<{ scope: typeof scope; indices: number[] } | null>(null);
  const confirmDiscard = canDiscard && pendingDiscard?.scope === scope ? pendingDiscard.indices : null;
  if (pendingDiscard && !confirmDiscard) setConfirmDiscard(null);
  useLayoutEffect(() => { drag.current = null; }, [scope]);

  useEffect(() => {
    const end = () => {
      drag.current = null;
    };
    window.addEventListener("mouseup", end);
    return () => window.removeEventListener("mouseup", end);
  }, []);

  useLayoutEffect(() => {
    const node = rows.viewport;
    if (!node || !split) return;
    const context = document.createElement("canvas").getContext("2d");
    const measure = () => {
      const pre = node.querySelector("pre");
      const width = pre?.clientWidth || node.clientWidth;
      setPaneWidth((current) => (current === width ? current : width));
      if (!pre || !context) return;
      context.font = getComputedStyle(pre).font;
      const measured = context.measureText("0").width;
      if (measured > 0) setCh((current) => (Math.abs(current - measured) < 0.05 ? current : measured));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [rows.viewport, split, expanded]);

  function setPicked(set: ReadonlySet<number>, nextAnchor: number | null) {
    setPicks({ scope, set, anchor: nextAnchor });
  }

  function pressLine(event: MouseEvent, index: number) {
    if (!lineActions || event.button !== 0 || busy) return;
    event.preventDefault();
    if (event.shiftKey && anchor !== null) {
      setPicked(new Set([...picked, ...changeRange(diff.lines, anchor, index)]), anchor);
      return;
    }
    const adding = !picked.has(index);
    const next = new Set(picked);
    if (adding) next.add(index);
    else next.delete(index);
    drag.current = { base: picked, from: index, adding };
    setPicked(next, index);
  }

  function enterLine(event: MouseEvent, index: number) {
    const current = drag.current;
    if (!current || busy || (event.buttons & 1) === 0) return;
    const next = new Set(current.base);
    for (const item of changeRange(diff.lines, current.from, index)) {
      if (current.adding) next.add(item);
      else next.delete(item);
    }
    setPicked(next, current.from);
  }

  async function run(action: LineAction, indices: number[]) {
    if (!lineActions || busy || !indices.length || (action === "discard" && !canDiscard)) return;
    setBusy(true);
    try {
      if (await lineActions.onApply(action, lineRefs(diff.lines, indices))) {
        setPicks(current => current.scope === scope ? { scope, set: NO_PICKS, anchor: null } : current);
      }
    } finally {
      setBusy(false);
    }
  }

  function request(action: LineAction, indices: number[]) {
    if (action === "discard") setConfirmDiscard({ scope, indices });
    else void run(action, indices);
  }

  const forward: LineAction = lineActions?.staged ? "unstage" : "stage";
  const highlighted = Boolean(syntax);

  function gutterProps(index: number) {
    const line = diff.lines[index];
    if (!lineActions || !isChange(line)) return {};
    return {
      role: "checkbox" as const,
      tabIndex: 0,
      "aria-checked": picked.has(index),
      "aria-label": t("git-files.selectLine", { number: line.newLineno ?? line.oldLineno }),
      onMouseDown: (event: MouseEvent) => pressLine(event, index),
      onMouseEnter: (event: MouseEvent) => enterLine(event, index),
      onKeyDown: (event: KeyboardEvent) => {
        if ((event.key !== " " && event.key !== "Enter") || busy) return;
        event.preventDefault();
        if (event.shiftKey && anchor !== null) {
          setPicked(new Set([...picked, ...changeRange(diff.lines, anchor, index)]), anchor);
          return;
        }
        const next = new Set(picked);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        setPicked(next, index);
      },
    };
  }

  const addedLine = t("git-files.addedLine");
  const deletedLine = t("git-files.deletedLine");
  function gutter(index: number, number: number | null) {
    const line = diff.lines[index];
    return (
      <span
        className={cn(
          "select-none pr-2 text-right text-muted-foreground/70 tabular-nums",
          lineActions && isChange(line) && "cursor-pointer hover:bg-diff-hunk/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          picked.has(index) && "bg-diff-hunk/25",
          target !== undefined && index >= target && index < (search?.preview?.end ?? 0) && "shadow-[inset_2px_0_0_var(--diff-hunk)]",
        )}
        title={line.kind === "add" ? addedLine : line.kind === "delete" ? deletedLine : undefined}
        {...gutterProps(index)}
      >
        {number}
      </span>
    );
  }

  function lineText(index: number, wrap = false) {
    const matches = search?.matches;
    const count = matches ? matches.rows[index + 1] - matches.rows[index] : 0;
    return <StyledLine line={diff.lines[index]} index={index} wrap={wrap}
      text={lineSpans[index]} ranges={syntax?.at(index)} viewport={viewport}
      matches={count > 0 ? matches : undefined} active={search?.active?.line === index ? search.active : undefined} />;
  }

  function hunkActions(index: number) {
    const hunkLines = hunks?.get(index);
    if (!lineActions || !hunkLines?.length) return null;
    return (
      <span className="sticky right-2 ml-auto flex shrink-0 gap-1 pl-4 font-sans">
        <HunkButton disabled={busy} onClick={() => request(forward, hunkLines)}>
          {t(forward === "stage" ? "git-files.stageHunk" : "git-files.unstageHunk")}
        </HunkButton>
        {canDiscard ? (
          <HunkButton disabled={busy} onClick={() => request("discard", hunkLines)}>
            {t("git-files.discardHunk")}
          </HunkButton>
        ) : null}
      </span>
    );
  }

  function unifiedRow(index: number) {
    const line = diff.lines[index];
    return (
      <div
        key={index}
        className={cn(
          "grid h-5 grid-cols-[3rem_minmax(0,1fr)] px-2",
          rowTone(line, highlighted),
          picked.has(index) && "shadow-[inset_3px_0_0_var(--diff-hunk)]",
        )}
      >
        {gutter(index, line.kind === "hunk" ? null : line.newLineno ?? line.oldLineno)}
        {line.kind === "hunk" ? (
          <span className="flex min-w-0 items-center">
            <span className="whitespace-pre">{hunkLabel(line.content)}</span>
            {hunkActions(index)}
          </span>
        ) : (
          lineText(index)
        )}
      </div>
    );
  }

  function splitSide(index: number | null, side: "left" | "right") {
    if (index === null) {
      return <span className={cn("min-h-5 bg-muted/30", side === "right" && "border-l border-border")} />;
    }
    const line = diff.lines[index];
    return (
      <span
        className={cn(
          "grid min-h-5 min-w-0 grid-cols-[3rem_minmax(0,1fr)] items-start",
          rowTone(line, highlighted),
          picked.has(index) && "shadow-[inset_3px_0_0_var(--diff-hunk)]",
          side === "right" && "border-l border-border",
        )}
      >
        {gutter(index, side === "left" ? line.oldLineno : line.newLineno)}
        {lineText(index, true)}
      </span>
    );
  }

  function splitRow(row: SplitRow, key: number) {
    if (row.kind === "hunk") {
      return (
        <div key={key} data-split-row={key} className="flex h-5 items-center bg-muted/50 px-2 text-diff-hunk">
          <span className="w-12 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{hunkLabel(diff.lines[row.index].content)}</span>
          {hunkActions(row.index)}
        </div>
      );
    }
    return (
      <div
        key={key}
        className="grid min-h-5 w-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)] px-2"
        data-split-row={key}
      >
        {splitSide(row.left, "left")}
        {splitSide(row.right, "right")}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {lineActions && picked.size > 0 ? (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b bg-muted/40 px-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {t("git-files.selectedLines", { count: picked.size, value: formatNumber(picked.size) })}
          </span>
          <Button size="xs" disabled={busy} onClick={() => request(forward, [...picked])}>
            {t(forward === "stage" ? "git-files.stageLines" : "git-files.unstageLines")}
          </Button>
          {canDiscard ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => request("discard", [...picked])}>
              {t("git-files.discardLines")}
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => setPicked(NO_PICKS, null)}>
            {t("git-files.clear")}
          </Button>
        </div>
      ) : null}
      <ScrollArea className="min-h-0 flex-1" gutter={false} viewportRef={rows.viewportRef}>
        <pre
          className={cn("font-mono text-[12px] leading-5 [tab-size:4]", pairs && "w-full")}
          style={pairs ? undefined : { minWidth: `calc(${GUTTER_REM + ROW_PADDING_REM}rem + ${widest}ch)` }}
        >
          <div className="transition-none" style={{ height: rows.before }} />
          {pairs
            ? pairs.slice(rows.start, rows.end).map((row, offset) => splitRow(row, rows.start + offset))
            : diff.lines.slice(rows.start, rows.end).map((_, offset) => unifiedRow(rows.start + offset))}
          <div className="transition-none" style={{ height: rows.after }} />
        </pre>
      </ScrollArea>
      <Dialog open={confirmDiscard !== null} onOpenChange={(open) => !open && setConfirmDiscard(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("git-files.discardLineCount", { count: confirmDiscard?.length ?? 0, value: formatNumber(confirmDiscard?.length ?? 0) })}
            </DialogTitle>
            <DialogDescription>
              {t("git-files.discardDescription")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDiscard(null)}>
              {t("git-files.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const indices = confirmDiscard ?? [];
                setConfirmDiscard(null);
                void run("discard", indices);
              }}
            >
              {t("git-files.discard")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
});

function HunkButton({
  children,
  disabled,
  onClick,
}: {
  children: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="h-4 rounded-sm border border-border/70 bg-background/80 px-1.5 text-[10.5px] leading-none text-foreground hover:bg-muted disabled:opacity-50"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function rowTone(line: DiffLine, highlighted: boolean) {
  // Syntax colors replace the green and red text; the background still marks the change.
  if (line.kind === "add") return cn("bg-diff-add-bg", highlighted ? "text-foreground" : "text-diff-add");
  if (line.kind === "delete") return cn("bg-diff-del-bg", highlighted ? "text-foreground" : "text-diff-del");
  if (line.kind === "hunk") return "bg-muted/50 text-diff-hunk";
  return undefined;
}

// Scrolling and gutter selection change the surrounding rows much more often
// than their syntax or search decorations. Only the active row needs the cursor.
const StyledLine = memo(function StyledLine({ line, index, wrap, text, ranges, viewport, matches, active }: {
  line: DiffLine;
  index: number;
  wrap: boolean;
  text: TextSpan[];
  ranges?: TokenRange[];
  viewport: HTMLElement | null;
  matches?: TextIndex;
  active?: TextMatch;
}) {
  const spans = useMemo(() => styleSpans(text, ranges), [text, ranges]);
  if (matches && matches.rows[index + 1] - matches.rows[index] > 256) {
    return <DenseSearchLine spans={spans} kind={line.kind} wrap={wrap} length={line.content.length}
      viewport={viewport} line={index} index={matches} active={active} />;
  }
  return <DiffLineText spans={spans} kind={line.kind} wrap={wrap} active={active?.id}
    matches={matches && lineMatches(matches, index)} />;
});

interface LineTextProps {
  spans: StyledSpan[];
  kind: string;
  wrap: boolean;
}

function DenseSearchLine({ viewport, index, line, active, length, ...props }: LineTextProps & {
  viewport: HTMLElement | null;
  index: TextIndex;
  line: number;
  active?: TextMatch;
  length: number;
}) {
  const { ref, start, end } = useVisibleText(viewport, props.wrap, length);
  return <DiffLineText {...props} textRef={ref} active={active?.id}
    matches={lineMatches(index, line, active, start, end)} />;
}

function DiffLineText({ spans, kind, wrap, matches = [], active, textRef }: LineTextProps & {
  matches?: TextMatch[];
  active?: number;
  textRef?: Ref<HTMLSpanElement>;
}) {
  const body = searchSpans(spans, matches).map((span, index) => {
    if (!span.text) return null;
    const tone = span.tone ?? (span.changed ? kind : "");
    const mark = tone === "add" ? "bg-diff-add-char" : tone === "delete" ? "bg-diff-del-char" : undefined;
    return (
      <span key={index} className={cn(mark, span.cls && `tok-${span.cls}`)}>
        {span.match === null ? span.text : <mark data-search-match={span.match} className={cn("rounded-[2px] bg-amber-300/35 text-inherit", span.match === active && "bg-amber-400/80 text-black ring-1 ring-amber-500/70")}>{span.text}</mark>}
      </span>
    );
  });
  return (
    <span
      ref={textRef}
      role={kind === "add" ? "insertion" : kind === "delete" ? "deletion" : undefined}
      className={cn("min-w-0", wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre")}
    >
      {body.every((part) => part === null) ? " " : body}
    </span>
  );
}
