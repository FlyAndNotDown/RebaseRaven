import { createContext, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode, type RefObject } from "react";
import { Maximize2Icon, Minimize2Icon, CaseSensitiveIcon, ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HoverTip } from "@/components/ui/tooltip";
import { useTextSearch } from "@/lib/use-text-search";
import type { FileDiff } from "@/types/diff";
import { matchAt, type TextIndex, type TextMatch } from "@/lib/text-search";
import { formatCombo, isComposingKey } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useDiffPreview } from "./use-diff-preview";

interface SearchState {
  preview: ReturnType<typeof useDiffPreview>;
  open: boolean;
  query: string;
  matchCase: boolean;
  matches: TextIndex;
  pending: boolean;
  active: TextMatch | undefined;
  navigationId: number;
  show: () => void;
  close: () => void;
  change: (value: string) => void;
  toggleCase: () => void;
  step: (delta: number) => void;
}

const ExpandContext = createContext<{ expanded: boolean; toggle: () => void } | null>(null);
export const useDiffExpanded = () => useContext(ExpandContext)?.expanded ?? false;
const SearchContext = createContext<SearchState | null>(null);
export const useDiffSearch = () => useContext(SearchContext);

function visibleSearchTarget(node: HTMLElement) {
  return node.getClientRects().length > 0 && !node.closest('[inert], [aria-hidden="true"]') && getComputedStyle(node).visibility !== "hidden";
}

