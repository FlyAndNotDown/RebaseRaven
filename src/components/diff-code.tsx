import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { DIFF_STEP_EVENT, useRegisterDiffNavigator } from "@/components/diff-nav";
import { useDiffSearch } from "@/components/diff-search";
import { blockAtScroll, blockRows, changeBlocks, jumpTop, stepBlock } from "@/lib/diff-nav";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { changeRange, hunkChanges, isChange, lineRefs, splitRows, type SplitRow } from "@/lib/diff-select";
import { diffLineSpans, hunkLabel, languageFor, styleSpans, textColumns, type StyledSpan, type TextSpan, type TokenRange } from "@/lib/diff-text";
import { searchSpans, type TextMatch } from "@/lib/text-search";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";
import type { DiffLine, FileDiff } from "@/types/diff";
import type { LineAction, LineRef } from "@/types/git";

const DIFF_ROW_HEIGHT = 20;
const DIFF_GUTTER = "5.25rem";
/** A jump leaves this much room above the change, so a little context shows first. */
const CHANGE_READING_LINE = 3 * DIFF_ROW_HEIGHT;
const NO_PICKS: ReadonlySet<number> = new Set();

type Highlighter = (lines: { kind: string; text: string }[], language: string) => TokenRange[][] | null;
let loadedHighlighter: Highlighter | null = null;
function loadHighlighter(): Promise<Highlighter> {
  return import("@/lib/highlight").then((module) => (loadedHighlighter = module.highlightDiff));
}

