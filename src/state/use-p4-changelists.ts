import type { useP4Workspace } from "./use-p4-workspace";
import type { P4ContextValue } from "./p4-context";
import { LoginCancelled } from "./p4-requests";
import { t } from "@/i18n";
import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { pendingChangeDescription, savePendingDescription, sameP4Connection } from "@/state/p4-session";
import type { P4SubmitSelection } from "@/types/p4";

type ChangeOptions = Pick<ReturnType<typeof useP4Workspace>,
  "sessionRef" | "mutate" | "guard" | "updateSession" | "reloadPending" | "refreshAfterMutation" | "report"
>;

export function useP4Changelists({
  sessionRef, mutate, guard, updateSession, reloadPending, refreshAfterMutation, report,
}: ChangeOptions) {
  const { submitChange, submitShelf } = useMemo<Pick<P4ContextValue, "submitChange" | "submitShelf">>(() => {
    async function submit(command: typeof p4Api.submit, changeId: string, description: string, selection: P4SubmitSelection) {
      const current = sessionRef.current;
      if (!current || !description.trim()) return false;
      return mutate(current, t("p4.submitting"), changeId, async (id) => {
        try {
          await guard(current.connection, () => command(current.connection, changeId, description, selection));
        } catch (error) {
          // A rejected default submit can leave files in a new numbered changelist.
          await reloadPending(current).catch(() => {});
          report(error);
          return false;
        }
        // A failed refresh cannot undo an accepted submit or make it safe to retry.
        try {
          await reloadPending(current, { selectId: current.selectedChange === changeId ? "default" : undefined, activityId: id });
          toast.success(t("p4.submitted"));
        } catch (error) {
          if (error instanceof LoginCancelled) toast.success(t("p4.submitted"));
          else toast.warning(t("p4.submitted"), { description: t("p4.pendingRefreshFailed", { message: errorMessage(error) }) });
        }
        return true;
      }, () => false);
    }
    return {
      submitChange: (...args) => submit(p4Api.submit, ...args),
      submitShelf: (...args) => submit(p4Api.submitShelf, ...args),
    };
  }, [sessionRef, mutate, guard, reloadPending, report]);

  const saveChange = useCallback(async (changeId: string, description: string) => {
    const current = sessionRef.current;
    if (!current || !description.trim()) return false;
    const descriptionAtStart = pendingChangeDescription(current, changeId);
    return mutate(current, t("p4.savingChangelist"), changeId, async () => {
      try {
        const saved = await guard(current.connection, () =>
          p4Api.saveChange(current.connection, changeId, description),
        );
        updateSession(current.tabId, (latest) => sameP4Connection(latest.connection, current.connection)
          ? savePendingDescription(latest, changeId, description, descriptionAtStart)
          : latest);
        toast.success(changeId === "default" ? t("p4.createdChange", { id: saved }) : t("p4.descriptionSaved"));
        await refreshAfterMutation(current, current.selectedChange === changeId ? saved : undefined);
        return true;
      } catch (caught) {
        report(caught);
        return false;
      }
    }, () => false);
  }, [sessionRef, mutate, guard, updateSession, refreshAfterMutation, report]);

  const createChange = useCallback(
    async (description: string) => {
      const current = sessionRef.current;
      if (!current) return false;
      return mutate(current, t("p4.creatingChangelist"), undefined, async () => {
        try {
          const saved = await guard(current.connection, () => p4Api.newChange(current.connection, description));
          toast.success(t("p4.createdChange", { id: saved }));
          await refreshAfterMutation(current, saved);
          return true;
        } catch (caught) {
          report(caught);
          return false;
        }
      }, () => false);
    },
    [sessionRef, mutate, guard, refreshAfterMutation, report],
  );

  const deleteChange = useCallback(async (changeId: string) => {
    const current = sessionRef.current;
    if (!current) return false;
    return mutate(current, t("p4.deletingChangelist"), changeId, async () => {
      try {
        await guard(current.connection, () => p4Api.deleteChange(current.connection, changeId));
        await refreshAfterMutation(current, "default");
        toast.success(t("p4.deletedChange", { id: changeId }));
        return true;
      } catch (caught) {
        report(caught);
        return false;
      }
    }, () => false);
  }, [sessionRef, mutate, guard, refreshAfterMutation, report]);

  return { submitChange, submitShelf, saveChange, createChange, deleteChange };
}
