import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

type Selection = { scope: object; ids: string[]; anchor: string | null };

// Index the visible page on demand, stopping at the last requested row.
function positions<T extends { id: string }>(visible: T[]) {
  const index = new Map<string, number>();
  let next = 0;
  return (id: string) => {
    if (index.has(id)) return index.get(id)!;
    while (next < visible.length) {
      const i = next++;
      const key = visible[i].id;
      index.set(key, i);
      if (key === id) return i;
    }
    return -1;
  };
}

export function useHistorySelection<T extends { id: string }>(
  visible: T[], historyRevs: string[], selectedId: string | null, selectCommit: (id: string) => Promise<void>,
  closeCommit: () => void, search: object | null,
) {
  const scope = search ?? historyRevs;
  const position = useMemo(() => positions(visible), [visible]);
  const [selection, setSelection] = useState<Selection>();
  if (selection && selection.scope !== scope) setSelection(undefined);
  const local = selection?.scope === scope ? selection : undefined;
  const fallback = !local && !search && selectedId && position(selectedId) >= 0 ? selectedId : null;
  const effectiveSelection = useMemo(
    () => local?.ids ?? (fallback ? [fallback] : []),
    [local, fallback],
  );
  const anchor = local?.anchor ?? fallback;
  const current = useRef({ visible, effectiveSelection, anchor, scope, position });
  useLayoutEffect(() => {
    current.current = { visible, effectiveSelection, anchor, scope, position };
  });

  const selectRows = useCallback((id: string, mode: "single" | "toggle" | "range") => {
    const { visible, effectiveSelection: base, anchor, scope, position } = current.current;
    if (mode === "toggle") {
      const ids = base.includes(id) ? base.filter(item => item !== id) : [...base, id];
      setSelection({ scope, ids, anchor: ids.length ? id : null });
      if (!ids.length) closeCommit();
      else if (ids.length === 1) void selectCommit(ids[0]);
      return;
    }
    if (mode === "range" && anchor) {
      const start = position(anchor);
      const end = position(id);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        const ids = visible.slice(from, to + 1).map(commit => commit.id);
        setSelection({ scope, ids, anchor });
        return;
      }
    }
    setSelection({ scope, ids: [id], anchor: id });
    void selectCommit(id);
  }, [selectCommit, closeCommit]);

  const selectedCommits = useCallback(() => {
    const { visible, effectiveSelection, position } = current.current;
    return effectiveSelection.map(position).filter(i => i >= 0).sort((a, b) => a - b).map(i => visible[i]);
  }, []);

  return { effectiveSelection, selectRows, selectedCommits };
}
