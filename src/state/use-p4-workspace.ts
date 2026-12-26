import { useP4Pending, PENDING_REUSE_MS } from "./use-p4-pending";
import { useP4Submitted } from "./use-p4-submitted";
import { errorCode } from "@/lib/native-error";
import { useActivityActions } from "./activity-context";
import { t } from "@/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/git";
import { P4_LOGIN, p4Api } from "@/lib/p4";
import { notifyP4Error } from "@/lib/p4-output-notice";
import { sameRepoPath } from "@/lib/format";
import { useWorkspacePick } from "@/state/workspace-context";
import type { RepoTab } from "@/state/session";
import {
  defaultChange,
  refreshPendingSession,
  sameP4Connection,
  updateP4Session,
  usableP4Session,
  type P4Session as Session,
} from "@/state/p4-session";
import { LoginCancelled, withP4Login } from "@/state/p4-requests";
import { acquireP4Mutation } from "@/state/p4-mutations";
import type { P4Connection, P4OpenResult } from "@/types/p4";

const OPEN_SETTINGS_EVENT = "rebaseraven-open-settings";

export function useP4Workspace() {
  const { runActivity } = useActivityActions();
  const { activeTab, tabs, setTabMeta, retargetRepoTab, refreshRecents, prefs } = useWorkspacePick([
    "activeTab",
    "tabs",
    "setTabMeta",
    "retargetRepoTab",
    "refreshRecents",
    "prefs",
  ]);
  const [session, setSession] = useState<Session | null>(null);
  const ignoreWhitespace = prefs.diffIgnoreWhitespace;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{message: string; code?: string} | null>(null);
  const [busyTabs, setBusyTabs] = useState<ReadonlySet<string>>(() => new Set());
  const mutationOwners = useRef(new Set<string>());
  const lockMutation = useCallback((owner: Session) => {
    if (owner.pendingEnriching) return null;
    return acquireP4Mutation(mutationOwners.current, owner.tabId, setBusyTabs);
  }, []);
  // Keep the lease through the final refresh, even if starting or ending the activity fails.
  const mutate = useCallback(async <T,>(
    owner: Session, label: string, detail: string | undefined,
    run: (id: string) => Promise<T>, onBusy?: () => T,
  ): Promise<T> => {
    const release = lockMutation(owner);
    if (!release) {
      if (onBusy) return onBusy();
      throw new Error(t("p4-operations.workspaceBusy"));
    }
    try {
      return await runActivity(label, detail, run, false, owner.tabId);
    } finally {
      release();
    }
  }, [lockMutation, runActivity]);

  const [loginOpen, setLoginOpen] = useState(false);
  const cache = useRef(new Map<string, Session>());
  const generation = useRef(0);
  const sessionRef = useRef(session);
  const loginRef = useRef<{ resolve: (value: string | null) => void } | null>(null);
  const activeTabRef = useRef(activeTab);
  const reconnectTabs = useRef(new Set<string>());
  const activePerforceId = activeTab.kind === "repo" && activeTab.vcs === "perforce" ? activeTab.id : "";
  const visibleSession = usableP4Session(session, activePerforceId, loading, error?.message ?? null);
  const [attempt, setAttempt] = useState(0);
  const [loginTarget, setLoginTarget] = useState({ client: "", port: "" });
  const reconnect = useCallback(() => {
    reconnectTabs.current.add(activeTabRef.current.id);
    sessionRef.current = null;
    setLoading(true);
    setError(null);
    setAttempt((value) => value + 1);
  }, []);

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
        if (current?.connection !== connection) throw new LoginCancelled();
        const password = await askPassword(connection);
        if (!password || sessionRef.current?.connection !== connection) throw new LoginCancelled();
        await p4Api.login(connection, password);
        // A reopened workspace may have identical settings but cannot own
        // the previous session's retry, which can itself be a write.
        if (cache.current.get(current.tabId)?.connection !== connection) throw new LoginCancelled();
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

  const bumpFiles = useCallback((owner: Session, changedFiles?: string[]) => {
    updateSession(owner.tabId, latest => latest.connection === owner.connection
      ? { ...latest, filesEpoch: (latest.filesEpoch ?? 0) + 1, changedFiles }
      : latest);
  }, [updateSession]);

  const patch = useCallback((update: Partial<Session>) => {
    const current = sessionRef.current;
    if (!current) return;
    remember({ ...current, ...update });
  }, [remember]);

  const { loadSubmitted, selectSubmitted, setSubmittedFilter, submittedLoading, submittedDescribing, invalidateSubmitted } =
    useP4Submitted({ activePerforceId, sessionRef, cache, updateSession, patch, guard, report });

  const pendingState = useP4Pending({
    sessionRef, cache, visibleSession, ignoreWhitespace, updateSession, guard, bumpFiles, report,
  });
  const { invalidatePending, requestDiff, refresh } = pendingState;

  useEffect(() => {
    const open = new Set(tabs.filter((tab) => tab.kind === "repo" && tab.vcs === "perforce").map((tab) => tab.id));
    for (const tabId of cache.current.keys()) {
      if (!open.has(tabId)) {
        invalidatePending(tabId);
        invalidateSubmitted(tabId);
        cache.current.delete(tabId);
      }
    }
    for (const tabId of reconnectTabs.current) {
      if (!open.has(tabId)) reconnectTabs.current.delete(tabId);
    }
  }, [tabs, invalidatePending, invalidateSubmitted]);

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
      } else {
        requestDiff(resumed, true);
      }
    } else {
      invalidatePending(tab.id);
      invalidateSubmitted(tab.id);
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
        // A restored tab can spell the same root differently from the server.
        let tabId = target.id;
        if (!enriching) {
          if (!sameRepoPath(target.path, opened.connection.root)) {
            const moved = retargetRepoTab(target.id, opened.connection.root, name);
            if (!moved) return;
            tabId = moved.targetId;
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
          diffFor: "", diffError: undefined,
          submitted: [],
          submittedHasMore: true,
          selectedSubmitted: null,
          submittedDetail: null,
          submittedCursor: null,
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
  }, [activePerforceId, attempt, askPassword, finishLogin, invalidatePending, invalidateSubmitted, refresh, refreshRecents, remember, report, requestDiff, retargetRepoTab, setTabMeta]);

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

  return {
    activePerforceId, activeTabRef, reconnectTabs, cache, sessionRef, visibleSession, loading, error, busyTabs, lockMutation,
    ignoreWhitespace, guard, mutate, report, bumpFiles, updateSession, patch, reconnect, finishLogin, loginTarget, loginOpen,
    ...pendingState, loadSubmitted, selectSubmitted, setSubmittedFilter, submittedLoading, submittedDescribing,
  };
}