export function DiffSearchScope({ lines, children, enabled = true, className, onOpen }: {
  lines: string[] | FileDiff | null;
  children: ReactNode;
  enabled?: boolean;
  className?: string;
  onOpen?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const savedPosition = useRef<{ viewport: HTMLElement; top: number; left: number } | null>(null);
  function toggle() {
    if (!expanded) {
      const viewport = root.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
      if (viewport) savedPosition.current = { viewport, top: viewport.scrollTop, left: viewport.scrollLeft };
    }
    setExpanded(!expanded);
  }
  // Keep keyboard navigation out of the panes hidden under the expanded diff.
  useLayoutEffect(() => {
    if (!expanded || !root.current) return;
    const hidden: HTMLElement[] = [];
    let panel = root.current.closest('[data-slot="resizable-panel"]');
    while (panel?.parentElement) {
      for (const sibling of panel.parentElement.children) {
        if (sibling !== panel && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          hidden.push(sibling);
        }
      }
      panel = panel.parentElement.closest('[data-slot="resizable-panel"]');
    }
    return () => { for (const sibling of hidden) sibling.inert = false; };
  }, [expanded]);
  // Keep the existing viewer mounted. A larger viewport can clamp both scroll offsets.
  useLayoutEffect(() => {
    const saved = savedPosition.current;
    if (expanded || !saved) return;
    savedPosition.current = null;
    if (root.current?.contains(saved.viewport)) {
      saved.viewport.scrollTop = saved.top;
      saved.viewport.scrollLeft = saved.left;
    }
  }, [expanded]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [position, setPosition] = useState(0);
  const [navigationId, requestNavigation] = useReducer((id: number) => id + 1, 0);
  const preview = useDiffPreview(enabled && !Array.isArray(lines) ? lines : null, navigationId);
  const { matches, pending } = useTextSearch(enabled && open ? preview?.diff ?? lines : null, query, matchCase);
  const active = matchAt(matches, Math.min(position, matches.length - 1));
  const show = () => {
    onOpen?.();
    requestNavigation();
    setOpen(true);
    const input = root.current?.querySelector<HTMLInputElement>('[role="search"] input');
    input?.focus();
    input?.select();
  };
  const close = () => { setOpen(false); root.current?.focus({ preventScroll: true }); };
  const step = (delta: number) => {
    if (!matches.length) return;
    setPosition((value) => (Math.min(value, matches.length - 1) + delta + matches.length) % matches.length);
    requestNavigation();
  };

  useEffect(() => {
    if (!enabled && !expanded) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.altKey) return;
      const find = enabled && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f";
      const next = open && event.key === "F3" && !event.ctrlKey && !event.metaKey;
      const dismiss = (expanded || open) && event.key === "Escape" && !event.ctrlKey && !event.metaKey;
      const navigate = preview && preview.starts.length > 1 && event.key === "F7" && !event.ctrlKey && !event.metaKey;
      if (!find && !next && !dismiss && !navigate) return;
      const node = root.current;
      if (!node || !visibleSearchTarget(node)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[role="menu"]')) return;
      if (navigate && target?.closest('input, textarea, [contenteditable="true"]')) return;
      if (dismiss && target && !node.contains(target) && target.closest('input, textarea, [contenteditable="true"], [role="listbox"]')) return;
      const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(visibleSearchTarget).at(-1);
      if (dialog && !dialog.contains(node)) return;
      if (dismiss && expanded && !(enabled && open)) {
        if (target?.closest('[role="search"]') && target.closest("[data-diff-search]") !== node) return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        root.current?.querySelector<HTMLButtonElement>("[data-expand-diff]")?.focus({ preventScroll: true });
        return;
      }
      const scopes = Array.from((dialog ?? document).querySelectorAll<HTMLElement>("[data-diff-search]")).filter(visibleSearchTarget);
      const focused = target?.closest("[data-diff-search]");
      if ((focused ?? scopes.at(-1)) !== node) return;
      event.preventDefault();
      event.stopPropagation();
      if (navigate) preview.move(event.shiftKey ? -1 : 1);
      else if (dismiss) close();
      else if (find) show();
      else step(event.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });

  return <SearchContext.Provider value={!enabled ? null : { preview, open, query, matchCase, matches, pending, active, navigationId, show, close,
    change: value => {setQuery(value); setPosition(0); requestNavigation();}, toggleCase: () => {setMatchCase(value => !value); setPosition(0); requestNavigation();}, step }}>
    <ExpandContext.Provider value={{ expanded, toggle }}>
      <div ref={root} tabIndex={-1} data-diff-search={enabled ? "" : undefined}
        data-expanded-diff={expanded ? "" : undefined}
        className={cn("flex min-h-0 min-w-0 flex-col outline-none @container/diff", className,
          expanded && "fixed inset-0 z-40 bg-background")}>{children}</div>
    </ExpandContext.Provider>
  </SearchContext.Provider>;
}

export function DiffExpandButton({ split }: { split: boolean }) {
  const { t } = useTranslation();
  const frame = useContext(ExpandContext);
  if (!frame) return null;
  const label = t(frame.expanded ? "git-files.restoreDiff" : "git-files.expandDiff");
  const Icon = frame.expanded ? Minimize2Icon : Maximize2Icon;
  return <HoverTip label={frame.expanded ? label + " (Esc)" : split ? t("git-files.expandSplitHint") : label}>
    <Button type="button" variant="ghost" size="icon-xs" data-expand-diff="" aria-label={label} onClick={frame.toggle}
      className={split && !frame.expanded ? "@[28rem]/diff:@max-[40rem]/diff:w-auto @[28rem]/diff:@max-[40rem]/diff:bg-muted @[28rem]/diff:@max-[40rem]/diff:px-1.5" : undefined}>
      <Icon />
      {split && !frame.expanded && <span className="ml-1 hidden text-xs @[28rem]/diff:@max-[40rem]/diff:inline">{t("git-files.expand")}</span>}
    </Button>
  </HoverTip>;
}

export function DiffSearchButton() {
  const { t } = useTranslation();
  const search = useDiffSearch();
  if (!search) return null;
  const label = t("git-files.search.find");
  return <HoverTip label={`${label} (${formatCombo({key:"f",mod:true})})`}><Button type="button" variant={search.open ? "secondary" : "ghost"} size="icon-xs" aria-label={label} aria-pressed={search.open} onClick={search.show}><SearchIcon /></Button></HoverTip>;
}

export function DiffSearchBar() {
  const { t } = useTranslation();
  const search = useDiffSearch();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {if (search?.open) inputRef.current?.focus();}, [search?.open]);
  if (!search?.open) return null;
  return <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-muted/25 px-2" role="search" aria-label={t("git-files.search.find")}>
    <SearchIcon className="mx-1 size-3.5 shrink-0 text-muted-foreground" />
    <Input ref={inputRef} value={search.query} onChange={event => search.change(event.target.value)} aria-label={t("git-files.search.find")} placeholder={t("git-files.search.placeholder")} className="h-7 min-w-16 flex-1 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0" onKeyDown={event => {
      if (isComposingKey(event.nativeEvent)) return;
      if (event.key === "Escape") {event.preventDefault(); event.stopPropagation(); search.close();}
      else if (event.key === "Enter") {event.preventDefault(); event.stopPropagation(); search.step(event.shiftKey ? -1 : 1);}
    }} />
    <span role="status" aria-live="polite" aria-busy={search.pending} className="shrink-0 px-2 text-[11px] text-muted-foreground tabular-nums">{search.pending ? "…" : search.query && !search.matches.length ? t("git-files.search.noMatches") : `${search.active ? search.active.id + 1 : 0} / ${search.matches.length}`}</span>
    <SearchAction label={t("git-files.search.matchCase")} pressed={search.matchCase} onClick={search.toggleCase}><CaseSensitiveIcon /></SearchAction>
    <SearchAction label={t("git-files.search.previous")} disabled={!search.matches.length} onClick={() => search.step(-1)}><ChevronUpIcon /></SearchAction>
    <SearchAction label={t("git-files.search.next")} disabled={!search.matches.length} onClick={() => search.step(1)}><ChevronDownIcon /></SearchAction>
    <SearchAction label={t("git-files.search.close")} onClick={search.close}><XIcon /></SearchAction>
  </div>;
}

function SearchAction({ label, pressed, disabled, onClick, children }: {label: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode}) {
  return <HoverTip label={label}><Button type="button" variant={pressed ? "secondary" : "ghost"} size="icon-xs" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</Button></HoverTip>;
}

/** Editable merge results use native text selection without changing their contents. */
export function DiffSearchSelection({ editor, text }: {editor: RefObject<HTMLTextAreaElement | null>; text: string}) {
  const search = useDiffSearch();
  const { line, start, end } = search?.active ?? {};
  useLayoutEffect(() => {
    const node = editor.current;
    if (!node || line === undefined || start === undefined || end === undefined) return;
    const lines = text.split("\n");
    const offset = lines.slice(0, line).reduce((sum, textLine) => sum + textLine.length + 1, 0);
    node.setSelectionRange(offset + start, offset + end);
    node.scrollTo({top: Math.max(0, line * 20 - node.clientHeight / 2)});
  }, [editor, line, start, end, text, search?.navigationId]);
  return null;
}
