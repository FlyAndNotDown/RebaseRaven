import { useImperativeHandle, useState, type Ref } from "react";
import { SearchIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isComposingKey } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export type HistoryFilterHandle = { clear: () => void };

/** Keep the draft local so typing does not redraw the tree or restart a history read. */
export function HistoryFilter({
  placeholder, help, className, onApply, ref,
}: {
  placeholder: string;
  help?: string;
  className?: string;
  onApply: (value: string) => void;
  ref?: Ref<HistoryFilterHandle>;
}) {
  const [query, setQuery] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  function clear() {
    setQuery("");
    onApply("");
  }
  useImperativeHandle(ref, () => ({ clear }));

  const input = (
    <Input
      value={query}
      onChange={event => setQuery(event.target.value)}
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
      className="h-7 pl-7"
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
    </div>
  );
}
