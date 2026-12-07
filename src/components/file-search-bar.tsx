import { useEffect, useRef, type ReactNode } from "react";
import { CaseSensitiveIcon, ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HoverTip } from "@/components/ui/tooltip";
import { useTranslation } from "@/i18n";
import { isComposingKey } from "@/lib/shortcuts";

/**
 * Filter/search bar for file lists, styled after the diff search bar.
 * `ns` selects the translation group; it must define find, placeholder,
 * matchCase, previous, next, close and noMatches keys.
 */
export function FileSearchBar({
  ns,
  query,
  onQueryChange,
  matchCase,
  onToggleCase,
  position,
  total,
  onStep,
  onClose,
}: {
  ns: string;
  query: string;
  onQueryChange: (value: string) => void;
  matchCase: boolean;
  onToggleCase: () => void;
  /** Zero-based index of the active match; -1 when there is no active match. */
  position: number;
  total: number;
  onStep: (delta: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-muted/25 px-2" role="search" aria-label={t(`${ns}.find`)}>
      <SearchIcon className="mx-1 size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        aria-label={t(`${ns}.find`)}
        placeholder={t(`${ns}.placeholder`)}
        className="h-7 min-w-16 flex-1 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
        onKeyDown={(event) => {
          if (isComposingKey(event.nativeEvent)) return;
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
          else if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); onStep(event.shiftKey ? -1 : 1); }
        }}
      />
      <span role="status" aria-live="polite" className="shrink-0 px-2 text-[11px] text-muted-foreground tabular-nums">
        {query.trim() && !total ? t(`${ns}.noMatches`) : `${position >= 0 ? position + 1 : 0} / ${total}`}
      </span>
      <SearchAction label={t(`${ns}.matchCase`)} pressed={matchCase} onClick={onToggleCase}><CaseSensitiveIcon /></SearchAction>
      <SearchAction label={t(`${ns}.previous`)} disabled={!total} onClick={() => onStep(-1)}><ChevronUpIcon /></SearchAction>
      <SearchAction label={t(`${ns}.next`)} disabled={!total} onClick={() => onStep(1)}><ChevronDownIcon /></SearchAction>
      <SearchAction label={t(`${ns}.close`)} onClick={onClose}><XIcon /></SearchAction>
    </div>
  );
}

function SearchAction({ label, pressed, disabled, onClick, children }: { label: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <HoverTip label={label}><Button type="button" variant={pressed ? "secondary" : "ghost"} size="icon-xs" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</Button></HoverTip>;
}
