import { useP4Workspace } from "./use-p4-workspace";
import { useP4Changelists } from "./use-p4-changelists";
import { useP4Sync } from "./use-p4-sync";
import { useP4Queries } from "./use-p4-queries";
import { useActivityActions } from "./activity-context";
import { usePublishedStore, useStorePick, type Store } from "./store";
import { P4DialogContext, type P4Dialogs } from "./p4-dialogs";
import { t, useTranslation } from "@/i18n";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { abortableScan } from "@/lib/p4-workspace-scan";
import type { P4IntegrationInitial, P4IntegrationRequest, P4IntegrationPreview } from "@/types/p4-integration";
import { errorMessage } from "@/lib/git";
import { depotBase, p4Api, workspaceFilePath } from "@/lib/p4";
import { sameRepoPath } from "@/lib/format";
import { useWorkspacePick } from "@/state/workspace-context";
import { repoTabId } from "@/state/session";
import {
  finishPendingShelf,
  sameP4Connection,
  showP4OperationResult,
  shownFile,
  type PendingShelf,
  type P4ResolveRequest,
  type P4Session as Session,
  type P4View,
} from "@/state/p4-session";
import { p4ReadRequest } from "@/state/p4-requests";
import { invalidateP4Session, filePlacement, type PendingDragFile } from "@/state/p4-mutations";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import type { FileDiff } from "@/types/diff";
import type {
  P4FileApproval,
  P4CleanRequest,
  P4CleanPreview,
  P4UnshelveRequest,
  P4StreamRequest,
  P4StreamPreview,
  P4ReconcilePreview,
  P4ManualResolve,
  P4Auth,
  P4WorkspaceEdit,
  P4SwitchRequest,
  P4WorkspaceSettings,
  P4ChangePage,
  P4Changelist,
  P4SubmitSelection,
  P4Connection,
  P4DirEntry,
  P4FileSearch,
  P4GetRevision,
  P4IntegrateRequest,
  P4UndoRequest,
  P4OperationPreview,
  P4OpenedDiff,
  P4ResolveView,
  P4CompareRequest,
  P4BlameLine,
  P4RevisionPage,
  P4HistoryCursor,
  P4PathHistoryRequest,
  P4StreamOption,
} from "@/types/p4";
import type { P4SpecActions } from "@/types/p4-specs";
import type { P4StreamSpecActions } from "@/types/p4-stream-specs";

export type { P4View };

