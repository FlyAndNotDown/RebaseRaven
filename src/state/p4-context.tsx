import { errorCode } from "@/lib/native-error";
import { diffOptions } from "@/lib/prefs";
import { useActivityActions } from "./activity-context";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { createStore, shallowEqual, type Store } from "./store";
import { P4DialogContext, type P4Dialogs } from "./p4-dialogs";
import { t, useTranslation } from "@/i18n";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { abortableScan } from "@/lib/p4-workspace-scan";
import type { P4IntegrationInitial, P4IntegrationRequest, P4IntegrationPreview } from "@/types/p4-integration";
import { errorMessage, isCancelled } from "@/lib/git";
import { depotBase, P4_LOGIN, p4Api } from "@/lib/p4";
import { notifyP4Error, p4SyncNotice } from "@/lib/p4-output-notice";
import { sameRepoPath } from "@/lib/format";
import { useWorkspacePick } from "@/state/workspace-context";
import { repoTabId, type RepoTab } from "@/state/session";
import { defaultChange, fileKey, finishPendingShelf, mergeOpenedFiles, pendingChangeDescription, refreshPendingSession, savePendingDescription, sameP4Connection, showP4OperationResult, shownFile, updateP4Session, usableP4Session, type PendingShelf, type P4ResolveRequest, type P4Session as Session, type P4View } from "@/state/p4-session";
import { p4ReadRequest, pendingDiffRequest, pendingRefreshRequest, withP4Login } from "@/state/p4-requests";
import { acquireP4Mutation, invalidateP4Session } from "@/state/p4-mutations";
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
  P4Connection,
  P4DirEntry,
  P4FileSearch,
  P4GetRevision,
  P4IntegrateRequest,
  P4UndoRequest,
  P4OperationPreview,
  P4OpenResult,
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

const OPEN_SETTINGS_EVENT = "rebaseraven-open-settings";
const PENDING_REUSE_MS = 30_000;

class LoginCancelled extends Error {
  constructor() {
    super("Login cancelled");
  }
}

