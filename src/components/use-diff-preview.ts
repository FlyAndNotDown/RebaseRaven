import { useMemo, useState } from "react";
import { changeStarts, lineEndingPreview } from "@/lib/diff-preview";
import { isChange } from "@/lib/diff-select";
import type { FileDiff } from "@/types/diff";

export function useDiffPreview(source: FileDiff | null) {
  const endings = useMemo(() => source && lineEndingPreview(source), [source]);
  const [hiddenFor, setHiddenFor] = useState<FileDiff | null>(null);
  const hidden = !!endings && hiddenFor === source;
  const diff = hidden ? endings.diff : source;
  const starts = useMemo(() => diff ? changeStarts(diff.lines) : [], [diff]);
  const [target, setTarget] = useState<{ diff: FileDiff; index: number }>();
  const index = target && target.diff === diff ? target.index : -1;
  const line: number | undefined = starts[index];
  const end = useMemo(() => {
    if (!diff || line === undefined) return 0;
    let i = line;
    while (isChange(diff.lines[i])) i++;
    return i;
  }, [diff, line]);
  if (!diff) return null;
  return {
    diff, hidden, direction: endings?.direction,
    toggle: () => setHiddenFor(hidden ? null : source),
    starts, index, line, end,
    move: (step: number) => setTarget(previous => {
      const current = previous?.diff === diff ? previous.index : -1;
      const next = current + step;
      return next < 0 || next >= starts.length ? previous : { diff, index: next };
    }),
  };
}