/** Syntax ranges per line, once the highlighter has loaded; null for unknown languages. */
function useSyntaxRanges(diff: FileDiff, spans: TextSpan[][]) {
  const language = languageFor(diff.path);
  const [highlighter, setHighlighter] = useState<Highlighter | null>(() => loadedHighlighter);
  useEffect(() => {
    if (!language || highlighter) return;
    let live = true;
    void loadHighlighter().then((next) => {
      if (live) setHighlighter(() => next);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [highlighter, language]);
  return useMemo(() => {
    if (!language || !highlighter) return null;
    const texts = diff.lines.map((line, index) => ({
      kind: line.kind,
      text: (spans[index] ?? []).map((span) => span.text).join(""),
    }));
    return highlighter(texts, language);
  }, [diff, highlighter, language, spans]);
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
  const { t, i18n } = useTranslation();
  const formatNumber = (value: number) => new Intl.NumberFormat(i18n.resolvedLanguage ?? "en").format(value);
  const search = useDiffSearch();
  const lineSpans = useMemo(() => diffLineSpans(diff.lines), [diff]);
  const syntax = useSyntaxRanges(diff, lineSpans);
  const widest = useMemo(
    () =>
      diff.lines.reduce(
        (max, line) => Math.max(max, textColumns(line.kind === "hunk" ? hunkLabel(line.content) : line.content)),
        0,
      ),
    [diff],
  );
  const hunks = useMemo(() => hunkChanges(diff.lines), [diff]);
  const pairs = useMemo(() => (split ? splitRows(diff.lines) : null), [diff, split]);
  const [paneWidth, setPaneWidth] = useState(0);
  const [ch, setCh] = useState(7.2);
  const charsPerSide = useMemo(() => {
    if (!split || paneWidth <= 0) return 0;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const side = (paneWidth - 16) / 2 - 4.25 * rem;
    // One column short, so a rounding miss makes the row taller instead of overlapping the next one.
    return Math.max(1, Math.floor(side / ch) - 1);
  }, [ch, paneWidth, split]);
  const splitHeights = useMemo(() => {
    if (!pairs) return null;
    return pairs.map((row) => {
      if (row.kind === "hunk" || charsPerSide <= 0) return DIFF_ROW_HEIGHT;
      const wraps = (index: number | null) => {
        if (index === null) return 1;
        return Math.max(1, Math.ceil(textColumns(diff.lines[index].content) / charsPerSide));
      };
      return Math.max(wraps(row.left), wraps(row.right)) * DIFF_ROW_HEIGHT;
    });
  }, [charsPerSide, diff, pairs]);
  const rows = useWindowedRows(
    splitHeights ?? (pairs ? pairs.length : diff.lines.length),
    splitHeights ? 8 : DIFF_ROW_HEIGHT,
  );
  const searchOffsets = useMemo(() => {
    if (!splitHeights) return null;
    let offset = 0;
    return splitHeights.map(height => {const top = offset; offset += height; return top;});
  }, [splitHeights]);
  const blockTops = useMemo(() => {
    const rowOf = blockRows(changeBlocks(diff.lines), pairs);
    return rowOf.map((row) => searchOffsets?.[row] ?? row * DIFF_ROW_HEIGHT);
  }, [diff, pairs, searchOffsets]);
  const [stepped, setCurrentChange] = useState(-1);
  // A reloaded diff can have fewer changes than the one the position was taken in.
  const currentChange = Math.min(stepped, blockTops.length - 1);
  const changeNav = useRef({ viewport: null as HTMLDivElement | null, tops: blockTops, current: -1 });
  useLayoutEffect(() => {
    changeNav.current = { viewport: rows.viewport, tops: blockTops, current: currentChange };
  }, [rows.viewport, blockTops, currentChange]);
  // After a jump the position is the one stepped to. Layout changes (row heights are estimated
  // and move once the pane is measured) and a reload of the same file must not re-derive it;
  // only the user's own scrolling, a search jump, or another file does.
  const followScroll = useRef(true);
  const locate = useCallback(() => {
    const { viewport: node, tops } = changeNav.current;
    if (!node || !followScroll.current) return;
    setCurrentChange(blockAtScroll(tops, node.scrollTop, CHANGE_READING_LINE));
  }, []);
  useEffect(() => {
    const node = rows.viewport;
    if (!node) return;
    followScroll.current = true;
    locate();
    const area = node.closest("[data-slot=scroll-area]") ?? node;
    const takeOver = () => { followScroll.current = true; };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const name of inputs) area.addEventListener(name, takeOver, { capture: true, passive: true });
    node.addEventListener("scroll", locate, { passive: true });
    return () => {
      for (const name of inputs) area.removeEventListener(name, takeOver, { capture: true });
      node.removeEventListener("scroll", locate);
    };
  }, [rows.viewport, diff.path, locate]);
  useEffect(() => {
    locate();
  }, [blockTops, locate]);
  const stepChange = useCallback((delta: number) => {
    const { viewport: node, tops, current } = changeNav.current;
    const target = stepBlock(current, delta, tops.length);
    if (!node || target === null) return;
    followScroll.current = false;
    changeNav.current.current = target;
    setCurrentChange(target);
    node.scrollTo({ top: jumpTop(tops[target], CHANGE_READING_LINE, Math.max(0, node.scrollHeight - node.clientHeight)) });
  }, []);
  useRegisterDiffNavigator(blockTops.length > 0 ? {
    hasPrevious: stepBlock(currentChange, -1, blockTops.length) !== null,
    hasNext: stepBlock(currentChange, 1, blockTops.length) !== null,
    step: stepChange,
  } : null);
  useEffect(() => {
    const onStep = (event: Event) => {
      const node = changeNav.current.viewport;
      if (!node || node.getClientRects().length === 0) return;
      stepChange((event as CustomEvent<number>).detail);
    };
    window.addEventListener(DIFF_STEP_EVENT, onStep);
    return () => window.removeEventListener(DIFF_STEP_EVENT, onStep);
  }, [stepChange]);
  const { id: matchId, line: matchLine, start: matchStart, end: matchEnd } = search?.active ?? {};
  const pendingJump = useRef<"requested" | "waitingForRow" | null>(null);
  const viewport = rows.viewport;

  useLayoutEffect(() => {
    pendingJump.current = matchId === undefined ? null : "requested";
    if (matchId !== undefined) followScroll.current = true;
  }, [viewport, matchId, matchLine, matchStart, matchEnd, search?.navigationId, diff.path, split]);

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
      const top = searchOffsets?.[index] ?? index * DIFF_ROW_HEIGHT;
      viewport.scrollTo({ top: Math.max(0, top - viewport.clientHeight / 2) });
    }
  });
  // Picks belong to one diff; a reloaded diff starts with none.
  const [picks, setPicks] = useState<{ diff: FileDiff; set: ReadonlySet<number>; anchor: number | null }>(
    () => ({ diff, set: NO_PICKS, anchor: null }),
  );
  const picked = picks.diff === diff ? picks.set : NO_PICKS;
  const anchor = picks.diff === diff ? picks.anchor : null;
  const drag = useRef<{ base: ReadonlySet<number>; from: number; adding: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDiscard, setConfirmDiscard] = useState<{ diff: FileDiff; indices: number[] } | null>(null);
  const confirmDiscard = pendingDiscard?.diff === diff ? pendingDiscard.indices : null;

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
    const measure = () => {
      const pre = node.querySelector("pre");
      const width = pre?.clientWidth || node.clientWidth;
      setPaneWidth((current) => (current === width ? current : width));
      if (!pre) return;
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return;
      context.font = getComputedStyle(pre).font;
      const measured = context.measureText("0").width;
      if (measured > 0) setCh((current) => (Math.abs(current - measured) < 0.05 ? current : measured));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [rows.viewport, split]);

  function setPicked(set: ReadonlySet<number>, nextAnchor: number | null) {
    setPicks({ diff, set, anchor: nextAnchor });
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
    if (!current || (event.buttons & 1) === 0) return;
    const next = new Set(current.base);
    for (const item of changeRange(diff.lines, current.from, index)) {
      if (current.adding) next.add(item);
      else next.delete(item);
    }
    setPicked(next, current.from);
  }

  async function run(action: LineAction, indices: number[]) {
    if (!lineActions || indices.length === 0) return;
    setBusy(true);
    try {
      if (await lineActions.onApply(action, lineRefs(diff.lines, indices))) setPicked(NO_PICKS, null);
    } finally {
      setBusy(false);
    }
  }

  function request(action: LineAction, indices: number[]) {
    if (action === "discard") setConfirmDiscard({ diff, indices });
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

  function gutterClass(index: number) {
    const selectable = Boolean(lineActions) && isChange(diff.lines[index]);
    return cn(
      "select-none",
      selectable && "cursor-pointer hover:bg-diff-hunk/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      picked.has(index) && "bg-diff-hunk/25",
    );
  }

  function lineText(index: number, wrap = false) {
    return (
      <DiffLineText
        spans={styleSpans(lineSpans[index] ?? [], syntax?.[index])}
        kind={diff.lines[index].kind}
        wrap={wrap}
        matches={search?.byLine.get(index)}
        active={search?.active?.id}
      />
    );
  }

  function hunkActions(index: number) {
    const hunkLines = hunks.get(index);
    if (!lineActions || !hunkLines?.length) return null;
    return (
      <span className="sticky right-2 ml-auto flex shrink-0 gap-1 pl-4 font-sans">
        <HunkButton disabled={busy} onClick={() => request(forward, hunkLines)}>
          {t(forward === "stage" ? "git-files.stageHunk" : "git-files.unstageHunk")}
        </HunkButton>
        {lineActions.allowDiscard ? (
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
          "grid h-5 grid-cols-[3rem_1.25rem_minmax(0,1fr)] px-2",
          rowTone(line, highlighted),
          picked.has(index) && "shadow-[inset_3px_0_0_var(--diff-hunk)]",
        )}
      >
        <span className={cn("col-span-2 grid grid-cols-[3rem_1.25rem]", gutterClass(index))} {...gutterProps(index)}>
          <span className="pr-2 text-right text-muted-foreground/70 tabular-nums">
            {line.kind === "hunk" ? "" : (line.newLineno ?? line.oldLineno ?? "")}
          </span>
          <span className={cn("text-center", markerTone(line))}>{marker(line)}</span>
        </span>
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
      return <span className={cn("h-full min-h-5 bg-muted/30", side === "right" && "border-l border-border")} />;
    }
    const line = diff.lines[index];
    return (
      <span
        className={cn(
          "grid h-full min-h-5 min-w-0 grid-cols-[3rem_1.25rem_minmax(0,1fr)] items-start",
          rowTone(line, highlighted),
          picked.has(index) && "shadow-[inset_3px_0_0_var(--diff-hunk)]",
          side === "right" && "border-l border-border",
        )}
      >
        <span
          className={cn("col-span-2 grid grid-cols-[3rem_1.25rem] self-start", gutterClass(index))}
          {...gutterProps(index)}
        >
          <span className="pr-2 text-right text-muted-foreground/70 tabular-nums">
            {(side === "left" ? line.oldLineno : line.newLineno) ?? ""}
          </span>
          <span className={cn("text-center", markerTone(line))}>{marker(line)}</span>
        </span>
        {lineText(index, true)}
      </span>
    );
  }

  function splitRow(row: SplitRow, key: number) {
    if (row.kind === "hunk") {
      return (
        <div key={key} className="flex h-5 items-center bg-muted/50 px-2 text-diff-hunk">
          <span className="w-[4.25rem] shrink-0" />
          <span className="min-w-0 flex-1 truncate">{hunkLabel(diff.lines[row.index].content)}</span>
          {hunkActions(row.index)}
        </div>
      );
    }
    return (
      <div
        key={key}
        className="grid min-h-5 w-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)] px-2"
        style={splitHeights ? { height: splitHeights[key] } : undefined}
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
          {lineActions.allowDiscard ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => request("discard", [...picked])}>
              {t("git-files.discardLines")}
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => setPicked(NO_PICKS, null)}>
            {t("git-files.clear")}
          </Button>
        </div>
      ) : null}
      <ScrollArea className="min-h-0 flex-1" gutter={false} viewportRef={rows.viewportRef} viewportClassName="[overflow-anchor:none]">
        <pre
          className={cn("font-mono text-[12px] leading-5 [tab-size:4]", pairs && "w-full")}
          style={pairs ? undefined : { minWidth: `calc(${DIFF_GUTTER} + ${widest}ch)` }}
        >
          <div className="transition-none" style={{ height: rows.before }} />
          {pairs
            ? pairs.slice(rows.start, rows.end).map((row, offset) => splitRow(row, rows.start + offset))
            : diff.lines.slice(rows.start, rows.end).map((_, offset) => unifiedRow(rows.start + offset))}
          <div className="transition-none" style={{ height: rows.after }} />
          {diff.truncated ? (
            <div className="px-3 py-2 text-muted-foreground">{t("git-files.truncated")}</div>
          ) : null}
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

function markerTone(line: DiffLine) {
  if (line.kind === "add") return "text-diff-add";
  if (line.kind === "delete") return "text-diff-del";
  return undefined;
}

function marker(line: DiffLine) {
  if (line.kind === "add") return "+";
  if (line.kind === "delete") return "-";
  return line.kind === "hunk" ? "" : " ";
}

function DiffLineText({ spans, kind, wrap, matches = [], active }: { spans: StyledSpan[]; kind: string; wrap?: boolean; matches?: TextMatch[]; active?: number }) {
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
    <span className={cn("min-w-0", wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre")}>
      {body.every((part) => part === null) ? " " : body}
    </span>
  );
}