interface P4ContextValue {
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
  busyLabel: string;
  busyKind: "submit" | null;
  error: string | null;
  selectedChange: string;
  selectedFile: string | null;
  selectedShelved: boolean;
  description: string;
  setDescription: (value: string) => void;
  diff: P4OpenedDiff | null;
  diffLoading: boolean;
  submitted: P4Changelist[];
  submittedLoading: boolean;
  submittedHasMore: boolean;
  selectedSubmitted: string | null;
  submittedDetail: P4Changelist | null;
  submittedDiffs: FileDiff[];
  refresh: (quiet?: boolean) => Promise<void>;
  selectChange: (id: string) => void;
  selectFile: (depotPath: string | null, shelved?: boolean, changeId?: string) => void;
  submitSelected: () => Promise<void>;
  saveSelected: () => Promise<void>;
  submitChange: (changeId: string, description: string) => Promise<boolean>;
  submitShelf: (changeId: string, description: string) => Promise<boolean>;
  saveChange: (changeId: string, description: string) => Promise<boolean>;
  createChange: (description: string) => Promise<boolean>;
  /** Creates a changelist with this description and moves the opened files into it. */
  placeInNewChange: (paths: string[], description: string) => Promise<boolean>;
  /** Creates a changelist for these opened files and submits it; nothing else is submitted. */
  submitFiles: (paths: string[], description: string) => Promise<boolean>;
  deleteChange: (changeId: string) => Promise<boolean>;
  renameFile: (source: string, destination: string) => Promise<boolean>;
  listShelves: (user: string, client: string, before: number | null) => Promise<P4ChangePage>;
  shelfDetail: (changeId: string) => Promise<P4Changelist>;
  shelfDiff: (path: string, changeId: string) => Promise<FileDiff>;
  previewUnshelve: (request: P4UnshelveRequest) => Promise<P4OperationPreview>;
  restoreShelf: (request: P4UnshelveRequest, preview?: P4OperationPreview) => Promise<void>;
  setStreamOpen: (open: boolean) => void;
  openStreamIntegration: (mode: P4StreamRequest["mode"], source: string) => void;
  previewStream: (request: P4StreamRequest) => Promise<P4StreamPreview>;
  applyStream: (request: P4StreamRequest, preview: P4StreamPreview) => Promise<void>;
  previewIntegrate: (request: P4IntegrateRequest) => Promise<P4OperationPreview>;
  applyIntegrate: (request: P4IntegrateRequest, preview: P4OperationPreview) => Promise<string>;
  previewUndo: (request: P4UndoRequest) => Promise<P4OperationPreview>;
  applyUndo: (request: P4UndoRequest, preview: P4OperationPreview) => Promise<string>;
  resolveRequest: P4ResolveRequest | null;
  dismissResolveRequest: (id: number) => void;
  lockFiles: (files: { change: string; path: string }[], locked: boolean) => Promise<void>;
  moveFiles: (depotPaths: string[], changeId: string) => Promise<void>;
  placeFiles: (
    files: { change: string; path: string; shelved: boolean }[],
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

const P4Context = createContext<Store<P4ContextValue> | null>(null);


export function P4Provider({ children }: { children: ReactNode }) {
  const language = useTranslation().i18n.resolvedLanguage;
  const {runActivity, beginActivity, endActivity} = useActivityActions();
  const { activeTab, tabs, setTabMeta, retargetRepoTab, refreshRecents, prefs } = useWorkspacePick([
    "activeTab",
    "tabs",
    "setTabMeta",
    "retargetRepoTab",
    "refreshRecents",
    "prefs",
  ]);
  const [session, setSession] = useState<Session | null>(null);
  const diffOpts = diffOptions(prefs);
  const diffOptsRef = useRef(diffOpts);
  useLayoutEffect(() => { diffOptsRef.current = diffOpts; }, [diffOpts]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{message: string; code?: string} | null>(null);
  const [submittedBusy, setSubmittedBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [mutationLabels, setMutationLabels] = useState<ReadonlyMap<string, { label: string; kind: "submit" | null }>>(() => new Map());
  const mutationOwners = useRef(new Set<string>());
  const resolveRequestId = useRef(0);
  const lockMutation = useCallback((owner: Session, label: string, kind: "submit" | null = null) => {
    if (owner.pendingEnriching) return null;
    const release = acquireP4Mutation(mutationOwners.current, owner.tabId);
    if (!release) return null;
    setMutationLabels((labels) => new Map(labels).set(owner.tabId, { label, kind }));
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      release();
      setMutationLabels((labels) => {
        const next = new Map(labels);
        next.delete(owner.tabId);
        return next;
      });
    };
  }, []);
  const [loginOpen, setLoginOpen] = useState(false);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [integrationInitial, setIntegrationInitial] = useState<P4IntegrationInitial|null>(null);
  const openIntegration = useCallback((initial: P4IntegrationInitial = {}) => setIntegrationInitial(initial), []);
  const [streamOpen, updateStreamOpen] = useState(false);
  const [streamInitial, setStreamInitial] = useState<Pick<P4StreamRequest,"mode"|"source"> | null>(null);
  const setStreamOpen = useCallback((open: boolean) => {setStreamInitial(null);updateStreamOpen(open);},[]);
  const openStreamIntegration = useCallback((mode:P4StreamRequest["mode"],source:string) => {setStreamInitial({mode,source});updateStreamOpen(true);},[]);
  const [scanTarget, setScanTarget] = useState<{ operation: "clean" | "reconcile"; connection: P4Connection; scope?: string; tabId: string } | null>(null);
  const [switchTarget, setSwitchTarget] = useState<string | null>(null);
  const [switchOutcome, setSwitchOutcome] = useState<{ tabId: string; connection: P4Connection } | null>(null);
  const switchStream = useCallback((target = "") => setSwitchTarget(target), []);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [filesEpoch, setFilesEpoch] = useState(0);
  const bumpFiles = useCallback(() => setFilesEpoch((value) => value + 1), []);
  const cache = useRef(new Map<string, Session>());
  const generation = useRef(0);
  const diffTokens = useRef(new Map<string, number>());
  const pendingTokens = useRef(new Map<string, number>());
  const pendingInFlight = useRef(new Map<string, number>());
  const submittedTokens = useRef(new Map<string, number>());
  const refreshing = useRef(new Set<string>());
  const sessionRef = useRef(session);
  const loginRef = useRef<{ resolve: (value: string | null) => void } | null>(null);
  const activeTabRef = useRef(activeTab);
  const reconnectTabs = useRef(new Set<string>());
  const activePerforceId = activeTab.kind === "repo" && activeTab.vcs === "perforce" ? activeTab.id : "";
  const visibleSession = usableP4Session(session, activePerforceId, loading, error?.message ?? null);
  const submittedLoading = submittedBusy.has(`${activePerforceId}:list`) || submittedBusy.has(`${activePerforceId}:detail`);
  const [attempt, setAttempt] = useState(0);
  const [loginTarget, setLoginTarget] = useState({ client: "", port: "" });
  const reconnect = useCallback(() => {
    reconnectTabs.current.add(activeTabRef.current.id);
    sessionRef.current = null;
    setLoading(true);
    setError(null);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    const open = new Set(tabs.filter((tab) => tab.kind === "repo" && tab.vcs === "perforce").map((tab) => tab.id));
    for (const tabId of cache.current.keys()) {
      if (!open.has(tabId)) cache.current.delete(tabId);
    }
    for (const tabId of reconnectTabs.current) {
      if (!open.has(tabId)) reconnectTabs.current.delete(tabId);
    }
  }, [tabs]);

  useLayoutEffect(() => {
    activeTabRef.current = activeTab;
    const candidate = session?.tabId === activePerforceId ? session : cache.current.get(activePerforceId) ?? null;
    sessionRef.current = usableP4Session(candidate, activePerforceId, loading, error?.message ?? null);
  }, [activePerforceId, activeTab, error, loading, session]);

  const askPassword = useCallback((connection: P4Connection) => {
    setLoginTarget({ client: connection.client, port: connection.port });
    return new Promise<string | null>((resolve) => {
      loginRef.current?.resolve(null);
      loginRef.current = { resolve };
      setLoginOpen(true);
    });
  }, []);

  const finishLogin = useCallback((password: string | null) => {
    const pending = loginRef.current;
    loginRef.current = null;
    setLoginOpen(false);
    pending?.resolve(password);
  }, []);

  const guard = useCallback(
    async <T,>(connection: P4Connection, fn: () => Promise<T>): Promise<T> => {
      return withP4Login(fn, async () => {
        const current = sessionRef.current;
        if (!current || !sameP4Connection(current.connection, connection)) throw new LoginCancelled();
        const password = await askPassword(connection);
        if (!password) throw new LoginCancelled();
        const latest = sessionRef.current;
        if (!latest || !sameP4Connection(latest.connection, connection)) throw new LoginCancelled();
        await p4Api.login(connection, password);
      });
    },
    [askPassword],
  );

  const report = useCallback((caught: unknown) => {
    if (caught instanceof LoginCancelled) return;
    const message = errorMessage(caught);
    if (!message) return;
    if (errorCode(caught) === "p4Missing") {
      toast.error(t("desktop.dependencies.p4Missing"), {
        id: "p4-missing",
        action: {
          label: t("p4.settings"),
          onClick: () => window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT)),
        },
      });
      return;
    }
    notifyP4Error(message);
  }, []);

  const remember = useCallback((next: Session) => {
    cache.current.set(next.tabId, next);
    sessionRef.current = next;
    setSession(next);
  }, []);

  const updateSession = useCallback((tabId: string, update: (current: Session) => Session) => {
    const next = updateP4Session(cache.current, tabId, update);
    if (next && activeTabRef.current.id === tabId && sessionRef.current?.tabId === tabId) {
      sessionRef.current = next;
      setSession(next);
    }
    return next;
  }, []);

  const patch = useCallback((update: Partial<Session>) => {
    const current = sessionRef.current;
    if (!current) return;
    remember({ ...current, ...update });
  }, [remember]);

  const requestDiff = useCallback((current: Session, quiet = false) => {
    if (current.view !== "pending") return;
    const file = current.selectedFile;
    if (!file || (current.selectedShelved && current.pendingShelves?.[current.selectedChange]?.status !== "ready")) return;
    const options = diffOptsRef.current;
    const key = fileKey(current.selectedChange, file, current.selectedShelved, options);
    if (current.diffFor === key) return;
    const token = nextToken(diffTokens.current, current.tabId);
    void p4ReadRequest(
      pendingDiffRequest(current.connection, current.selectedChange, file, current.selectedShelved, options),
      quiet,
      (request) => guard(current.connection, request),
    )
      .then((diff) => {
        if (token !== diffTokens.current.get(current.tabId)) return;
        const latest = cache.current.get(current.tabId);
        if (!latest || !sameP4Connection(latest.connection, current.connection) ||
          fileKey(latest.selectedChange, latest.selectedFile, latest.selectedShelved, diffOptsRef.current) !== key) return;
        updateSession(current.tabId, (value) => ({ ...value, diff, diffFor: key }));
      })
      .catch((caught) => {
        if (token !== diffTokens.current.get(current.tabId)) return;
        const latest = cache.current.get(current.tabId);
        if (!latest || !sameP4Connection(latest.connection, current.connection) ||
          fileKey(latest.selectedChange, latest.selectedFile, latest.selectedShelved, diffOptsRef.current) !== key) return;
        updateSession(current.tabId, (value) => ({ ...value, diff: quiet ? value.diff : null, diffFor: key }));
        if (!quiet) report(caught);
      });
  }, [guard, report, updateSession]);

  const connection = visibleSession?.connection ?? null;
  const selectedFile = visibleSession?.selectedFile ?? null;
  const selectedShelved = visibleSession?.selectedShelved ?? false;
  const selectedChange = visibleSession?.selectedChange ?? "default";
  const diffKey = connection && selectedFile ? fileKey(selectedChange, selectedFile, selectedShelved, diffOpts) : "";
  const diffLoading = diffKey !== "" && visibleSession?.diffFor !== diffKey &&
    !(selectedShelved && visibleSession?.pendingShelves?.[selectedChange]?.status === "error");

  useEffect(() => {
    const current = sessionRef.current;
    if (current?.view === "pending") requestDiff(current);
  }, [diffOpts, requestDiff]);

  const reloadPending = useCallback(async (target: Session, selectId?: string, quiet = false, touched?: string[]) => {
    const owner = cache.current.get(target.tabId);
    if (!owner || !sameP4Connection(owner.connection, target.connection)) return;
    const overlapsRead = pendingInFlight.current.has(target.tabId);
    const token = nextToken(pendingTokens.current, target.tabId);
    pendingInFlight.current.set(target.tabId, token);
    const publish = (pending: P4Changelist[], enriching: boolean, partial = false) => {
      if (pendingTokens.current.get(target.tabId) !== token) return;
      const latest = cache.current.get(target.tabId);
      if (!latest || !sameP4Connection(latest.connection, target.connection)) return;
      if (!enriching) nextToken(diffTokens.current, target.tabId);
      const next = updateSession(target.tabId, (current) => ({
        ...refreshPendingSession(current, pending, selectId, target.selectedChange, enriching),
        ...(partial ? { pendingShelves: current.pendingShelves } : {}),
        pendingRefreshedAt: enriching || partial ? current.pendingRefreshedAt : Date.now(),
      }));
      if (next && !enriching) requestDiff(next, quiet);
    };
    try {
      const fresh = Date.now() - (owner.pendingRefreshedAt ?? 0) < PENDING_REUSE_MS;
      if (!overlapsRead && fresh && !owner.pendingEnriching && (!selectId || owner.pending.some(change => change.id === selectId)) &&
          owner.pending.length && touched?.length && touched.length <= 200 &&
          touched.every(path => path.startsWith("//") && !path.includes("...") && !/[*@#]/.test(path))) {
        const paths = new Set(touched);
        const rows = await p4Api.pendingFiles(target.connection, [...paths]).catch(() => null);
        if (pendingTokens.current.get(target.tabId) !== token) return;
        const latest = cache.current.get(target.tabId);
        if (!latest || !sameP4Connection(latest.connection, target.connection)) return;
        const patched = rows && mergeOpenedFiles(latest.pending, paths, rows);
        if (patched) { publish(patched, false, true); return; }
      }
      const pending = await pendingRefreshRequest(
        target.connection, quiet, (request) => guard(target.connection, request),
        (partial) => publish(partial, true),
      );
      publish(pending, false);
    } finally {
      if (pendingInFlight.current.get(target.tabId) === token) pendingInFlight.current.delete(target.tabId);
      if (pendingTokens.current.get(target.tabId) === token && cache.current.get(target.tabId)?.pendingEnriching) {
        updateSession(target.tabId, (current) => ({ ...current, pendingEnriching: false }));
      }
    }
  }, [guard, requestDiff, updateSession]);

  const refresh = useCallback(async (quiet = false) => {
    const current = sessionRef.current;
    if (!current || refreshing.current.has(current.tabId)) return;
    refreshing.current.add(current.tabId);
    const id = beginActivity(t("p4.refreshingWorkspace"), current.connection.client);
    try {
      await reloadPending(current, undefined, quiet);
    } catch (caught) {
      if (!quiet) report(caught);
    } finally {
      refreshing.current.delete(current.tabId);
      endActivity(id);
      if (!quiet && activeTabRef.current.id === current.tabId) bumpFiles();
    }
  }, [beginActivity, bumpFiles, endActivity, reloadPending, report]);

  useLayoutEffect(() => {
    if (!activePerforceId) return;
    const tab = activeTabRef.current;
    if (tab.kind !== "repo" || tab.vcs !== "perforce") return;
    const token = ++generation.current;
    const cached = cache.current.get(tab.id);
    const resumed = usableP4Session(cached ?? null, tab.id, reconnectTabs.current.has(tab.id), null);
    if (resumed) {
      // Tab activation resumes the known workspace; only an explicit reconnect
      // or changed connection settings need another discovery handshake.
      remember(resumed);
      setError(null);
      setLoading(false);
      if (!mutationOwners.current.has(tab.id) && Date.now() - (resumed.pendingRefreshedAt ?? 0) > PENDING_REUSE_MS) {
        void refresh(true);
      }
    } else {
      nextToken(pendingTokens.current, tab.id);
      nextToken(diffTokens.current, tab.id);
      nextToken(submittedTokens.current, `${tab.id}:list`);
      nextToken(submittedTokens.current, `${tab.id}:detail`);
      setSubmittedBusy((busy) => withoutKey(withoutKey(busy, `${tab.id}:list`), `${tab.id}:detail`));
      sessionRef.current = null;
      setSession(cached ?? null);
      setLoading(true);
      setError(null);
      void openTab(tab, token);
    }
    async function openTab(target: RepoTab, current: number) {
      const onPreview = (partial: Extract<P4OpenResult, { status: "ready" }>) => {
        if (generation.current === current && sameRepoPath(target.path, partial.connection.root)) {
          publishWorkspace(partial, true);
        }
      };
      try {
        let opened = await p4Api.open(target.path, onPreview);
        if (generation.current !== current) return;
        if (opened.status === "login") {
          const password = await askPassword(opened.connection);
          if (generation.current !== current) return;
          if (!password) {
            setError({message: P4_LOGIN, code: "p4LoginRequired"});
            setLoading(false);
            return;
          }
          await p4Api.login(opened.connection, password);
          opened = await p4Api.open(opened.connection.root || target.path, onPreview);
          if (generation.current !== current) return;
          if (opened.status !== "ready") throw new Error(t("p4.perforceRejectedThatPassword"));
        }
        publishWorkspace(opened, false);
        void refreshRecents();
      } catch (caught) {
        if (generation.current !== current) return;
        const preview = cache.current.get(target.id);
        if (preview?.pendingEnriching) remember({ ...preview, pendingEnriching: false });
        setError({message: errorMessage(caught), code: errorCode(caught)});
        report(caught);
      } finally {
        if (generation.current === current) setLoading(false);
      }

      function publishWorkspace(opened: Extract<P4OpenResult, { status: "ready" }>, enriching: boolean) {
        const name = opened.connection.client || target.name;
        const tabId = repoTabId(opened.connection.root, "perforce");
        if (!enriching) {
          if (!sameRepoPath(target.path, opened.connection.root)) {
            retargetRepoTab(target.id, opened.connection.root, name);
          } else {
            setTabMeta(target.id, name);
          }
        }
        const stored = cache.current.get(tabId);
        const previous = stored && sameP4Connection(stored.connection, opened.connection) ? stored : undefined;
        const pending = opened.pending;
        const selectedChange =
          previous && pending.some((change) => change.id === previous.selectedChange)
            ? previous.selectedChange
            : defaultChange(pending);
        const next = refreshPendingSession(previous ?? {
          tabId,
          connection: opened.connection,
          pending: [],
          selectedChange,
          selectedFile: null,
          selectedShelved: false,
          description: "",
          diff: null,
          diffFor: "",
          submitted: [],
          submittedHasMore: true,
          selectedSubmitted: null,
          submittedDetail: null,
          submittedDiffs: [],
          submittedUser: "",
          submittedClient: "",
          view: "pending",
        }, pending, undefined, undefined, enriching);
        if (!enriching) next.pendingRefreshedAt = Date.now();
        cache.current.set(tabId, next);
        if (!enriching) {
          reconnectTabs.current.delete(target.id);
          reconnectTabs.current.delete(tabId);
        }
        if (generation.current !== current) return;
        remember(next);
        if (!enriching) requestDiff(next);
        setError(null);
      }
    }
    return () => {
      generation.current += 1;
      finishLogin(null);
    };
  }, [activePerforceId, attempt, askPassword, finishLogin, refresh, refreshRecents, remember, report, requestDiff, retargetRepoTab, setTabMeta]);

  useEffect(() => {
    const minutes = prefs.p4RefreshMinutes;
    if (!minutes) return;
    const interval = minutes * 60_000;
    let last = Date.now() - interval + 30_000;
    const timer = window.setInterval(() => {
      const tab = activeTabRef.current;
      if (tab.kind !== "repo" || tab.vcs !== "perforce" || !sessionRef.current) return;
      const now = Date.now();
      if (now - last < interval) return;
      last = now;
      void refresh(true);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [prefs.p4RefreshMinutes, refresh]);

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
      diffFor: "",
    });
    const latest = sessionRef.current;
    if (latest) requestDiff(latest);
  }, [patch, requestDiff]);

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
      diffFor: "",
    });
    const latest = sessionRef.current;
    if (latest) requestDiff(latest);
  }, [patch, requestDiff]);

  const setDescription = useCallback((value: string) => {
    patch({ description: value });
  }, [patch]);

  const setView = useCallback((view: P4View) => {
    patch({ view });
    const current = sessionRef.current;
    if (view === "pending" && current) requestDiff(current);
  }, [patch, requestDiff]);

  const refreshAfterMutation = useCallback(async (owner: Session, selected?: string, touched?: string[]) => {
    try {
      await reloadPending(owner, selected, false, touched);
      return true;
    } catch (error) {
      if (!(error instanceof LoginCancelled)) toast.warning(t("p4.pendingRefreshFailed", { message: errorMessage(error) }));
      return false;
    }
  }, [reloadPending]);

  const submitChange = useCallback(async (changeId: string, description: string) => {
    const current = sessionRef.current;
    if (!current || !description.trim()) return false;
    const release = lockMutation(current, t("p4.submittingChangelist"), "submit");
    if (!release) return false;
    const id = beginActivity(t("p4.submitting"), changeId);
    try {
      await guard(current.connection, () =>
        p4Api.submit(current.connection, changeId, description),
      );
      toast.success(t("p4.submitted"));
      await refreshAfterMutation(current, current.selectedChange === changeId ? "default" : undefined);
      return true;
    } catch (caught) {
      // A rejected default submit can leave the files in a new numbered changelist.
      await reloadPending(current).catch(() => {});
      report(caught);
      return false;
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, reloadPending, refreshAfterMutation, report]);

  const submitShelf = useCallback(async (changeId:string, description:string) => {
    const current = sessionRef.current;
    if (!current || !description.trim()) return false;
    const release = lockMutation(current, t("p4.submittingChangelist"), "submit");
    if (!release) return false;
    const id = beginActivity(t("p4.submitting"), changeId);
    try {
      await guard(current.connection, () => p4Api.submitShelf(current.connection, changeId, description));
      toast.success(t("p4.submitted"));
      await refreshAfterMutation(current, current.selectedChange === changeId ? "default" : undefined);
      return true;
    } catch (caught) { await reloadPending(current).catch(() => {}); report(caught); return false; }
    finally {endActivity(id);release();}
  }, [lockMutation, beginActivity, endActivity, guard, reloadPending, refreshAfterMutation, report]);

  const saveChange = useCallback(async (changeId: string, description: string) => {
    const current = sessionRef.current;
    if (!current || !description.trim()) return false;
    const descriptionAtStart = pendingChangeDescription(current, changeId);
    const release = lockMutation(current, t("p4.savingChangelist"));
    if (!release) return false;
    const id = beginActivity(t("p4.savingChangelist"), changeId);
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
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, updateSession, refreshAfterMutation, report]);

  const submitSelected = useCallback(async () => {
    const current = sessionRef.current;
    if (current) await submitChange(current.selectedChange, current.description);
  }, [submitChange]);

  const saveSelected = useCallback(async () => {
    const current = sessionRef.current;
    if (current) await saveChange(current.selectedChange, current.description);
  }, [saveChange]);

  const createChange = useCallback(
    async (description: string) => {
      const current = sessionRef.current;
      if (!current) return false;
      const release = lockMutation(current, t("p4.creatingChangelist"));
      if (!release) return false;
      const id = beginActivity(t("p4.creatingChangelist"));
      try {
        const saved = await guard(current.connection, () => p4Api.newChange(current.connection, description));
        toast.success(t("p4.createdChange", { id: saved }));
        await refreshAfterMutation(current, saved);
        return true;
      } catch (caught) {
        report(caught);
        return false;
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report],
  );

  const placeInNewChange = useCallback(
    async (paths: string[], description: string) => {
      const current = sessionRef.current;
      if (!current || paths.length === 0 || !description.trim()) return false;
      const release = lockMutation(current, t("p4.moving"));
      if (!release) return false;
      const id = beginActivity(t("p4.moving"));
      let created: string | undefined;
      try {
        created = await guard(current.connection, () => p4Api.newChange(current.connection, description));
        await guard(current.connection, () => p4Api.reopen(current.connection, created as string, paths));
        toast.success(t("p4.moved"));
        return true;
      } catch (caught) {
        report(caught);
        return false;
      } finally {
        // An empty changelist can be left behind when the move fails; show it either way.
        await reloadPending(current, created, false, paths).catch(report);
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, reloadPending, report],
  );

  const submitFiles = useCallback(
    async (paths: string[], description: string) => {
      const current = sessionRef.current;
      if (!current || paths.length === 0 || !description.trim()) return false;
      const release = lockMutation(current, t("p4.submittingChangelist"), "submit");
      if (!release) return false;
      const id = beginActivity(t("p4.submitting"));
      let created: string | undefined;
      try {
        created = await guard(current.connection, () => p4Api.newChange(current.connection, description));
        await guard(current.connection, () => p4Api.reopen(current.connection, created as string, paths));
        await guard(current.connection, () => p4Api.submit(current.connection, created as string, description));
        toast.success(t("p4.submitted"));
        await reloadPending(current).catch(report);
        return true;
      } catch (caught) {
        // The files stay in the new changelist when the server rejects the submit.
        await reloadPending(current, created).catch(() => {});
        report(caught);
        return false;
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, reloadPending, report],
  );

  const deleteChange = useCallback(async (changeId: string) => {
    const current = sessionRef.current;
    if (!current) return false;
    const release = lockMutation(current, t("p4.deletingChangelist"));
    if (!release) return false;
    const id = beginActivity(t("p4.deletingChangelist"), changeId);
    try {
      await guard(current.connection, () => p4Api.deleteChange(current.connection, changeId));
      await refreshAfterMutation(current, "default");
      toast.success(t("p4.deletedChange", { id: changeId }));
      return true;
    } catch (caught) {
      report(caught);
      return false;
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report]);

  const renameFile = useCallback(async (source: string, destination: string) => {
    const current = sessionRef.current;
    if (!current) return false;
    const release = lockMutation(current, t("p4.movingFile"));
    if (!release) return false;
    const id = beginActivity(t("p4.movingFile"), source);
    try {
      await guard(current.connection, () => p4Api.moveFile(current.connection, source, destination));
      await refreshAfterMutation(current);
      bumpFiles();
      toast.success(t("p4.fileMoved"));
      return true;
    } catch (caught) {
      // A failed move can leave a previously unopened file checked out.
      // Refresh its owning session without replacing the operation's error.
      await reloadPending(current).catch(() => {});
      bumpFiles();
      report(caught);
      return false;
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, reloadPending, refreshAfterMutation, bumpFiles, report]);

  const previewIntegrate = useCallback(async (request: P4IntegrateRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.previewIntegrate(current.connection, request));
  }, [guard]);

  const previewUndo = useCallback(async (request: P4UndoRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.previewUndo(current.connection, request));
  }, [guard]);

  const showFileOperation = useCallback(async (owner: Session, changeId: string, target: string) => {
    if (!await refreshAfterMutation(owner, changeId)) return;
    const latest = cache.current.get(owner.tabId);
    if (!latest || !sameP4Connection(latest.connection, owner.connection)) return;
    const next = updateSession(owner.tabId, (current) => showP4OperationResult(current, target, changeId, ++resolveRequestId.current));
    if (next) requestDiff(next);
    if (activeTabRef.current.id === owner.tabId) bumpFiles();
  }, [refreshAfterMutation, updateSession, requestDiff, bumpFiles]);

  const applyIntegrate = useCallback(async (request: P4IntegrateRequest, preview: P4OperationPreview) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("p4-operations.integrate.running"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4-operations.integrate.running"), preview.target, undefined, current.tabId);
    try {
      const output = await guard(current.connection, () => p4Api.applyIntegrate(current.connection, request, preview.fingerprint));
      await showFileOperation(current, request.changeId, preview.target);
      toast.success(t("p4-operations.integrate.completed"));
      return output;
    } catch (caught) {
      await reloadPending(current).catch(() => {});
      if (activeTabRef.current.id === current.tabId) bumpFiles();
      throw caught;
    } finally { endActivity(activity); release(); }
  }, [lockMutation, beginActivity, endActivity, guard, showFileOperation, reloadPending, bumpFiles]);

  const listShelves = useCallback(async (user: string, client: string, before: number | null) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.listShelves(current.connection, user, client, before));
  }, [guard]);

  const shelfDetail = useCallback(async (changeId: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.shelfDetail(current.connection, changeId));
  }, [guard]);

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
  }, [guard, requestDiff, updateSession]);

  const shelfDiff = useCallback(async (path: string, changeId: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.shelfDiff(current.connection, path, changeId, diffOpts));
  }, [guard, diffOpts]);

  const previewUnshelve = useCallback(async (request: P4UnshelveRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.previewUnshelve(current.connection, request));
  }, [guard]);

  const restoreShelf = useCallback(async (request: P4UnshelveRequest, preview?: P4OperationPreview) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("p4.unshelving"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4.unshelving"), request.changeId);
    try {
      await guard(current.connection, () => p4Api.restoreShelf(current.connection, request, preview?.fingerprint));
      toast.success(t("p4.unshelved"));
      updateSession(current.tabId, (session) => sameP4Connection(session.connection, current.connection) ? { ...session, view: "pending" } : session);
    } finally {
      await refreshAfterMutation(current, request.target);
      if (activeTabRef.current.id === current.tabId) bumpFiles();
      endActivity(activity); release();
    }
  }, [guard, lockMutation, beginActivity, endActivity, refreshAfterMutation, bumpFiles, updateSession]);

  const previewStream = useCallback(async (request: P4StreamRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.previewStream(current.connection, request));
  }, [guard]);

  const previewIntegration = useCallback(async (request: P4IntegrationRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.previewIntegration(current.connection, request));
  }, [guard]);

  const applyIntegration = useCallback(async (request: P4IntegrationRequest, preview: P4IntegrationPreview) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    if (current.description !== (current.pending.find(change => change.id === current.selectedChange)?.description ?? "")) {
      throw new Error(t("p4.integration.saveDescription"));
    }
    const release = lockMutation(current, t("p4-operations.integrate.running"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4-operations.integrate.running"), request.target, undefined, current.tabId);
    try {
      await guard(current.connection, () => p4Api.applyIntegration(current.connection, request, preview.fingerprint));
      await showFileOperation(current, request.changeId, preview.files[0]?.path ?? "");
      toast.success(t("p4-operations.integrate.completed"));
    } catch (caught) {
      await reloadPending(current).catch(() => {});
      if (activeTabRef.current.id === current.tabId) bumpFiles();
      throw caught;
    } finally { endActivity(activity); release(); }
  }, [guard, lockMutation, beginActivity, endActivity, showFileOperation, reloadPending, bumpFiles]);

  const applyStream = useCallback(async (request: P4StreamRequest, preview: P4StreamPreview) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("p4-operations.integrate.running"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4-operations.integrate.running"), current.connection.stream ?? "");
    try {
      await guard(current.connection, () => p4Api.applyStream(current.connection, request, preview.fingerprint));
      await showFileOperation(current, request.changeId, preview.files[0]?.path ?? "");
      toast.success(t("p4-operations.integrate.completed"));
    } catch (caught) {
      await reloadPending(current).catch(() => {});
      bumpFiles();
      throw caught;
    } finally { endActivity(activity); release(); }
  }, [guard, lockMutation, beginActivity, endActivity, showFileOperation, reloadPending, bumpFiles]);

  const applyUndo = useCallback(async (request: P4UndoRequest, preview: P4OperationPreview) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("p4-operations.undo.running"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4-operations.undo.running"), preview.target, undefined, current.tabId);
    try {
      const output = await guard(current.connection, () => p4Api.applyUndo(current.connection, request, preview.fingerprint));
      await showFileOperation(current, request.changeId, preview.target);
      toast.success(t("p4-operations.undo.completed"));
      return output;
    } catch (caught) {
      await reloadPending(current).catch(() => {});
      if (activeTabRef.current.id === current.tabId) bumpFiles();
      throw caught;
    } finally { endActivity(activity); release(); }
  }, [lockMutation, beginActivity, endActivity, guard, showFileOperation, reloadPending, bumpFiles]);

  const dismissResolveRequest = useCallback((id: number) => {
    const current = sessionRef.current;
    if (current?.resolveRequest?.id === id) updateSession(current.tabId, (value) => ({ ...value, resolveRequest: null }));
  }, [updateSession]);

  const lockFiles = useCallback(async (files: { change: string; path: string }[], locked: boolean) => {
    const current = sessionRef.current;
    if (!current || files.length === 0) return;
    const label = t(locked ? "p4.lock.locking" : "p4.lock.unlocking");
    const release = lockMutation(current, label);
    if (!release) return;
    const id = beginActivity(label);
    try {
      for (const [changeId, paths] of groupPaths(files)) {
        await guard(current.connection, () => p4Api.fileAction(current.connection, locked ? "lock" : "unlock", paths, changeId));
      }
      toast.success(t(locked ? "p4.lock.locked" : "p4.lock.unlocked"));
    } catch (caught) {
      report(caught);
    } finally {
      // Earlier groups may have succeeded even when another changelist failed.
      await refreshAfterMutation(current);
      bumpFiles();
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, bumpFiles, report]);

  const moveFiles = useCallback(
    async (depotPaths: string[], changeId: string) => {
      const current = sessionRef.current;
      if (!current || depotPaths.length === 0) return;
      const release = lockMutation(current, t("p4.movingFiles"));
      if (!release) return;
      const id = beginActivity(t("p4.movingFiles"));
      try {
        await guard(current.connection, () => p4Api.reopen(current.connection, changeId, depotPaths));
        await refreshAfterMutation(current, changeId);
      } catch (caught) {
        report(caught);
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report],
  );

  const placeFiles = useCallback(
    async (
      files: { change: string; path: string; shelved: boolean }[],
      targetChange: string,
      shelf: boolean,
    ) => {
      const current = sessionRef.current;
      if (!current || files.length === 0) return;
      const shelved = files[0].shelved;
      if (files.some((file) => file.shelved !== shelved)) return;
      if (shelf && targetChange === "default") return;
      if (shelf && shelved && files.every((file) => file.change === targetChange)) return;
      if (!shelf && !shelved && files.every((file) => file.change === targetChange)) return;
      const label = !shelved && !shelf ? t("p4.moving") : shelved && !shelf ? t("p4.unshelving") : t("p4.shelving");
      const release = lockMutation(current, label);
      if (!release) return;
      const id = beginActivity(label, targetChange);
      let movedPaths: string[] | undefined;
      try {
        await guard(current.connection, async () => {
          if (!shelved && !shelf) {
            const paths = files.filter((file) => file.change !== targetChange).map((file) => file.path);
            await p4Api.reopen(current.connection, targetChange, paths);
            movedPaths = paths;
            return;
          }
          if (!shelved && shelf) {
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
          for (const [source, paths] of groupPaths(moving)) {
            const targets = await p4Api.restoreShelf(current.connection, { changeId: source, target: targetChange, files: paths, stream: "" });
            for (const path of targets) restored.push(path);
          }
          if (shelf) {
            await p4Api.shelve(
              current.connection,
              targetChange,
              restored,
            );
          }
        });
        toast.success(!shelved && !shelf ? t("p4.moved") : shelved && !shelf ? t("p4.unshelved") : t("p4.shelved"));
      } catch (caught) {
        report(caught);
      } finally {
        await refreshAfterMutation(current, targetChange, movedPaths);
        if (shelved && activeTabRef.current.id === current.tabId) bumpFiles();
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, bumpFiles, report],
  );

  const revertPaths = useCallback(
    async (paths: string[], wipe: string[] = []) => {
      const current = sessionRef.current;
      if (!current || (paths.length === 0 && wipe.length === 0)) return false;
      const release = lockMutation(current, t("p4.reverting"));
      if (!release) return false;
      const id = beginActivity(t("p4.reverting"));
      try {
        await guard(current.connection, () => p4Api.revert(current.connection, paths, wipe));
        toast.success(t("p4.reverted"));
        await refreshAfterMutation(current, undefined, [...paths, ...wipe]);
        return true;
      } catch (caught) {
        await reloadPending(current).catch(() => {});
        report(caught);
        return false;
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, reloadPending, refreshAfterMutation, report],
  );

  const shelveFiles = useCallback(
    async (files: { change: string; path: string }[]) => {
      const current = sessionRef.current;
      const numbered = files.filter((file) => file.change !== "default");
      if (!current || numbered.length === 0) return false;
      const release = lockMutation(current, t("p4.shelving"));
      if (!release) return false;
      const id = beginActivity(t("p4.shelving"));
      try {
        await guard(current.connection, async () => {
          for (const [change, paths] of groupPaths(numbered)) {
            await p4Api.shelve(current.connection, change, paths);
          }
        });
        const skipped = files.length - numbered.length;
        toast.success(skipped > 0 ? t("p4.shelvedTheFilesInNumberedChangelists") : t("p4.shelved"));
        await refreshAfterMutation(current, numbered[0]?.change);
        return true;
      } catch (caught) {
        report(caught);
        return false;
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report],
  );

  const shelveSelected = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const release = lockMutation(current, t("p4.shelving"));
    if (!release) return;
    const id = beginActivity(t("p4.shelving"), current.selectedChange);
    try {
      await guard(current.connection, () => p4Api.shelve(current.connection, current.selectedChange));
      toast.success(t("p4.shelved"));
      await refreshAfterMutation(current, current.selectedChange);
    } catch (caught) {
      report(caught);
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report]);

  const deleteSelectedShelf = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const release = lockMutation(current, t("p4.deletingShelf"));
    if (!release) return;
    const id = beginActivity(t("p4.deletingShelf"), current.selectedChange);
    try {
      await guard(current.connection, () => p4Api.deleteShelf(current.connection, current.selectedChange));
      toast.success(t("p4.shelfDeleted"));
      await refreshAfterMutation(current, current.selectedChange);
    } catch (caught) {
      report(caught);
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report]);

  const resolveView = useCallback(
    async (path: string) => {
      const current = sessionRef.current;
      if (!current) return null;
      return guard(current.connection, () => p4Api.resolveView(current.connection, path, diffOpts));
    },
    [guard, diffOpts],
  );

  const resolveAccept = useCallback(
    async (path: string, mode: "yours" | "theirs" | "merge") => {
      const current = sessionRef.current;
      if (!current) return false;
      const label = mode === "yours" ? t("p4.acceptingYours") : mode === "theirs" ? t("p4.acceptingTheirs") : t("p4.merging");
      const release = lockMutation(current, label);
      if (!release) return false;
      const id = beginActivity(label, depotBase(path));
      try {
        await guard(current.connection, () => p4Api.resolveAccept(current.connection, path, mode));
        toast.success(mode === "merge" ? t("p4.merged") : mode === "yours" ? t("p4.acceptedYours") : t("p4.acceptedTheirs"));
        await refreshAfterMutation(current, current.selectedChange, [path]);
        bumpFiles();
        return true;
      } catch (caught) {
        await reloadPending(current).catch(() => {});
        bumpFiles();
        report(caught);
        return false;
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, bumpFiles, endActivity, guard, reloadPending, refreshAfterMutation, report],
  );

  const manualResolveView = useCallback(async (path: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.manualResolveView(current.connection, path));
  }, [guard]);

  const manualResolveExternal = useCallback(async (path: string, text: string, fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("git-files.openMergeTool"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("git-files.openMergeTool"), depotBase(path));
    try { return await guard(current.connection, () => p4Api.manualResolveExternal(current.connection, path, text, fingerprint, prefs.p4MergeTool)); }
    finally { endActivity(activity); release(); }
  }, [guard, lockMutation, beginActivity, endActivity, prefs.p4MergeTool]);

  const manualResolveApply = useCallback(async (path: string, text: string, fingerprint: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("p4.merging"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4.merging"), depotBase(path));
    try {
      await guard(current.connection, () => p4Api.manualResolveApply(current.connection, path, text, fingerprint));
      toast.success(t("p4.merged"));
    } finally {
      await refreshAfterMutation(current);
      bumpFiles();
      endActivity(activity);
      release();
    }
  }, [guard, lockMutation, beginActivity, endActivity, refreshAfterMutation, bumpFiles]);

  const revertUnchanged = useCallback(async (scope: {changeId?:string;paths?:string[]} = {}) => {
    const current = sessionRef.current;
    if (!current) return;
    const release = lockMutation(current, t("p4.revertingUnchanged"));
    if (!release) return;
    const id = beginActivity(t("p4.revertingUnchanged"));
    try {
      await guard(current.connection, () => p4Api.revertUnchanged(current.connection, scope));
      await refreshAfterMutation(current);
    } catch (caught) {
      report(caught);
    } finally {
      endActivity(id);
      release();
    }
  }, [lockMutation, beginActivity, endActivity, guard, refreshAfterMutation, report]);

  const finishCancelledSync = useCallback((current: Session, label: string, refresh: boolean) => {
    toast.info(t("operations.cancelled", { value: label }));
    if (!refresh) return;
    // A stalled server can also stall the refresh. Release the mutation so
    // the user can retry while this read checks for partial updates.
    bumpFiles();
    void reloadPending(current, undefined, true).catch(() => {});
  }, [bumpFiles, reloadPending]);

  const sync = useCallback(
    async (paths: string[] = []) => {
      const current = sessionRef.current;
      if (!current) return;
      const label = t("p4.gettingLatest");
      const release = lockMutation(current, label);
      if (!release) return;
      try {
        const output = await guard(current.connection, () =>
          runActivity(label, current.connection.client, id =>
            p4Api.sync(current.connection, paths, id, prefs.p4AutoResolveAfterSync), true, current.tabId),
        );
        const notice = p4SyncNotice(output.output, output.autoResolve);
        toast[notice.kind](notice.message);
        await refreshAfterMutation(current);
        bumpFiles();
      } catch (caught) {
        if (isCancelled(caught)) {
          finishCancelledSync(current, t("p4.getLatest"), true);
          return;
        }
        await reloadPending(current).catch(() => {});
        bumpFiles();
        report(caught);
      } finally {
        release();
      }
    },
    [lockMutation, runActivity, bumpFiles, finishCancelledSync, guard, reloadPending, refreshAfterMutation, report, prefs.p4AutoResolveAfterSync],
  );

  const getRevision = useCallback(
    async (request: P4GetRevision, onActivity?: (id: string) => void) => {
      const current = sessionRef.current;
      if (!current) return null;
      const label = request.preview ? t("p4.previewingRevision") : t("p4.gettingRevision");
      const release = lockMutation(current, label);
      if (!release) return null;
      try {
        const output = await guard(current.connection, () =>
          runActivity(label, current.connection.client, id => {
            onActivity?.(id);
            return p4Api.getRevision(current.connection, request, id);
          }, true, current.tabId),
        );
        if (!request.preview) {
          const notice = p4SyncNotice(output);
          toast[notice.kind](notice.message);
          await refreshAfterMutation(current);
          bumpFiles();
        }
        return typeof output === "string" ? output : output.failed ? null : "";
      } catch (caught) {
        if (isCancelled(caught)) {
          finishCancelledSync(current, t(request.preview ? "p4.preview" : "p4.getRevision"), !request.preview);
          return null;
        }
        if (!request.preview) {
          await reloadPending(current).catch(() => {});
          bumpFiles();
        }
        report(caught);
        throw caught;
      } finally {
        release();
      }
    },
    [lockMutation, runActivity, bumpFiles, finishCancelledSync, guard, reloadPending, refreshAfterMutation, report],
  );

  const reconcile = useCallback(async (scope?: string) => {
    const current = sessionRef.current;
    if (current) setScanTarget({ operation: "reconcile", connection: current.connection, scope, tabId: current.tabId });
  }, []);

  const openClean = useCallback((scope?: string) => {
    const current=sessionRef.current;
    if (current) setScanTarget({ operation: "clean", connection: current.connection, scope, tabId: current.tabId });
  },[]);
  const scanWorkspace = useCallback(async <T,>(signal: AbortSignal, read: (connection: P4Connection, id: string) => Promise<T>) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => {
      if (signal.aborted) throw new Error("Cancelled");
      return runActivity(t("p4.scan.scanning"), current.connection.client,
        id => abortableScan(signal, id, () => read(current.connection, id)), true, current.tabId);
    });
  }, [guard, runActivity]);
  const previewClean = useCallback((request: P4CleanRequest, signal: AbortSignal, onFolder: (path: string) => void) =>
    scanWorkspace(signal, (connection, id) => p4Api.previewClean(connection, request, id, onFolder)), [scanWorkspace]);
  const applyClean = useCallback(async (request: P4CleanRequest, files: P4FileApproval[], fingerprint: string) => {
    const current=sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release=lockMutation(current,t("p4.clean.cleaning"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity=beginActivity(t("p4.clean.cleaning"),current.connection.client);
    try {
      await guard(current.connection,()=>p4Api.applyClean(current.connection,request,files,fingerprint));
      toast.success(t("p4.clean.cleaned"));
    } finally {
      await refreshAfterMutation(current); bumpFiles();endActivity(activity);release();
    }
  },[guard, lockMutation, beginActivity, endActivity, refreshAfterMutation, bumpFiles]);

  const previewReconcile = useCallback((scopes: string[], signal: AbortSignal, onFolder: (path: string) => void) =>
    scanWorkspace(signal, (connection, id) => p4Api.previewReconcile(connection, scopes, id, onFolder)), [scanWorkspace]);

  const applyReconcile = useCallback(async (files: P4FileApproval[], changeId: string, fingerprint: string, scopes: string[]) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const release = lockMutation(current, t("p4.reconciling"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4.reconciling"), current.connection.client);
    try {
      await guard(current.connection, () => p4Api.applyReconcile(current.connection, files, changeId, fingerprint, scopes));
      toast.success(t("p4.reconciled"));
    } finally {
      await refreshAfterMutation(current, changeId);
      bumpFiles();
      endActivity(activity);
      release();
    }
  }, [guard, lockMutation, beginActivity, endActivity, refreshAfterMutation, bumpFiles]);

  const fileAction = useCallback(
    async (action: "edit" | "add" | "delete", paths: string[]) => {
      const current = sessionRef.current;
      if (!current || paths.length === 0) return;
      const label = action === "edit" ? t("p4.openingForEdit") : action === "add" ? t("p4.markingForAdd") : t("p4.markingForDelete");
      const release = lockMutation(current, label);
      if (!release) return;
      const id = beginActivity(label);
      try {
        await guard(current.connection, () => p4Api.fileAction(current.connection, action, paths));
        await refreshAfterMutation(current, "default", paths);
        bumpFiles();
      } catch (caught) {
        report(caught);
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, bumpFiles, endActivity, guard, refreshAfterMutation, report],
  );

  const loadSubmitted = useCallback(
    async (more = false) => {
      const current = sessionRef.current;
      if (!current) return;
      const key = `${current.tabId}:list`;
      const token = nextToken(submittedTokens.current, key);
      setSubmittedBusy((busy) => new Set(busy).add(key));
      try {
        const oldest = more ? oldestChange(current.submitted) : null;
        const page = await guard(current.connection, () =>
          p4Api.submitted(
            current.connection,
            current.submittedUser,
            current.submittedClient,
            50,
            oldest,
          ),
        );
        if (submittedTokens.current.get(key) !== token) return;
        const latest = cache.current.get(current.tabId);
        if (
          !latest ||
          !sameP4Connection(latest.connection, current.connection) ||
          latest.submittedUser !== current.submittedUser ||
          latest.submittedClient !== current.submittedClient
        ) {
          return;
        }
        const submitted = more ? mergeChanges(latest.submitted, page.changes) : page.changes;
        updateSession(current.tabId, (value) => ({ ...value, submitted, submittedHasMore: page.hasMore }));
      } catch (caught) {
        report(caught);
      } finally {
        if (submittedTokens.current.get(key) === token) {
          setSubmittedBusy((busy) => withoutKey(busy, key));
        }
      }
    },
    [guard, report, updateSession],
  );

  const setSubmittedFilter = useCallback(
    (user: string, client: string) => {
      const current = sessionRef.current;
      if (!current || (current.submittedUser === user && current.submittedClient === client)) return;
      patch({
        submittedUser: user,
        submittedClient: client,
        submitted: [],
        submittedHasMore: true,
        selectedSubmitted: null,
        submittedDetail: null,
        submittedDiffs: [],
      });
      void loadSubmitted(false);
    },
    [loadSubmitted, patch],
  );

  const listUsers = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return [];
    return guard(current.connection, () => p4Api.listUsers(current.connection));
  }, [guard]);

  const listClients = useCallback(async (user: string) => {
    const current = sessionRef.current;
    if (!current || !user.trim()) return [];
    return guard(current.connection, () => p4Api.listClients(current.connection, user));
  }, [guard]);

  const listStreams = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return [];
    return guard(current.connection, () =>
      p4Api.listStreams({
        port: current.connection.port,
        user: current.connection.user,
        password: "",
        charset: current.connection.charset,
      }),
    );
  }, [guard]);

  const pathHistory = useCallback((path: string, request: P4PathHistoryRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.pathHistory(current.connection, path, request));
  }, [guard]);

  const describeSubmitted = useCallback(async (id: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    const described = await guard(current.connection, () => p4Api.describe(current.connection, id));
    return described.change;
  }, [guard]);

  const selectSubmitted = useCallback(
    async (id: string) => {
      const current = sessionRef.current;
      if (!current) return;
      if (current.selectedSubmitted === id && current.submittedDetail?.id === id) return;
      patch({ selectedSubmitted: id, submittedDetail: null, submittedDiffs: [] });
      const key = `${current.tabId}:detail`;
      const token = nextToken(submittedTokens.current, key);
      setSubmittedBusy((busy) => new Set(busy).add(key));
      try {
        const described = await guard(current.connection, () => p4Api.describe(current.connection, id));
        if (submittedTokens.current.get(key) !== token) return;
        const latest = cache.current.get(current.tabId);
        if (!latest || !sameP4Connection(latest.connection, current.connection) || latest.selectedSubmitted !== id) return;
        updateSession(current.tabId, (value) => ({ ...value,
          selectedSubmitted: id,
          submittedDetail: described.change,
          submittedDiffs: [],
        }));
      } catch (caught) {
        if (submittedTokens.current.get(key) !== token) return;
        const latest = cache.current.get(current.tabId);
        if (!latest || !sameP4Connection(latest.connection, current.connection) || latest.selectedSubmitted !== id) return;
        report(caught);
      } finally {
        if (submittedTokens.current.get(key) === token) {
          setSubmittedBusy((busy) => withoutKey(busy, key));
        }
      }
    },
    [guard, patch, report, updateSession],
  );

  const listDir = useCallback(
    async (relative: string, onNames?: (entries: P4DirEntry[]) => void) => {
      const current = sessionRef.current;
      if (!current) return [];
      return guard(current.connection, () => p4Api.listDir(current.connection, relative, onNames));
    },
    [guard],
  );

  const listDepot = useCallback(
    async (path: string) => {
      const current = sessionRef.current;
      if (!current) return [];
      return guard(current.connection, () => p4Api.listDepot(current.connection, path));
    },
    [guard],
  );

  const searchDepot = useCallback(
    async (query: string) => {
      const current = sessionRef.current;
      if (!current) return null;
      return guard(current.connection, () => p4Api.searchDepot(current.connection, query));
    },
    [guard],
  );

  const filelog = useCallback(
    async (path: string, cursor: P4HistoryCursor | null = null) => {
      const current = sessionRef.current;
      if (!current) throw new Error(t("p4-operations.connectionRequired"));
      return guard(current.connection, () => p4Api.filelog(current.connection, path, cursor));
    },
    [guard],
  );

  const annotate = useCallback(async (depotPath: string, revision: string) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.annotate(current.connection, depotPath, revision));
  }, [guard]);

  const compareFiles = useCallback(async (request: P4CompareRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.compareFiles(current.connection, request, diffOpts));
  }, [guard, diffOpts]);

  const revisionDiff = useCallback(
    async (depotPath: string, rev: string) => {
      const current = sessionRef.current;
      if (!current) return null;
      return guard(current.connection, () => p4Api.revisionDiff(current.connection, depotPath, rev, diffOpts));
    },
    [guard, diffOpts],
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
    [guard, report],
  );

  const applySwitch = useCallback(async (request: P4SwitchRequest) => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    if (current.description !== (current.pending.find((change) => change.id === current.selectedChange)?.description ?? "")) {
      throw new Error(t("p4.switchStream.saveDescription"));
    }
    const release = lockMutation(current, t("p4.switchStream.running"));
    if (!release) throw new Error(t("p4-operations.workspaceBusy"));
    const activity = beginActivity(t("p4.switchStream.running"), request.target);
    try {
      const next = await guard(current.connection, () => p4Api.applySwitch(current.connection, request));
      setSwitchTarget(null); setSwitchOutcome({ tabId: current.tabId, connection: next });
      invalidateP4Session(cache.current, current.tabId, activeTabRef.current.id, reconnect);
    } finally { endActivity(activity); release(); }
  }, [guard, lockMutation, beginActivity, endActivity, reconnect]);

  const workspaceSettings = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) throw new Error(t("p4-operations.connectionRequired"));
    return guard(current.connection, () => p4Api.workspaceSettings(current.connection));
  }, [guard]);

  const saveWorkspace = useCallback(
    async (edit: P4WorkspaceEdit, fingerprint: string) => {
      const current = sessionRef.current;
      const tab = activeTabRef.current;
      if (!current || tab.kind !== "repo") return;
      const release = lockMutation(current, t("p4.savingWorkspace"));
      if (!release) return;
      const id = beginActivity(t("p4.savingWorkspace"), current.connection.client);
      try {
        const next = await guard(current.connection, () => p4Api.saveWorkspace(current.connection, edit, fingerprint));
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
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, guard, reconnect, report, retargetRepoTab, setTabMeta],
  );

  const saveConnection = useCallback(
    async (edit: P4Auth & { client: string }) => {
      const current = sessionRef.current;
      const tab = activeTabRef.current;
      if (!current || tab.kind !== "repo") return;
      const release = lockMutation(current, t("p4.savingConnection"));
      if (!release) return;
      const id = beginActivity(t("p4.savingConnection"), edit.client);
      try {
        const root = await p4Api.prepareClient(edit, edit.client);
        if (!sameRepoPath(current.connection.root, root)) {
          cache.current.delete(current.tabId);
          const destination = repoTabId(root, "perforce");
          reconnectTabs.current.add(destination);
          invalidateP4Session(cache.current, destination, activeTabRef.current.id, reconnect);
          retargetRepoTab(tab.id, root, edit.client);
        } else {
          setTabMeta(tab.id, edit.client);
          invalidateP4Session(cache.current, current.tabId, activeTabRef.current.id, reconnect);
        }
      } catch (caught) {
        report(caught);
        throw caught;
      } finally {
        endActivity(id);
        release();
      }
    },
    [lockMutation, beginActivity, endActivity, reconnect, report, retargetRepoTab, setTabMeta],
  );

  const { specs, streamSpecs } = useMemo<{specs: P4SpecActions; streamSpecs: P4StreamSpecActions}>(() => {
    async function read<T>(action: (connection: P4Connection) => Promise<T>): Promise<T> {
      const owner = sessionRef.current;
      if (!owner) throw new Error(t("p4-operations.connectionRequired"));
      return guard(owner.connection, () => action(owner.connection));
    }
    async function write<T>(action: (connection: P4Connection) => Promise<T>, refreshWorkspace = false, label = t("p4.specs.updating")): Promise<T> {
      const owner = sessionRef.current;
      if (!owner) throw new Error(t("p4-operations.connectionRequired"));
      const release = lockMutation(owner, label);
      if (!release) throw new Error(t("p4-operations.workspaceBusy"));
      const activity = beginActivity(label);
      try {
        return await guard(owner.connection, () => action(owner.connection));
      }
      finally {
        if (refreshWorkspace) {
          setFilesEpoch(value => value + 1);
          void reloadPending(owner, undefined, true).catch(report);
        }
        endActivity(activity); release();
      }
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
      changeDiff: request => read(c => p4Api.streamChangeDiff(c, request, diffOpts)),
      read: path => read(c => p4Api.readStreamSpec(c, path)),
      template: setup => read(c => p4Api.newStreamSpec(c, setup)),
      save: (edit, fingerprint) => write(c => p4Api.saveStreamSpec(c, edit, fingerprint), true),
      remove: (path, fingerprint) => write(c => p4Api.deleteStreamSpec(c, path, fingerprint), true),
    }};
  }, [guard, lockMutation, beginActivity, endActivity, reloadPending, report, diffOpts]);

  const value = useMemo<P4ContextValue>(
    () => ({
      specs,
      streamSpecs,
      openIntegration,
      previewIntegration,
      applyIntegration,
      view: visibleSession?.view ?? "pending",
      setView,
      connection,
      pending: visibleSession?.pending ?? [],
      pendingShelves: visibleSession?.pendingShelves ?? {},
      loadPendingShelf,
      loading,
      busy: mutationLabels.has(activePerforceId) || Boolean(visibleSession?.pendingEnriching),
      busyLabel: mutationLabels.get(activePerforceId)?.label ?? (visibleSession?.pendingEnriching ? t("p4.refreshingWorkspace") : ""),
      busyKind: mutationLabels.get(activePerforceId)?.kind ?? null,
      error: error?.code === "p4Missing" ? t("desktop.dependencies.p4Missing", { lng: language }) : error ? p4DisplayError(error, language) : null,
      selectedChange,
      selectedFile,
      selectedShelved,
      description: visibleSession?.description ?? "",
      setDescription,
      diff: visibleSession?.diff ?? null,
      diffLoading,
      submitted: visibleSession?.submitted ?? [],
      submittedLoading,
      submittedHasMore: visibleSession?.submittedHasMore ?? true,
      selectedSubmitted: visibleSession?.selectedSubmitted ?? null,
      submittedDetail: visibleSession?.submittedDetail ?? null,
      submittedDiffs: visibleSession?.submittedDiffs ?? [],
      refresh,
      selectChange,
      selectFile,
      submitSelected,
      saveSelected,
      submitChange,
      submitShelf,
      saveChange,
      createChange,
      placeInNewChange,
      submitFiles,
      deleteChange,
      renameFile,
      listShelves,
      shelfDetail,
      shelfDiff,
      previewUnshelve,
      restoreShelf,
      setStreamOpen,
      openStreamIntegration,
      previewStream,
      applyStream,
      previewIntegrate,
      applyIntegrate,
      previewUndo,
      applyUndo,
      resolveRequest: visibleSession?.resolveRequest ?? null,
      dismissResolveRequest,
      lockFiles,
      moveFiles,
      placeFiles,
      revertPaths,
      shelveFiles,
      shelveSelected,
      deleteSelectedShelf,
      manualResolveView,
      manualResolveApply,
      manualResolveExternal,
      resolveView,
      resolveAccept,
      revertUnchanged,
      sync,
      getRevision,
      filesEpoch,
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
      listUsers,
      listClients,
      listStreams,
      selectSubmitted,
      listDir,
      listDepot,
      searchDepot,
      filelog,
      pathHistory,
      describeSubmitted,
      compareFiles,
      annotate,
      revisionDiff,
      searchSubmitted,
      reconnect,
      connectionOpen,
      setConnectionOpen,
      saveConnection,
      workspaceOpen,
      setWorkspaceOpen,
      saveWorkspace,
      workspaceSettings,
      switchStream,
      applySwitch,
    }),
    [
      specs,
      streamSpecs,
      openIntegration,
      previewIntegration,
      applyIntegration,
      activePerforceId,
      language,
      mutationLabels,
      connection,
      createChange,
      placeInNewChange,
      submitFiles,
      deleteChange,
      renameFile,
      listShelves,
      shelfDetail,
      shelfDiff,
      previewUnshelve,
      restoreShelf,
      setStreamOpen,
      openStreamIntegration,
      previewStream,
      applyStream,
      previewIntegrate,
      applyIntegrate,
      previewUndo,
      applyUndo,
      dismissResolveRequest,
      lockFiles,
      deleteSelectedShelf,
      resolveAccept,
      manualResolveView,
      manualResolveApply,
      manualResolveExternal,
      resolveView,
      diffLoading,
      error,
      fileAction,
      filesEpoch,
      filelog,
      pathHistory,
      describeSubmitted,
      getRevision,
      listClients,
      listDir,
      listDepot,
      searchDepot,
      listStreams,
      listUsers,
      loadSubmitted,
      loading,
      moveFiles,
      placeFiles,
      reconcile,
      openClean,
      previewClean,
      applyClean,
      previewReconcile,
      applyReconcile,
      reconnect,
      refresh,
      connectionOpen,
      saveConnection,
      saveWorkspace,
      workspaceSettings,
      switchStream,
      applySwitch,
      searchSubmitted,
      workspaceOpen,
      revertPaths,
      shelveFiles,
      revertUnchanged,
      compareFiles,
      annotate,
      revisionDiff,
      saveSelected,
      saveChange,
      selectChange,
      selectFile,
      selectSubmitted,
      selectedChange,
      selectedFile,
      selectedShelved,
      visibleSession,
      loadPendingShelf,
      setDescription,
      setSubmittedFilter,
      setView,
      shelveSelected,
      submitSelected,
      submitChange,
      submitShelf,
      submittedLoading,
      sync,
    ],
  );

  const dialogs = useMemo<P4Dialogs>(() => ({
    integration: integrationInitial && connection ? {initial: integrationInitial, close: () => setIntegrationInitial(null)} : null,
    stream: streamOpen && connection ? {initial: streamInitial, close: () => setStreamOpen(false)} : null,
    scan: scanTarget && activePerforceId === scanTarget.tabId && connection && sameP4Connection(scanTarget.connection, connection) ? {
      key: JSON.stringify(scanTarget), operation: scanTarget.operation, scope: scanTarget.scope,
      close: () => setScanTarget(current => current === scanTarget ? null : current),
    } : null,
    switchStream: switchTarget !== null && connection ? {target: switchTarget, close: () => setSwitchTarget(null)} : null,
    update: switchOutcome && activePerforceId === switchOutcome.tabId ? {
      stream: switchOutcome.connection.stream ?? "",
      disabled: loading || mutationLabels.has(activePerforceId) || !connection || !sameP4Connection(connection, switchOutcome.connection),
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
  }), [activePerforceId, connection, finishLogin, integrationInitial, loading, loginOpen, loginTarget, mutationLabels, scanTarget, setStreamOpen, setView, streamInitial, streamOpen, switchOutcome, switchTarget, sync]);

  return <P4StateProvider value={value}>
    <P4DialogContext.Provider value={dialogs}>{children}</P4DialogContext.Provider>
  </P4StateProvider>;
}

