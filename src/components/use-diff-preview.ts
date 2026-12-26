import { useMemo, useState } from "react";
import { lineEndingPreview } from "@/lib/diff-preview";
import type { FileDiff } from "@/types/diff";

export function useDiffPreview(source: FileDiff | null) {
  const endings = useMemo(() => source && lineEndingPreview(source), [source]);
  const [hiddenFor, setHiddenFor] = useState<FileDiff | null>(null);
  const hidden = !!endings && hiddenFor === source;
  const diff = hidden ? endings.diff : source;
  if (!diff) return null;
  return {
    diff, hidden, direction: endings?.direction,
    toggle: () => setHiddenFor(hidden ? null : source),
  };
}
