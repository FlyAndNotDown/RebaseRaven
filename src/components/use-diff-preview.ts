import { useMemo, useState } from "react";
import { changeStarts, lineEndingPreview } from "@/lib/diff-preview";
import { isChange } from "@/lib/diff-select";
import type { FileDiff } from "@/types/diff";

export function useDiffPreview(source: FileDiff | null, navigationId: number) {
  const endings = useMemo(() => source && lineEndingPreview(source), [source]);
  const [preview, setPreview] = useState({ source, hidden: false, index: -1, navigationId });
  if (preview.source !== source) setPreview({ source, hidden: false, index: -1, navigationId });
  const hidden = !!endings && preview.hidden;
  const diff = hidden ? endings.diff : source;
  const starts = useMemo(() => diff ? changeStarts(diff.lines) : [], [diff]);
  const index = preview.index;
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
    toggle: () => setPreview({ source, hidden: !hidden, index: -1, navigationId }),
    ownsScroll: index >= 0 && preview.navigationId === navigationId,
    starts, index, line, end,
    move: (step: number) => setPreview(previous => {
      const next = previous.index + step;
      return next < 0 || next >= starts.length ? previous : { source, hidden, index: next, navigationId };
    }),
  };
}
