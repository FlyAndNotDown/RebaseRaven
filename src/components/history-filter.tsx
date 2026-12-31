import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { CornerDownLeftIcon, SearchIcon, XIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isComposingKey } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export type HistoryFilterHandle = { clear: () => void };

/** Local lists filter immediately. Commit searches keep a draft until Enter. */
export function HistoryFilter({
  placeholder, help, className, onApply, applied, ref,
}: {
  placeholder: string;
  help?: string;
  className?: string;
  onApply: (value: string) => void;
  applied?: string;
  ref?: Ref<HistoryFilterHandle>;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const pending = applied !== undefined && !!query.trim() && query.trim() !== applied;
  function update(value: string) {
    if (applied === undefined || !value.trim()) onApply(value.trim());
  }
  function clear() {
    setQuery("");
    onApply("");
    field.current?.focus();
  }
  useImperativeHandle(ref, () => ({ clear }));

  const input = (
    <Input
      ref={field}
      value={query}
      onChange={event => {
        setQuery(event.target.value);
        if (!(event.nativeEvent as InputEvent).isComposing) update(event.target.value);
      }}
      onCompositionEnd={event => update(event.currentTarget.value)}
      onKeyDown={event => {
        if (isComposingKey(event.nativeEvent)) return;
        if (showHelp) setShowHelp(false);
        if (event.key === "Enter") {
          event.preventDefault();
          onApply(query.trim());
        } else if (event.key === "Escape") {
          event.preventDefault();
          clear();
        }
      }}
      placeholder={placeholder}
      aria-label={placeholder}
      className={cn("h-7 pl-7", query && (pending ? "pr-12" : "pr-7"))}
    />
  );
  return (
    <div className={cn("relative", className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      {help ? (
        <Tooltip open={showHelp} onOpenChange={setShowHelp}>
          <TooltipTrigger asChild>{input}</TooltipTrigger>
          <TooltipContent align="start" className="max-w-sm whitespace-pre-line">{help}</TooltipContent>
        </Tooltip>
      ) : input}
      {query && <div className="absolute inset-y-0 right-0.5 flex items-center gap-1 text-muted-foreground">
        {pending && <CornerDownLeftIcon className="size-3.5" aria-hidden />}
        <Button variant="ghost" size="icon-xs" aria-label={t("git.ui.clear_filter")} onClick={clear}><XIcon /></Button>
      </div>}
    </div>
  );
}