export interface P4ContextValue {
  specs: P4SpecActions;
  streamSpecs: P4StreamSpecActions;
  openIntegration: (initial?: P4IntegrationInitial) => void;
  previewIntegration: (request: P4IntegrationRequest) => Promise<P4IntegrationPreview>;
  applyIntegration: (request: P4IntegrationRequest, preview: P4IntegrationPreview) => Promise<void>;
  view: P4View;
  setView: (view: P4View) => void;
  connection: P4Connection | null;
  pending: P4Changelist[];
  pendingShelves: Record<string, PendingShelf>;
  loadPendingShelf: (id: string, retry?: boolean) => Promise<void>;
  loading: boolean;
  busy: boolean;
  error: string | null;
  selectedChange: string;
  selectedFile: string | null;
  selectedShelved: boolean;
  description: string;
  setDescription: (value: string) => void;
  diff: P4OpenedDiff | null;
  diffLoading: boolean;
  diffError: string | null;
  retryDiff: () => void;
  submitted: P4Changelist[];
  submittedLoading: boolean;
  submittedHasMore: boolean;
  selectedSubmitted: string | null;
  submittedDetail: P4Changelist | null;
  refresh: (quiet?: boolean) => Promise<void>;
  selectChange: (id: string) => void;
  selectFile: (depotPath: string | null, shelved?: boolean, changeId?: string) => void;
  submitChange: (changeId: string, description: string, selection: P4SubmitSelection) => Promise<boolean>;
  submitShelf: (changeId: string, description: string, selection: P4SubmitSelection) => Promise<boolean>;
  saveChange: (changeId: string, description: string) => Promise<boolean>;
  createChange: (description: string) => Promise<boolean>;
  deleteChange: (changeId: string) => Promise<boolean>;
  renameFile: (source: string, destination: string) => Promise<boolean>;
  listShelves: (user: string, client: string, before: number | null) => Promise<P4ChangePage>;
  shelfDetail: (changeId: string) => Promise<P4Changelist>;
  shelfDiff: (path: string, changeId: string) => Promise<FileDiff>;
  previewUnshelve: (request: P4UnshelveRequest) => Promise<P4OperationPreview>;
  restoreShelf: (request: P4UnshelveRequest, preview?: P4OperationPreview) => Promise<void>;
  setStreamOpen: (open: boolean) => void;
  previewStream: (request: P4StreamRequest) => Promise<P4StreamPreview>;
  applyStream: (request: P4StreamRequest, preview: P4StreamPreview) => Promise<void>;
  previewIntegrate: (request: P4IntegrateRequest) => Promise<P4OperationPreview>;
  applyIntegrate: (request: P4IntegrateRequest, preview: P4OperationPreview) => Promise<string>;
  previewUndo: (request: P4UndoRequest) => Promise<P4OperationPreview>;
  applyUndo: (request: P4UndoRequest, preview: P4OperationPreview) => Promise<string>;
  resolveRequest: P4ResolveRequest | null;
  dismissResolveRequest: (id: number) => void;
  lockFiles: (files: { change: string; path: string }[], locked: boolean) => Promise<void>;
  placeFiles: (
    files: PendingDragFile[],
    targetChange: string,
    shelf: boolean,
  ) => Promise<void>;
  revertPaths: (paths: string[], wipe?: string[]) => Promise<boolean>;
  shelveFiles: (files: { change: string; path: string }[]) => Promise<boolean>;
  shelveSelected: () => Promise<void>;
  deleteSelectedShelf: () => Promise<void>;
  manualResolveView: (path: string) => Promise<P4ManualResolve>;
  manualResolveExternal: (path: string, text: string, fingerprint: string) => Promise<string>;
  manualResolveApply: (path: string, text: string, fingerprint: string) => Promise<void>;
  resolveView: (path: string) => Promise<P4ResolveView | null>;
  resolveAccept: (path: string, mode: "yours" | "theirs" | "merge") => Promise<boolean>;
  revertUnchanged: (scope?: {changeId?:string; paths?:string[]}) => Promise<void>;
  sync: (paths?: string[]) => Promise<void>;
  getRevision: (request: P4GetRevision, onActivity?: (id: string) => void) => Promise<string | null>;
  filesEpoch: number;
  changedFiles?: string[];
  reconcile: (scope?: string) => Promise<void>;
  openClean: (scope?: string) => void;
  previewClean: (request: P4CleanRequest, signal: AbortSignal, onFolder: (path: string) => void) => Promise<P4CleanPreview>;
  applyClean: (request: P4CleanRequest, files: P4FileApproval[], fingerprint: string) => Promise<void>;
  previewReconcile: (scopes: string[], signal: AbortSignal, onFolder: (path: string) => void) => Promise<P4ReconcilePreview>;
  applyReconcile: (files: P4FileApproval[], changeId: string, fingerprint: string, scopes: string[]) => Promise<void>;
  fileAction: (action: "edit" | "add" | "delete", paths: string[]) => Promise<void>;
  loadSubmitted: (more?: boolean) => Promise<void>;
  submittedUser: string;
  submittedClient: string;
  setSubmittedFilter: (user: string, client: string) => void;
  listUsers: () => Promise<string[]>;
  listClients: (user: string) => Promise<string[]>;
  listStreams: () => Promise<P4StreamOption[]>;
  selectSubmitted: (id: string) => void;
  listDir: (relative: string, onNames?: (entries: P4DirEntry[]) => void) => Promise<P4DirEntry[]>;
  listDepot: (path: string) => Promise<P4DirEntry[]>;
  searchDepot: (query: string) => Promise<P4FileSearch | null>;
  filelog: (path: string, cursor?: P4HistoryCursor | null) => Promise<P4RevisionPage>;
  pathHistory: (path: string, request: P4PathHistoryRequest) => Promise<P4ChangePage>;
  describeSubmitted: (id: string) => Promise<P4Changelist>;
  annotate: (depotPath: string, revision: string) => Promise<P4BlameLine[]>;
  compareFiles: (request: P4CompareRequest) => Promise<FileDiff>;
  revisionDiff: (depotPath: string, rev: string) => Promise<FileDiff | null>;
  searchSubmitted: (
    query: string,
    before: number | null,
    matchLimit: number,
    scanLimit: number,
  ) => Promise<P4ChangePage | null>;
  reconnect: () => void;
  connectionOpen: boolean;
  setConnectionOpen: (open: boolean) => void;
  saveConnection: (edit: P4Auth & { client: string }) => Promise<void>;
  workspaceOpen: boolean;
  setWorkspaceOpen: (open: boolean) => void;
  switchStream: (target?: string) => void;
  applySwitch: (request: P4SwitchRequest) => Promise<void>;
  workspaceSettings: () => Promise<P4WorkspaceSettings>;
  saveWorkspace: (edit: P4WorkspaceEdit, fingerprint: string) => Promise<void>;
}

