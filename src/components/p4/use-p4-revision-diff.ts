import { useMemo } from "react";
import { useReadRequest } from "@/state/use-read-request";
import { useP4Pick } from "@/state/p4-context";
import type { P4File } from "@/types/p4";

export function useP4RevisionDiff(file?: P4File) {
  const { revisionDiff } = useP4Pick(["revisionDiff"]);
  const path = file?.depotPath;
  const rev = file?.rev;
  const load = useMemo(() => path && rev ? (signal: AbortSignal) => revisionDiff(path, rev, signal) : null, [path, rev, revisionDiff]);
  const { result, loading, retry } = useReadRequest(load);
  return { result, loading, retry, diff: result?.status === "ready" ? result.value : null };
}
