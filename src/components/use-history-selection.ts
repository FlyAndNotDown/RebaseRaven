import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

type Selection = { revs: string[]; ids: string[]; anchor: string };

export function useHistorySelection<T extends { id: string }>(
  visible: T[], historyRevs: string[], selectedId: string | null, selectCommit: (id: string) => Promise<void>,
) {
  // The session replaces its revision list on filter changes, not pagination.
  const [selection, setSelection] = useState<Selection>();
  const local = selection?.revs === historyRevs ? selection : undefined;
  const effectiveSelection = useMemo(
    () => local?.ids.length ? local.ids : selectedId ? [selectedId] : [],
    [local, selectedId],
  );
  const anchor = local?.anchor ?? selectedId;
  const current = useRef({ visible, effectiveSelection, anchor, historyRevs });
  useLayoutEffect(() => {
    current.current = { visible, effectiveSelection, anchor, historyRevs };
  });

  const selectRows = useCallback((id: string, mode: "single" | "toggle" | "range") => {
    const { visible, effectiveSelection: base, anchor, historyRevs: revs } = current.current;
    if (mode === "toggle") {
      const ids = base.includes(id) ? base.filter(item => item !== id) : [...base, id];
      setSelection({ revs, ids, anchor: id });
      if (ids.length === 1) void selectCommit(ids[0]);
      return;
    }
    if (mode === "range" && anchor) {
      const start = visible.findIndex(commit => commit.id === anchor);
      const end = visible.findIndex(commit => commit.id === id);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        const ids = visible.slice(from, to + 1).map(commit => commit.id);
        setSelection({ revs, ids, anchor });
        return;
      }
    }
    setSelection({ revs, ids: [id], anchor: id });
    void selectCommit(id);
  }, [selectCommit]);

  const selectedCommits = useCallback(() => {
    const { visible, effectiveSelection } = current.current;
    const chosen = new Set(effectiveSelection);
    return visible.filter(commit => chosen.has(commit.id));
  }, []);

  return { effectiveSelection, selectRows, selectedCommits };
}