const NO_CHANGES: P4Changelist[] = [];
const NO_SHELVES: Record<string, PendingShelf> = {};
const P4Context = createContext<Store<P4ContextValue> | null>(null);


export function P4Provider({ children }: { children: ReactNode }) {
  const language = useTranslation().i18n.resolvedLanguage;
  const { runActivity, patchActivity } = useActivityActions();
  const { setTabMeta, retargetRepoTab, prefs } = useWorkspacePick(["setTabMeta", "retargetRepoTab", "prefs"]);
  const workspace = useP4Workspace();
  const {
    activePerforceId, activeTabRef, reconnectTabs, cache, sessionRef, visibleSession, loading, error, busyTabs, lockMutation,
    ignoreWhitespace, guard, mutate, report, bumpFiles, updateSession, patch, reconnect, finishLogin, loginTarget, loginOpen,
    selectedFile, selectedShelved, selectedChange, connection, diffKey, diffLoading, retryDiff, requestDiff,
    refresh, reloadPending, refreshAfterMutation, loadSubmitted, selectSubmitted, setSubmittedFilter, submittedLoading,
  } = workspace;
  const resolveRequestId = useRef(0);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [integrationInitial, setIntegrationInitial] = useState<P4IntegrationInitial|null>(null);
  const openIntegration = useCallback((initial: P4IntegrationInitial = {}) => setIntegrationInitial(initial), []);
  const [streamOpen, setStreamOpen] = useState(false);
  const [scanTarget, setScanTarget] = useState<{ operation: "clean" | "reconcile"; connection: P4Connection; scope?: string; tabId: string } | null>(null);
  const [switchTarget, setSwitchTarget] = useState<string | null>(null);
  const [switchOutcome, setSwitchOutcome] = useState<{ tabId: string; connection: P4Connection } | null>(null);
  const switchStream = useCallback((target = "") => setSwitchTarget(target), []);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const selectChange = useCallback((id: string) => {
    const current = sessionRef.current;
    if (!current || current.selectedChange === id) return;
    const change = current.pending.find((item) => item.id === id);
    const shelf = current.pendingShelves?.[id];
    const shown = shownFile(change?.files ?? []);
    const selected = shown.path || shelf?.status !== "ready" ? shown : shownFile(shelf.detail.files);
    patch({
      selectedChange: id,
      selectedFile: selected.path,
      selectedShelved: selected.shelved,
      description: change?.description ?? "",
      diff: null,
      diffFor: "", diffError: undefined,
    });
    const latest = sessionRef.current;
    if (latest) requestDiff(latest);
  }, [patch, requestDiff, sessionRef]);

  const selectFile = useCallback((depotPath: string | null, shelved = false, changeId?: string) => {
    const current = sessionRef.current;
    if (!current) return;
    const selectedChange = changeId ?? current.selectedChange;
    if (selectedChange === current.selectedChange && current.selectedFile === depotPath && current.selectedShelved === shelved) return;
    patch({
      selectedChange,
      ...(selectedChange === current.selectedChange ? {} : {
        description: current.pending.find((change) => change.id === selectedChange)?.description ?? "",
      }),
      selectedFile: depotPath,
      selectedShelved: shelved,
      diff: null,
      diffFor: "", diffError: undefined,
    });
    const latest = sessionRef.current;
    if (latest) requestDiff(latest);
  }, [patch, requestDiff, sessionRef]);

  const setDescription = useCallback((value: string) => {
    patch({ description: value });
  }, [patch]);

  const setView = useCallback((view: P4View) => {
    patch({ view });
    const current = sessionRef.current;
    if (view === "pending" && current) requestDiff(current);
  }, [patch, requestDiff, sessionRef]);

  const { submitChange, submitShelf, saveChange, createChange, deleteChange } = useP4Changelists(workspace);

  const renameFile = useCallback(async (source: string, destination: string) => {
    const current = sessionRef.current;
    if (!current) return false;
    return mutate(current, t("p4.movingFile"), source, async () => {
      try {
        await guard(current.connection, () => p4Api.moveFile(current.connection, source, destination));
        await refreshAfterMutation(current);
        bumpFiles(current, [source, workspaceFilePath(current.connection.root, destination)]);
        toast.success(t("p4.fileMoved"));
        return true;
      } catch (caught) {
        // A failed move can leave a previously unopened file checked out.
        // Refresh its owning session without replacing the operation's error.
        await reloadPending(current).catch(() => {});
        bumpFiles(current);
        report(caught);
        return false;
      }
    }, () => false);
  }, [sessionRef, mutate, guard, refreshAfterMutation, bumpFiles, reloadPending, report]);

  const showFileOperation = useCallback(async (owner: Session, changeId: string, target: string) => {
    if (!await refreshAfterMutation(owner, changeId)) return;
    const latest = cache.current.get(owner.tabId);
    if (!latest || !sameP4Connection(latest.connection, owner.connection)) return;
    const next = updateSession(owner.tabId, (current) => showP4OperationResult(current, target, changeId, ++resolveRequestId.current));
    if (next) requestDiff(next);
    bumpFiles(owner);
  }, [refreshAfterMutation, cache, updateSession, requestDiff, bumpFiles]);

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
        await refreshAfterMutation(current, request.target);
        bumpFiles(current);
      }
    });
  }, [sessionRef, mutate, guard, updateSession, refreshAfterMutation, bumpFiles]);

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
          await reloadPending(current).catch(() => {});
          bumpFiles(current);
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
  }, [sessionRef, mutate, guard, showFileOperation, reloadPending, bumpFiles]);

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
        await refreshAfterMutation(current);
        bumpFiles(current);
      }
    }, () => undefined);
  }, [sessionRef, mutate, runFileGroups, guard, report, refreshAfterMutation, bumpFiles]);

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
          await refreshAfterMutation(current, undefined, [...paths, ...wipe]);
          return true;
        } catch (caught) {
          await reloadPending(current).catch(() => {});
          report(caught);
          return false;
        }
      }, () => false);
    },
    [sessionRef, mutate, guard, refreshAfterMutation, reloadPending, report],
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

  const shelveSelected = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    return mutate(current, t("p4.shelving"), current.selectedChange, async () => {
      try {
        await guard(current.connection, () => p4Api.shelve(current.connection, current.selectedChange));
        toast.success(t("p4.shelved"));
        await refreshAfterMutation(current, current.selectedChange);
      } catch (caught) {
        report(caught);
      }
    }, () => undefined);
  }, [sessionRef, mutate, guard, refreshAfterMutation, report]);

  const deleteSelectedShelf = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    return mutate(current, t("p4.deletingShelf"), current.selectedChange, async () => {
      try {
        await guard(current.connection, () => p4Api.deleteShelf(current.connection, current.selectedChange));
        toast.success(t("p4.shelfDeleted"));
        await refreshAfterMutation(current, current.selectedChange);
      } catch (caught) {
        report(caught);
      }
    }, () => undefined);
  }, [sessionRef, mutate, guard, refreshAfterMutation, report]);

  const resolveAccept = useCallback(
    async (path: string, mode: "yours" | "theirs" | "merge") => {
      const current = sessionRef.current;
      if (!current) return false;
      const label = mode === "yours" ? t("p4.acceptingYours") : mode === "theirs" ? t("p4.acceptingTheirs") : t("p4.merging");
      return mutate(current, label, depotBase(path), async () => {
        try {
          await guard(current.connection, () => p4Api.resolveAccept(current.connection, path, mode));
          toast.success(mode === "merge" ? t("p4.merged") : mode === "yours" ? t("p4.acceptedYours") : t("p4.acceptedTheirs"));
          await refreshAfterMutation(current, current.selectedChange, [path]);
          bumpFiles(current);
          return true;
        } catch (caught) {
          await reloadPending(current).catch(() => {});
          bumpFiles(current);
          report(caught);
          return false;
        }
      }, () => false);
    },
    [sessionRef, mutate, guard, refreshAfterMutation, bumpFiles, reloadPending, report],
  );

  const manualResolveExternal = useCallback(async (path: string, text: string, fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("git-files.openMergeTool"), depotBase(path), async () => {
      return await guard(current.connection, () => p4Api.manualResolveExternal(current.connection, path, text, fingerprint, prefs.p4MergeTool));
    });
  }, [guard, mutate, prefs.p4MergeTool, sessionRef]);

  const manualResolveApply = useCallback(async (path: string, text: string, fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("p4.merging"), depotBase(path), async () => {
      try {
        await guard(current.connection, () => p4Api.manualResolveApply(current.connection, path, text, fingerprint));
        toast.success(t("p4.merged"));
      } finally {
        await refreshAfterMutation(current);
        bumpFiles(current);
      }
    });
  }, [sessionRef, mutate, guard, refreshAfterMutation, bumpFiles]);

  const revertUnchanged = useCallback(async (scope: {changeId?:string;paths?:string[]} = {}) => {
    const current = sessionRef.current;
    if (!current) return;
    return mutate(current, t("p4.revertingUnchanged"), undefined, async () => {
      try {
        await guard(current.connection, () => p4Api.revertUnchanged(current.connection, scope));
        await refreshAfterMutation(current);
      } catch (caught) {
        report(caught);
      }
    }, () => undefined);
  }, [sessionRef, mutate, guard, refreshAfterMutation, report]);

  const { sync, getRevision } = useP4Sync({
    sessionRef, autoResolve: prefs.p4AutoResolveAfterSync, lockMutation, guard,
    refreshAfterMutation, reloadPending, bumpFiles, report,
  });

  const reconcile = useCallback(async (scope?: string) => {
    const current = sessionRef.current;
    if (current) setScanTarget({ operation: "reconcile", connection: current.connection, scope, tabId: current.tabId });
  }, [sessionRef]);

  const openClean = useCallback((scope?: string) => {
    const current = sessionRef.current;
    if (current) setScanTarget({ operation: "clean", connection: current.connection, scope, tabId: current.tabId });
  },[sessionRef]);
  const scanWorkspace = useCallback(async <T,>(signal: AbortSignal, read: (connection: P4Connection, id: string) => Promise<T>) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => {
      if (signal.aborted) throw new Error("Cancelled");
      return runActivity(t("p4.scan.scanning"), current.connection.client,
        id => abortableScan(signal, id, () => read(current.connection, id)), true, current.tabId);
    });
  }, [guard, runActivity, sessionRef]);
  const previewClean = useCallback((request: P4CleanRequest, signal: AbortSignal, onFolder: (path: string) => void) =>
    scanWorkspace(signal, (connection, id) => p4Api.previewClean(connection, request, id, onFolder)), [scanWorkspace]);
  const applyClean = useCallback(async (request: P4CleanRequest, files: P4FileApproval[], fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("p4.clean.cleaning"), current.connection.client, async () => {
      try {
        await guard(current.connection, () => p4Api.applyClean(current.connection, request, files, fingerprint));
        toast.success(t("p4.clean.cleaned"));
      } finally {
        await refreshAfterMutation(current);
        bumpFiles(current);
      }
    });
  },[sessionRef, mutate, guard, refreshAfterMutation, bumpFiles]);

  const previewReconcile = useCallback((scopes: string[], signal: AbortSignal, onFolder: (path: string) => void) =>
    scanWorkspace(signal, (connection, id) => p4Api.previewReconcile(connection, scopes, id, onFolder)), [scanWorkspace]);

  const applyReconcile = useCallback(async (files: P4FileApproval[], changeId: string, fingerprint: string, scopes: string[]) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return mutate(current, t("p4.reconciling"), current.connection.client, async () => {
      try {
        await guard(current.connection, () => p4Api.applyReconcile(current.connection, files, changeId, fingerprint, scopes));
        toast.success(t("p4.reconciled"));
      } finally {
        await refreshAfterMutation(current, changeId);
        bumpFiles(current);
      }
    });
  }, [sessionRef, mutate, guard, refreshAfterMutation, bumpFiles]);

  const fileAction = useCallback(
    async (action: "edit" | "add" | "delete", paths: string[]) => {
      const current = sessionRef.current;
      if (!current || paths.length === 0) return;
      const label = action === "edit" ? t("p4.openingForEdit") : action === "add" ? t("p4.markingForAdd") : t("p4.markingForDelete");
      return mutate(current, label, undefined, async () => {
        try {
          await guard(current.connection, () => p4Api.fileAction(current.connection, action, paths));
          await refreshAfterMutation(current, "default", paths);
          bumpFiles(current, paths);
        } catch (caught) {
          report(caught);
        }
      }, () => undefined);
    },
    [sessionRef, mutate, guard, refreshAfterMutation, bumpFiles, report],
  );

  const searchSubmitted = useCallback(
    async (query: string, before: number | null, matchLimit: number, scanLimit: number) => {
      const current = sessionRef.current;
      if (!current) return null;
      try {
        return await guard(current.connection, () =>
          p4Api.searchSubmitted(
            current.connection,
            current.submittedUser,
            current.submittedClient,
            query,
            before,
            matchLimit,
            scanLimit,
          ),
        );
      } catch (caught) {
        report(caught);
        return null;
      }
    },
    [guard, report, sessionRef],
  );

  const applySwitch = useCallback(async (request: P4SwitchRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    if (current.description !== (current.pending.find((change) => change.id === current.selectedChange)?.description ?? "")) {
      throw new Error(t("p4.switchStream.saveDescription"));
    }
    return mutate(current, t("p4.switchStream.running"), request.target, async () => {
      const next = await guard(current.connection, () => p4Api.applySwitch(current.connection, request));
      setSwitchTarget(null); setSwitchOutcome({ tabId: current.tabId, connection: next });
      invalidateP4Session(cache.current, current.tabId, activeTabRef.current.id, reconnect);
    });
  }, [activeTabRef, cache, guard, mutate, reconnect, sessionRef]);

  const saveClient = useCallback(async (
    label: string,
    save: (connection: P4Connection) => Promise<{ root: string; client: string }>,
    client?: string,
  ) => {
    const current = sessionRef.current;
    const tab = activeTabRef.current;
    if (!current || tab.kind !== "repo") return;
    return mutate(current, label, client ?? current.connection.client, async () => {
      try {
        const next = await save(current.connection);
        if (!sameRepoPath(current.connection.root, next.root)) {
          cache.current.delete(current.tabId);
          const destination = repoTabId(next.root, "perforce");
          reconnectTabs.current.add(destination);
          invalidateP4Session(cache.current, destination, activeTabRef.current.id, reconnect);
          retargetRepoTab(tab.id, next.root, next.client);
        } else {
          setTabMeta(tab.id, next.client);
          invalidateP4Session(cache.current, current.tabId, activeTabRef.current.id, reconnect);
        }
      } catch (caught) {
        report(caught);
        throw caught;
      }
    }, () => undefined);
  }, [activeTabRef, cache, mutate, reconnect, reconnectTabs, report, retargetRepoTab, sessionRef, setTabMeta]);

  const saveWorkspace = useCallback((edit: P4WorkspaceEdit, fingerprint: string) =>
    saveClient(t("p4.savingWorkspace"), c => guard(c, () => p4Api.saveWorkspace(c, edit, fingerprint))), [guard, saveClient]);

  const saveConnection = useCallback((edit: P4Auth & { client: string }) =>
    saveClient(t("p4.savingConnection"), async () => ({
      root: await p4Api.prepareClient(edit, edit.client), client: edit.client,
    }), edit.client), [saveClient]);

  const { read, queries, diffQueries } = useP4Queries(sessionRef, guard, ignoreWhitespace);
  const { specs, streamSpecs } = useMemo<{specs: P4SpecActions; streamSpecs: P4StreamSpecActions}>(() => {
    async function write<T>(action: (connection: P4Connection) => Promise<T>, refreshWorkspace = false, label = t("p4.specs.updating")): Promise<T> {
      const owner = sessionRef.current;
      if (!owner) throw new Error(t("p4-operations.connectionRequired"));
      return mutate(owner, label, undefined, async () => {
        try {
          return await guard(owner.connection, () => action(owner.connection));
        } finally {
          if (refreshWorkspace) {
            bumpFiles(owner);
            void reloadPending(owner, { quiet: true }).catch(report);
          }
        }
      });
    }
    return { specs: {
      list: (kind, query, owner) => read(c => p4Api.listSpecs(c, kind, query, owner)),
      read: (kind, name) => read(c => p4Api.readSpec(c, kind, name)),
      files: name => read(c => p4Api.labelFiles(c, name)),
      previewTag: request => read(c => p4Api.previewLabelTag(c, request)),
      save: (edit, fingerprint) => write(c => p4Api.saveSpec(c, edit, fingerprint)),
      remove: (kind, name, fingerprint) => write(c => p4Api.deleteSpec(c, kind, name, fingerprint)),
      applyTag: (request, fingerprint) => write(c => p4Api.applyLabelTag(c, request, fingerprint)),
    }, streamSpecs: {
      work: () => read(c => p4Api.streamWork(c)),
      previewWork: request => read(c => p4Api.previewStreamWork(c, request)),
      applyWork: (request, fingerprint) => write(c => p4Api.applyStreamWork(c, request, fingerprint), true, t("p4.streamWork.updating")),
      changeDiff: request => read(c => p4Api.streamChangeDiff(c, request, ignoreWhitespace)),
      read: path => read(c => p4Api.readStreamSpec(c, path)),
      template: setup => read(c => p4Api.newStreamSpec(c, setup)),
      save: (edit, fingerprint) => write(c => p4Api.saveStreamSpec(c, edit, fingerprint), true),
      remove: (path, fingerprint) => write(c => p4Api.deleteStreamSpec(c, path, fingerprint), true),
    }};
  }, [sessionRef, mutate, guard, bumpFiles, reloadPending, report, read, ignoreWhitespace]);

  const store = usePublishedStore<P4ContextValue>({
    ...queries,
    ...diffQueries,
    ...fileOperations,
    specs,
    streamSpecs,
    openIntegration,
    view: visibleSession?.view ?? "pending",
    setView,
    connection,
    pending: visibleSession?.pending ?? NO_CHANGES,
    pendingShelves: visibleSession?.pendingShelves ?? NO_SHELVES,
    loadPendingShelf,
    loading,
    busy: busyTabs.has(activePerforceId) || Boolean(visibleSession?.pendingEnriching),
    error: error?.code === "p4Missing" ? t("desktop.dependencies.p4Missing", { lng: language }) : error ? p4DisplayError(error, language) : null,
    selectedChange,
    selectedFile,
    selectedShelved,
    description: visibleSession?.description ?? "",
    setDescription,
    diff: visibleSession?.diff ?? null,
    diffLoading,
    diffError: diffKey && visibleSession?.diffFor === diffKey ? visibleSession.diffError ?? null : null,
    retryDiff,
    submitted: visibleSession?.submitted ?? NO_CHANGES,
    submittedLoading,
    submittedHasMore: visibleSession?.submittedHasMore ?? true,
    selectedSubmitted: visibleSession?.selectedSubmitted ?? null,
    submittedDetail: visibleSession?.submittedDetail ?? null,
    refresh,
    selectChange,
    selectFile,
    submitChange,
    submitShelf,
    saveChange,
    createChange,
    deleteChange,
    renameFile,
    restoreShelf,
    setStreamOpen,
    resolveRequest: visibleSession?.resolveRequest ?? null,
    dismissResolveRequest,
    lockFiles,
    placeFiles,
    revertPaths,
    shelveFiles,
    shelveSelected,
    deleteSelectedShelf,
    manualResolveApply,
    manualResolveExternal,
    resolveAccept,
    revertUnchanged,
    sync,
    getRevision,
    filesEpoch: visibleSession?.filesEpoch ?? 0,
    changedFiles: visibleSession?.changedFiles,
    reconcile,
    openClean,
    previewClean,
    applyClean,
    previewReconcile,
    applyReconcile,
    fileAction,
    loadSubmitted,
    submittedUser: visibleSession?.submittedUser ?? connection?.user ?? "",
    submittedClient: visibleSession?.submittedClient ?? connection?.client ?? "",
    setSubmittedFilter,
    selectSubmitted,
    searchSubmitted,
    reconnect,
    connectionOpen,
    setConnectionOpen,
    saveConnection,
    workspaceOpen,
    setWorkspaceOpen,
    saveWorkspace,
    switchStream,
    applySwitch,
  });

  const dialogs = useMemo<P4Dialogs>(() => ({
    integration: integrationInitial && connection ? {initial: integrationInitial, close: () => setIntegrationInitial(null)} : null,
    stream: streamOpen && connection ? {close: () => setStreamOpen(false)} : null,
    scan: scanTarget && activePerforceId === scanTarget.tabId && connection && sameP4Connection(scanTarget.connection, connection) ? {
      key: JSON.stringify(scanTarget), operation: scanTarget.operation, scope: scanTarget.scope,
      close: () => setScanTarget(current => current === scanTarget ? null : current),
    } : null,
    switchStream: switchTarget !== null && connection ? {target: switchTarget, close: () => setSwitchTarget(null)} : null,
    update: switchOutcome && activePerforceId === switchOutcome.tabId ? {
      stream: switchOutcome.connection.stream ?? "",
      disabled: loading || busyTabs.has(activePerforceId) || !connection || !sameP4Connection(connection, switchOutcome.connection),
      close: () => setSwitchOutcome(null),
      apply: () => {
        const current = sessionRef.current;
        if (!current || current.tabId !== switchOutcome.tabId || !sameP4Connection(current.connection, switchOutcome.connection)) return;
        setSwitchOutcome(null);
        setView("pending");
        void sync();
      },
    } : null,
    login: {open: loginOpen, ...loginTarget, finish: finishLogin},
  }), [integrationInitial, connection, streamOpen, scanTarget, activePerforceId, switchTarget, switchOutcome, loading, busyTabs, loginOpen, loginTarget, finishLogin, sessionRef, setView, sync]);

  return <P4Context.Provider value={store}>
    <P4DialogContext.Provider value={dialogs}>{children}</P4DialogContext.Provider>
  </P4Context.Provider>;
}

function useP4Store() {
  const store = useContext(P4Context);
  if (!store) throw new Error("useP4 must be used within P4Provider");
  return store;
}

export function useP4() {
  const store = useP4Store();
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export function useP4Pick<K extends keyof P4ContextValue>(keys: readonly K[]): Pick<P4ContextValue, K> {
  return useStorePick(useP4Store(), keys);
}

export function useP4View() {
  return useP4Pick(["view"]).view;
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
