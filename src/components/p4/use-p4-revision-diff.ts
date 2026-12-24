import { useMemo } from "react";
import { useDiffRequest } from "@/state/use-diff-request";
import { useP4Pick } from "@/state/p4-context";
import type { P4File } from "@/types/p4";

export function useP4RevisionDiff(file?: P4File) {
  const { revisionDiff } = useP4Pick(["revisionDiff"]);
  const path = file?.depotPath;
  const rev = file?.rev;
  const load = useMemo(() => path && rev ? () => revisionDiff(path, rev) : null, [path, rev, revisionDiff]);
  const { result, loading, retry } = useDiffRequest(load);
  return { result, loading, retry, diff: result?.status === "ready" ? result.diff : null };
}
