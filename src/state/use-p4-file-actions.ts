import type { P4ContextValue } from "./p4-context";
import type { useP4Workspace } from "./use-p4-workspace";
import { useActivityActions } from "./activity-context";
import { t } from "@/i18n";
import { useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/git";
import { p4Api, workspaceFilePath } from "@/lib/p4";
import {
  finishPendingShelf,
  sameP4Connection,
  showP4OperationResult,
  type PendingShelf,
  type P4Session as Session,
} from "@/state/p4-session";
import { p4ReadRequest } from "@/state/p4-requests";
import { filePlacement, type PendingDragFile } from "@/state/p4-mutations";
import type { P4UnshelveRequest, P4Connection, P4OperationPreview } from "@/types/p4";

type FileOptions = Pick<ReturnType<typeof useP4Workspace>,
  "sessionRef" | "guard" | "mutate" | "report" | "bumpFiles" | "cache" | "updateSession" |
  "requestDiff" | "refreshAfterMutation" | "refreshFiles" | "recoverFiles"
>;

export function useP4FileActions({
  sessionRef, guard, mutate, report, bumpFiles, cache, updateSession, requestDiff,
  refreshAfterMutation, refreshFiles, recoverFiles,
}: FileOptions) {
  const { patchActivity } = useActivityActions();
  const resolveRequestId = useRef(0);

  const renameFile = useCallback(async (source: string, destination: string) => {
    const current = sessionRef.current;
    if (!current) return false;
    return mutate(current, t("p4.movingFile"), source, async () => {
      try {
        await guard(current.connection, () => p4Api.moveFile(current.connection, source, destination));
        await refreshFiles(current, { changedFiles: [source, workspaceFilePath(current.connection.root, destination)] });
        toast.success(t("p4.fileMoved"));
        return true;
      } catch (caught) {
        // A failed move can leave a previously unopened file checked out.
        // Refresh its owning session without replacing the operation's error.
        await recoverFiles(current);
        report(caught);
        return false;
      }
    }, () => false);
  }, [sessionRef, mutate, guard, refreshFiles, recoverFiles, report]);

  const showFileOperation = useCallback(async (owner: Session, changeId: string, target: string) => {
    if (!await refreshFiles(owner, { selectId: changeId })) return;
    const latest = cache.current.get(owner.tabId);
    if (!latest || !sameP4Connection(latest.connection, owner.connection)) return;
    const next = updateSession(owner.tabId, (current) => showP4OperationResult(current, target, changeId, ++resolveRequestId.current));
    if (next) requestDiff(next);
  }, [refreshFiles, cache, updateSession, requestDiff]);

  const loadPendingShelf = useCallback(async (id: string, retry = false) => {
    const owner = sessionRef.current;
    if (!owner || !owner.pending.some(change => change.id === id && change.shelved)) return;
    const existing = owner.pendingShelves?.[id];
    if (existing && !(retry && existing.status === "error")) return;
    const request: PendingShelf = { status: "loading" };
    updateSession(owner.tabId, current => ({ ...current, pendingShelves: { ...current.pendingShelves, [id]: request } }));
    let result: PendingShelf;
    try {
      const load = () => p4Api.shelfDetail(owner.connection, id, true);
      const detail = await p4ReadRequest(load, !retry, read => guard(owner.connection, read));
      result = { status: "ready", detail };
    } catch (caught) {
      result = { status: "error", message: errorMessage(caught) };
    }
    const latest = cache.current.get(owner.tabId);
    if (latest?.pendingShelves?.[id] !== request) return;
    const next = updateSession(owner.tabId, current => finishPendingShelf(current, id, request, result));
    if (result.status === "ready" && next?.selectedChange === id &&
        (next.selectedShelved || next.selectedFile !== latest.selectedFile)) requestDiff(next, !retry);
  }, [cache, guard, requestDiff, sessionRef, updateSession]);

  const restoreShelf = useCallback(async (request: P4UnshelveRequest, preview?: P4OperationPreview) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("p4.unshelving"), request.changeId, async () => {
      try {
        await guard(current.connection, () => p4Api.restoreShelf(current.connection, request, preview?.fingerprint));
        toast.success(t("p4.unshelved"));
        updateSession(current.tabId, (session) => sameP4Connection(session.connection, current.connection) ? { ...session, view: "pending" } : session);
      } finally {
        await refreshFiles(current, { selectId: request.target });
      }
    });
  }, [sessionRef, mutate, guard, updateSession, refreshFiles]);

  const fileOperations = useMemo<Pick<P4ContextValue, "applyIntegrate" | "applyUndo" | "applyIntegration" | "applyStream">>(() => {
    async function apply(
      kind: "integrate" | "undo",
      change: string,
      target: string,
      execute: (connection: P4Connection) => Promise<string>,
      detail?: string,
      checkDescription = false,
    ) {
      const current = sessionRef.current;
      if (!current) throw new Error(t("p4-operations.connectionRequired"));
      if (checkDescription && current.description !== (current.pending.find(c => c.id === current.selectedChange)?.description ?? "")) {
        throw new Error(t("p4.integration.saveDescription"));
      }
      const label = t(kind === "undo" ? "p4-operations.undo.running" : "p4-operations.integrate.running");
      return mutate(current, label, detail ?? current.connection.stream ?? "", async () => {
        try {
          const output = await guard(current.connection, () => execute(current.connection));
          await showFileOperation(current, change, target);
          toast.success(t(kind === "undo" ? "p4-operations.undo.completed" : "p4-operations.integrate.completed"));
          return output;
        } catch (caught) {
          await recoverFiles(current);
          throw caught;
        }
      });
    }
    return {
      applyIntegrate: (request, preview) => apply("integrate", request.changeId, preview.target,
        c => p4Api.applyIntegrate(c, request, preview.fingerprint), preview.target),
      applyUndo: (request, preview) => apply("undo", request.changeId, preview.target,
        c => p4Api.applyUndo(c, request, preview.fingerprint), preview.target),
      applyIntegration: async (request, preview) => {
        await apply("integrate", request.changeId, preview.files[0]?.path ?? "",
          c => p4Api.applyIntegration(c, request, preview.fingerprint), request.target, true);
      },
      applyStream: async (request, preview) => {
        await apply("integrate", request.changeId, preview.files[0]?.path ?? "",
          c => p4Api.applyStream(c, request, preview.fingerprint));
      },
    };
  }, [sessionRef, mutate, guard, showFileOperation, recoverFiles]);

  const dismissResolveRequest = useCallback((id: number) => {
    const current = sessionRef.current;
    if (current?.resolveRequest?.id === id) updateSession(current.tabId, (value) => ({ ...value, resolveRequest: null }));
  }, [sessionRef, updateSession]);

  const runFileGroups = useCallback(async (
    id: string,
    files: { change: string; path: string }[],
    run: (change: string, paths: string[]) => Promise<void>,
  ) => {
    const groups = groupPaths(files);
    let completed = 0;
    try {
      for (const [change, paths] of groups) {
        if (groups.size > 1) patchActivity(id, { progress: Math.floor(completed * 100 / files.length) });
        await run(change, paths);
        completed += paths.length;
      }
    } finally {
      if (groups.size > 1) patchActivity(id, { progress: undefined });
    }
  }, [patchActivity]);

  const lockFiles = useCallback(async (files: { change: string; path: string }[], locked: boolean) => {
    const current = sessionRef.current;
    if (!current || files.length === 0) return;
    const label = t(locked ? "p4.lock.locking" : "p4.lock.unlocking");
    return mutate(current, label, undefined, async (id) => {
      try {
        await runFileGroups(id, files, (changeId, paths) =>
          guard(current.connection, () => p4Api.fileAction(current.connection, locked ? "lock" : "unlock", paths, changeId)),
        );
        toast.success(t(locked ? "p4.lock.locked" : "p4.lock.unlocked"));
      } catch (caught) {
        report(caught);
      } finally {
        // Earlier groups may have succeeded even when another changelist failed.
        await refreshFiles(current);
      }
    }, () => undefined);
  }, [sessionRef, mutate, runFileGroups, guard, report, refreshFiles]);

  const placeFiles = useCallback(
    async (
      files: PendingDragFile[],
      targetChange: string,
      shelf: boolean,
    ) => {
      const current = sessionRef.current;
      const placement = filePlacement(files, targetChange, shelf);
      if (!current || !placement) return;
      const label = t(placement === "move" ? "p4.moving" : placement === "restore" ? "p4.unshelving" : "p4.shelving");
      return mutate(current, label, targetChange, async (id) => {
        let movedPaths: string[] | undefined;
        try {
          await guard(current.connection, async () => {
            if (placement === "move") {
              const paths = files.filter((file) => file.change !== targetChange).map((file) => file.path);
              await p4Api.reopen(current.connection, targetChange, paths);
              movedPaths = paths;
              return;
            }
            if (placement === "shelve") {
              const moving = files.filter((file) => file.change !== targetChange).map((file) => file.path);
              if (moving.length > 0) await p4Api.reopen(current.connection, targetChange, moving);
              await p4Api.shelve(
                current.connection,
                targetChange,
                files.map((file) => file.path),
              );
              return;
            }
            const moving = shelf ? files.filter((file) => file.change !== targetChange) : files;
            const restored: string[] = [];
            await runFileGroups(id, moving, async (source, paths) => {
              const targets = await p4Api.restoreShelf(current.connection, { changeId: source, target: targetChange, files: paths, stream: "" });
              for (const path of targets) restored.push(path);
            });
            if (shelf) {
              await p4Api.shelve(
                current.connection,
                targetChange,
                restored,
              );
            }
          });
          toast.success(placement === "move" ? t("p4.moved") : placement === "restore" ? t("p4.unshelved") : t("p4.shelved"));
        } catch (caught) {
          report(caught);
        } finally {
          await refreshAfterMutation(current, targetChange, movedPaths);
          if (files[0].shelved) bumpFiles(current);
        }
      }, () => undefined);
    },
    [sessionRef, mutate, guard, runFileGroups, report, refreshAfterMutation, bumpFiles],
  );

  const revertPaths = useCallback(
    async (paths: string[], wipe: string[] = []) => {
      const current = sessionRef.current;
      if (!current || (paths.length === 0 && wipe.length === 0)) return false;
      return mutate(current, t("p4.reverting"), undefined, async () => {
        try {
          await guard(current.connection, () => p4Api.revert(current.connection, paths, wipe));
          toast.success(t("p4.reverted"));
          await refreshFiles(current, { touched: [...paths, ...wipe] });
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

  const shelveFiles = useCallback(
    async (files: { change: string; path: string }[]) => {
      const current = sessionRef.current;
      const numbered = files.filter((file) => file.change !== "default");
      if (!current || numbered.length === 0) return false;
      return mutate(current, t("p4.shelving"), undefined, async (id) => {
        try {
          await guard(current.connection, () =>
            runFileGroups(id, numbered, (change, paths) => p4Api.shelve(current.connection, change, paths)),
          );
          const skipped = files.length - numbered.length;
          toast.success(skipped > 0 ? t("p4.shelvedTheFilesInNumberedChangelists") : t("p4.shelved"));
          await refreshAfterMutation(current, numbered[0]?.change);
          return true;
        } catch (caught) {
          report(caught);
          return false;
        }
      }, () => false);
    },
    [sessionRef, mutate, guard, refreshAfterMutation, runFileGroups, report],
  );

  const revertUnchanged = useCallback(async (scope: {changeId?:string;paths?:string[]} = {}) => {
    const current = sessionRef.current;
    if (!current) return;
    return mutate(current, t("p4.revertingUnchanged"), undefined, async () => {
      try {
        await guard(current.connection, () => p4Api.revertUnchanged(current.connection, scope));
        await refreshFiles(current);
      } catch (caught) {
        await recoverFiles(current);
        report(caught);
      }
    }, () => undefined);
  }, [sessionRef, mutate, guard, refreshFiles, recoverFiles, report]);

  const fileAction = useCallback(
    async (action: "edit" | "add" | "delete", paths: string[]) => {
      const current = sessionRef.current;
      if (!current || paths.length === 0) return;
      const label = action === "edit" ? t("p4.openingForEdit") : action === "add" ? t("p4.markingForAdd") : t("p4.markingForDelete");
      return mutate(current, label, undefined, async () => {
        try {
          await guard(current.connection, () => p4Api.fileAction(current.connection, action, paths));
          await refreshFiles(current, { selectId: "default", touched: paths, changedFiles: paths });
        } catch (caught) {
          report(caught);
        }
      }, () => undefined);
    },
    [sessionRef, mutate, guard, refreshFiles, report],
  );

  return {
    ...fileOperations, renameFile, loadPendingShelf, restoreShelf, dismissResolveRequest,
    lockFiles, placeFiles, revertPaths, shelveFiles, revertUnchanged, fileAction,
  };
}

function groupPaths(files: { change: string; path: string }[]) {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const paths = groups.get(file.change) ?? [];
    paths.push(file.path);
    groups.set(file.change, paths);
  }
  return groups;
}
