import { useCallback, useMemo, useState } from "react";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useP4Pick } from "@/state/p4-context";
import { useReadRequest } from "@/state/use-read-request";

/** File and directory history own their selection independently of the History pane. */
export function useP4HistoryDetail() {
  const { describeSubmitted } = useP4Pick(["describeSubmitted"]);
  const [selection, setSelection] = useState<{ id: string } | null>(null);
  const select = useCallback((id: string | null) => setSelection(id === null ? null : { id }), []);
  const load = useMemo(() => selection
    ? (signal: AbortSignal) => describeSubmitted(selection.id, signal)
    : null, [describeSubmitted, selection]);
  const { result, loading, retry } = useReadRequest(load);
  return {
    selected: selection?.id ?? null,
    detail: result?.status === "ready" ? result.value : null,
    error: result?.status === "error" ? p4DisplayError(result.error) : null,
    loading, select, retry,
  };
}
