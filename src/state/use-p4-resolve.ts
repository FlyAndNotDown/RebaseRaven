import type { useP4Workspace } from "./use-p4-workspace";
import { t } from "@/i18n";
import { useCallback } from "react";
import { toast } from "sonner";
import { depotBase, p4Api } from "@/lib/p4";

type ResolveOptions = Pick<ReturnType<typeof useP4Workspace>,
  "sessionRef" | "guard" | "mutate" | "report" | "refreshFiles" | "recoverFiles"
>;

export function useP4Resolve({
  sessionRef, guard, mutate, report, refreshFiles, recoverFiles,
}: ResolveOptions, mergeTool: string) {
  const resolveAccept = useCallback(
    async (path: string, mode: "yours" | "theirs" | "merge") => {
      const current = sessionRef.current;
      if (!current) return false;
      const label = mode === "yours" ? t("p4.acceptingYours") : mode === "theirs" ? t("p4.acceptingTheirs") : t("p4.merging");
      return mutate(current, label, depotBase(path), async () => {
        try {
          await guard(current.connection, () => p4Api.resolveAccept(current.connection, path, mode));
          toast.success(mode === "merge" ? t("p4.merged") : mode === "yours" ? t("p4.acceptedYours") : t("p4.acceptedTheirs"));
          await refreshFiles(current, { selectId: current.selectedChange, touched: [path] });
          return true;
        } catch (caught) {
          await recoverFiles(current);
          report(caught);
          return false;
        }
      }, () => false);
    },
    [sessionRef, mutate, guard, refreshFiles, recoverFiles, report],
  );

  const manualResolveExternal = useCallback(async (path: string, text: string, fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("git-files.openMergeTool"), depotBase(path), async () => {
      return await guard(current.connection, () => p4Api.manualResolveExternal(current.connection, path, text, fingerprint, mergeTool));
    });
  }, [guard, mutate, mergeTool, sessionRef]);

  const manualResolveApply = useCallback(async (path: string, text: string, fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("p4.merging"), depotBase(path), async () => {
      try {
        await guard(current.connection, () => p4Api.manualResolveApply(current.connection, path, text, fingerprint));
        toast.success(t("p4.merged"));
      } finally {
        await refreshFiles(current);
      }
    });
  }, [sessionRef, mutate, guard, refreshFiles]);

  return { manualResolveApply, manualResolveExternal, resolveAccept };
}
