import { useWindowedRows } from "./use-windowed-rows";

/** The viewport can also contain a single stream action above the padded list. */
export function useFileWindow<T>(files: readonly T[], rowHeight: number) {
  const rows = useWindowedRows(files.length, rowHeight, 12, 640);
  if (files.length < 80) return { visible: files, offset: 0 };
  return {
    viewportRef: rows.viewportRef,
    visible: files.slice(rows.start, rows.end),
    offset: rows.start,
    padding: { paddingTop: rows.before, paddingBottom: rows.after },
  };
}