function P4StateProvider({value, children}: {value: P4ContextValue; children: ReactNode}) {
  const [store] = useState(() => createStore(value));
  useLayoutEffect(() => { store.set(value); }, [store, value]);
  return <P4Context.Provider value={store}>{children}</P4Context.Provider>;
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
  const store = useP4Store();
  return useSyncExternalStoreWithSelector(store.subscribe, store.get, store.get, value => {
    const picked = {} as Pick<P4ContextValue, K>;
    for (const key of keys) picked[key] = value[key];
    return picked;
  }, shallowEqual);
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

function oldestChange(changes: P4Changelist[]) {
  const numbers = changes.map((change) => Number(change.id)).filter((value) => Number.isFinite(value) && value > 0);
  if (numbers.length === 0) return null;
  return Math.min(...numbers);
}

function mergeChanges(current: P4Changelist[], next: P4Changelist[]) {
  const seen = new Set(current.map((change) => change.id));
  return [...current, ...next.filter((change) => !seen.has(change.id))];
}

function nextToken(tokens: Map<string, number>, key: string) {
  const next = (tokens.get(key) ?? 0) + 1;
  tokens.set(key, next);
  return next;
}

function withoutKey(values: ReadonlySet<string>, key: string) {
  const next = new Set(values);
  next.delete(key);
  return next;
}
