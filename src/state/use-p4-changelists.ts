import type { useP4Workspace } from "./use-p4-workspace";
import type { P4ContextValue } from "./p4-context";
import { LoginCancelled } from "./p4-requests";
import { t } from "@/i18n";
import { useMemo } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { canDeletePendingChange, pendingChangeDescription, savePendingDescription, type P4Session } from "@/state/p4-session";
import type { P4Connection, P4SubmitSelection } from "@/types/p4";

type ChangeOptions = Pick<ReturnType<typeof useP4Workspace>,
  "bumpFiles" | "recoverFiles" | "sessionRef" | "mutate" | "guard" | "updateSession" | "reloadPending" | "refreshAfterMutation" | "report"
>;

type ChangeActions = Pick<P4ContextValue,
  "submitChange" | "submitShelf" | "createChange" | "saveChange" | "deleteChange" | "shelveSelected" | "deleteSelectedShelf"
>;

export function useP4Changelists({
  bumpFiles, recoverFiles, sessionRef, mutate, guard, updateSession, reloadPending, refreshAfterMutation, report,
}: ChangeOptions) {
  return useMemo<ChangeActions>(() => {
    async function submit(command: typeof p4Api.submit, changeId: string, description: string, selection: P4SubmitSelection) {
      const current = sessionRef.current;
      if (!current || !description.trim()) return false;
      return mutate(current, t("p4.submitting"), changeId, async (id) => {
        try {
          await guard(current.connection, () => command(current.connection, changeId, description, selection));
        } catch (error) {
          // A rejected default submit can leave files in a new numbered changelist.
          await recoverFiles(current);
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
        } finally {
          bumpFiles(current);
        }
        return true;
      }, () => false);
    }

    async function edit(owner: P4Session | null, label: string, detail: string | undefined, run: (session: P4Session) => Promise<void>) {
      if (!owner) return false;
      return mutate(owner, label, detail, async () => {
        try {
          await run(owner);
          return true;
        } catch (caught) {
          report(caught);
          return false;
        }
      }, () => false);
    }

    async function changeShelf(id: string, connection: P4Connection, remove: boolean) {
      const owner = sessionRef.current;
      if (owner?.connection !== connection || owner.selectedChange !== id || id === "default") return;
      const change = owner.pending.find(item => item.id === id);
      if (!change || (remove && !change.shelved)) return;
      const command = remove ? p4Api.deleteShelf : p4Api.shelve;
      const label = t(remove ? "p4.deletingShelf" : "p4.shelving");
      await edit(owner, label, id, async current => {
        await guard(connection, () => command(connection, id));
        toast.success(t(remove ? "p4.shelfDeleted" : "p4.shelved"));
        await refreshAfterMutation(current, { selectId: id });
      });
    }

    return {
      submitChange: (...args) => submit(p4Api.submit, ...args),
      submitShelf: (...args) => submit(p4Api.submitShelf, ...args),
      shelveSelected: (id, connection) => changeShelf(id, connection, false),
      deleteSelectedShelf: (id, connection) => changeShelf(id, connection, true),
      async saveChange(id, description) {
        if (!description.trim()) return false;
        return edit(sessionRef.current, t("p4.savingChangelist"), id, async current => {
          const { connection, tabId, selectedChange } = current;
          const previous = pendingChangeDescription(current, id);
          const saved = await guard(connection, () => p4Api.saveChange(connection, id, description));
          updateSession(tabId, latest => latest.connection === connection
            ? savePendingDescription(latest, id, description, previous)
            : latest);
          toast.success(id === "default" ? t("p4.createdChange", { id: saved }) : t("p4.descriptionSaved"));
          await refreshAfterMutation(current, { selectId: selectedChange === id ? saved : undefined });
        });
      },
      createChange: description => edit(sessionRef.current, t("p4.creatingChangelist"), undefined, async current => {
        const id = await guard(current.connection, () => p4Api.newChange(current.connection, description));
        toast.success(t("p4.createdChange", { id }));
        await refreshAfterMutation(current, { selectId: id });
      }),
      async deleteChange(id, connection) {
        const owner = sessionRef.current;
        if (owner?.connection !== connection || !canDeletePendingChange(owner.pending.find(item => item.id === id))) return false;
        return edit(owner, t("p4.deletingChangelist"), id, async current => {
          await guard(connection, () => p4Api.deleteChange(connection, id));
          await refreshAfterMutation(current, { selectId: "default" });
          toast.success(t("p4.deletedChange", { id }));
        });
      },
    };
  }, [sessionRef, mutate, guard, recoverFiles, report, reloadPending, bumpFiles, refreshAfterMutation, updateSession]);
}
