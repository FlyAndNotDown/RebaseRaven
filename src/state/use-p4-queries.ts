import { useCallback, useMemo, type RefObject } from "react";
import { t } from "@/i18n";
import { activityApi } from "@/lib/activity";
import { abortableScan } from "@/lib/p4-workspace-scan";
import { p4Api } from "@/lib/p4";
import type { P4Connection } from "@/types/p4";
import type { P4ContextValue } from "./p4-context";
import type { P4Session } from "./p4-session";

type Queries = Pick<P4ContextValue,
  | "listUsers" | "listClients" | "listStreams" | "listDir" | "listDepot" | "searchDepot"
  | "filelog" | "pathHistory" | "describeSubmitted" | "annotate" | "manualResolveView"
  | "listShelves" | "shelfDetail" | "workspaceSettings" | "previewUnshelve"
  | "previewIntegrate" | "previewUndo" | "previewStream" | "previewIntegration"
>;
type DiffQueries = Pick<P4ContextValue, "compareFiles" | "revisionDiff" | "resolveView" | "shelfDiff">;

export function useP4Queries(
  session: RefObject<P4Session | null>,
  guard: <T>(connection: P4Connection, request: () => Promise<T>) => Promise<T>,
  ignoreWhitespace: boolean,
) {
  // Capture the connection once so a login retry cannot target a different tab.
  const read = useCallback(async <T>(request: (connection: P4Connection) => Promise<T>, fallback?: T) => {
    const connection = session.current?.connection;
    if (connection) return guard(connection, () => request(connection));
    if (fallback !== undefined) return fallback;
    throw new Error(t("p4-operations.connectionRequired"));
  }, [session, guard]);

  const queries = useMemo<Queries>(() => ({
    listUsers: () => read(p4Api.listUsers, []),
    listClients: user => user.trim() ? read(c => p4Api.listClients(c, user), []) : Promise.resolve([]),
    listStreams: () => read(({ port, user, charset }) => p4Api.listStreams({ port, user, charset, password: "" }), []),
    listDir: (relative, onNames) => read(c => p4Api.listDir(c, relative, onNames), []),
    listDepot: path => read(c => p4Api.listDepot(c, path), []),
    searchDepot: query => read(c => p4Api.searchDepot(c, query), null),
    filelog: (path, cursor = null) => read(c => p4Api.filelog(c, path, cursor)),
    pathHistory: (path, request) => read(c => p4Api.pathHistory(c, path, request)),
    describeSubmitted: async id => (await read(c => p4Api.describe(c, id))).change,
    annotate: (path, revision) => read(c => p4Api.annotate(c, path, revision)),
    manualResolveView: path => read(c => p4Api.manualResolveView(c, path)),
    listShelves: (user, client, before, loaded, signal) => read(async connection => {
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const reservation = await activityApi.reserve(id);
      try {
        return await abortableScan(signal, id, () => p4Api.listShelves(connection, user, client, before, loaded, id));
      } finally {
        await reservation.close();
      }
    }),
    shelfDetail: id => read(c => p4Api.shelfDetail(c, id)),
    workspaceSettings: () => read(p4Api.workspaceSettings),
    previewUnshelve: request => read(c => p4Api.previewUnshelve(c, request)),
    previewIntegrate: request => read(c => p4Api.previewIntegrate(c, request)),
    previewUndo: request => read(c => p4Api.previewUndo(c, request)),
    previewStream: request => read(c => p4Api.previewStream(c, request)),
    previewIntegration: request => read(c => p4Api.previewIntegration(c, request)),
  }), [read]);

  const diffQueries = useMemo<DiffQueries>(() => ({
    compareFiles: request => read(c => p4Api.compareFiles(c, request, ignoreWhitespace)),
    revisionDiff: (path, rev) => read(c => p4Api.revisionDiff(c, path, rev, ignoreWhitespace), null),
    resolveView: path => read(c => p4Api.resolveView(c, path, ignoreWhitespace), null),
    shelfDiff: (path, id) => read(c => p4Api.shelfDiff(c, path, id, ignoreWhitespace)),
  }), [read, ignoreWhitespace]);

  return { read, queries, diffQueries };
}
