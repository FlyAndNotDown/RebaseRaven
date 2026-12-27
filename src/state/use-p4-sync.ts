import { useCallback } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { isCancelled } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { p4SyncNotice } from "@/lib/p4-output-notice";
import type { P4GetRevision } from "@/types/p4";
import type { useP4Workspace } from "./use-p4-workspace";
import { useActivityActions } from "./activity-context";

type SyncOptions = Pick<ReturnType<typeof useP4Workspace>,
  "sessionRef" | "cache" | "lockMutation" | "guard" | "refreshFiles" | "recoverFiles" | "reloadPending" | "bumpFiles" | "report"
>;

export function useP4Sync({
  sessionRef, cache, lockMutation, guard, refreshFiles, recoverFiles, reloadPending, bumpFiles, report,
}: SyncOptions, autoResolve: boolean) {
  const { runActivity } = useActivityActions();
  const run = useCallback(async (task:
    | { kind: "latest"; paths: string[] }
    | { kind: "revision"; request: P4GetRevision; onActivity?: (id: string) => void }
  ) => {
    const preview = task.kind === "revision" && task.request.preview;
    const label = task.kind === "latest" ? t("p4.gettingLatest")
      : t(preview ? "p4.previewingRevision" : "p4.gettingRevision");
    const current = sessionRef.current;
    if (!current) return null;
    const release = lockMutation(current);
    if (!release) return null;
    try {
      const result = await guard(current.connection, () =>
        runActivity(label, current.connection.client, async id => {
          // A reservation may finish after a close or reconnect, even at the same root.
          if (cache.current.get(current.tabId)?.connection !== current.connection) return null;
          if (task.kind === "latest") return p4Api.sync(current.connection, task.paths, id, autoResolve);
          task.onActivity?.(id);
          return { output: await p4Api.getRevision(current.connection, task.request, id), autoResolve: null };
        }, true, current.tabId),
      );
      if (!result) return null;
      const { output, autoResolve: resolved } = result;
      if (!preview) {
        const notice = p4SyncNotice(output, resolved);
        toast[notice.kind](notice.message);
        await refreshFiles(current);
      }
      return typeof output === "string" ? output : output.failed ? null : "";
    } catch (caught) {
      if (isCancelled(caught)) {
        const value = task.kind === "latest" ? t("p4.getLatest") : t(preview ? "p4.preview" : "p4.getRevision");
        toast.info(t("operations.cancelled", { value }));
        // A stalled server must not keep the mutation locked while checking for partial updates.
        if (!preview) {
          bumpFiles(current);
          void reloadPending(current, { quiet: true }).catch(() => {});
        }
        return null;
      }
      if (!preview) await recoverFiles(current);
      report(caught);
      if (task.kind === "revision") throw caught;
      return null;
    } finally {
      release();
    }
  }, [sessionRef, cache, lockMutation, runActivity, bumpFiles, autoResolve, guard, reloadPending, refreshFiles, recoverFiles, report]);

  const sync = useCallback(async (paths: string[] = []) => {
    await run({ kind: "latest", paths });
  }, [run]);

  const getRevision = useCallback((request: P4GetRevision, onActivity?: (id: string) => void) =>
    run({ kind: "revision", request, onActivity }), [run]);

  return { sync, getRevision };
}
