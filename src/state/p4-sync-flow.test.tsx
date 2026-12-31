// @vitest-environment jsdom
import { P4DialogContext, type P4Dialogs } from "./p4-dialogs";
import { act, useContext, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { setLanguagePreference } from "@/i18n";
import { P4_LOGIN, p4Api } from "@/lib/p4";
import { defaultPrefs } from "@/lib/prefs";
import { deferred } from "@/test/deferred";
import { P4Provider, useP4, useP4Pick } from "./p4-context";
import { LoginCancelled } from "./p4-requests";
import type { P4Changelist } from "@/types/p4";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/components/p4/p4-connection-dialog", () => ({ P4ConnectionDialog: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
const tab = { id: "p4:/workspace", kind: "repo", vcs: "perforce", path: "/workspace", name: "example" };
const model = {
  activeTab: tab, tabs: [tab], beginActivity: vi.fn(() => "activity"), patchActivity: vi.fn(), endActivity: vi.fn(),
  runActivity: vi.fn(async (_label: string, _detail: string, run: (id: string) => Promise<unknown>) => run("activity")),
  setTabMeta: vi.fn(), retargetRepoTab: vi.fn(), refreshRecents: vi.fn(),
  prefs: { ...defaultPrefs, p4RefreshMinutes: 0 },
};
vi.mock("@/state/activity-context", () => ({useActivityActions: () => model}));
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => model }));
let state: ReturnType<typeof useP4>, root: Root, host: HTMLDivElement;
const historyRender = vi.fn();
function HistorySubscriber() {
  useP4Pick(["describeSubmitted", "pathHistory"]);
  useLayoutEffect(() => { historyRender(); });
  return null;
}
let activeDialogs: P4Dialogs;
let loginDialog: P4Dialogs["login"];
function Capture() {
  const dialogs = useContext(P4DialogContext)!;
  useLayoutEffect(() => { activeDialogs = dialogs; loginDialog = dialogs.login; });
  const value = useP4();
  useLayoutEffect(() => { state = value; });
  return null;
}
const skipped = {
  failed: true, updated: 1, added: 1, deleted: 0, unchanged: false,
  warnings: {writable: 2}, diagnostics: 0, firstDiagnostic: "",
};

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en"); vi.clearAllMocks();
  vi.spyOn(p4Api, "open").mockResolvedValue({ status: "ready", connection: {
    root: "/workspace", client: "example", port: "perforce.example.com:1666", user: "alice", charset: "", stream: null, server: "",
  }, pending: [] });
  vi.spyOn(p4Api, "refreshPending").mockResolvedValue([]);
  vi.spyOn(p4Api, "sync").mockResolvedValue({ output: skipped, autoResolve: null });
  vi.spyOn(p4Api, "getRevision").mockResolvedValue(skipped);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<P4Provider><Capture /><HistorySubscriber /></P4Provider>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  model.activeTab = tab;
  model.tabs = [tab];
  host.remove();
  vi.restoreAllMocks();
});

async function activate(target: typeof tab, tabs = model.tabs) {
  model.activeTab = target;
  model.tabs = tabs;
  await act(async () => root.render(<P4Provider><Capture /><HistorySubscriber /></P4Provider>));
}

async function closeWorkspace() {
  const other = { ...tab, id: "repo:/other", path: "/other", vcs: "git" };
  await activate(other, [other]);
}

async function reopenWorkspace() {
  const connection = { ...state.connection! };
  await closeWorkspace();
  vi.mocked(p4Api.open).mockResolvedValueOnce({ status: "ready", connection, pending: [] });
  await activate(tab, [tab]);
  expect(state.connection).toEqual(connection);
}

it("keeps the saved tab ID when the server returns an equivalent workspace root", async () => {
  const saved = { ...tab, id: tab.id + "/", path: tab.path + "/" };
  await closeWorkspace();
  await activate(saved, [saved]);
  expect(state.connection?.root).toBe(tab.path);
  expect(model.retargetRepoTab).not.toHaveBeenCalled();
  await act(async () => state.setDescription("Unsubmitted draft"));
  const other = { ...tab, id: "repo:/other", path: "/other", vcs: "git" };
  await activate(other, [saved, other]);
  await activate(saved);
  expect(state.description).toBe("Unsubmitted draft");
  expect(p4Api.open).toHaveBeenCalledTimes(2);
  await act(async () => state.sync());
  expect(model.runActivity).toHaveBeenCalledWith("Getting latest", "example", expect.any(Function), true, saved.id);
});

it("retires open dialogs when the workspace is reopened with identical connection details", async () => {
  await act(async () => {
    state.setConnectionOpen(true);
    state.setWorkspaceOpen(true);
    state.openIntegration();
    state.setStreamOpen(true);
    state.switchStream("//depot/target");
    state.openClean("//depot/path/...");
  });
  expect(state.connectionOpen && state.workspaceOpen).toBe(true);
  expect(activeDialogs.switchStream?.target).toBe("//depot/target");
  expect(activeDialogs.integration).not.toBeNull();
  expect(activeDialogs.stream).not.toBeNull();
  expect(activeDialogs.scan?.scope).toBe("//depot/path/...");
  await reopenWorkspace();
  expect({ connection: state.connectionOpen, workspace: state.workspaceOpen }).toEqual({
    connection: false, workspace: false,
  });
  expect(activeDialogs).toMatchObject({ switchStream: null, integration: null, stream: null, scan: null });
});

it("keeps an old switch completion from closing or reconnecting a reopened session", async () => {
  const next = { ...state.connection!, stream: "//depot/dev" };
  const switched = deferred<typeof next>();
  vi.spyOn(p4Api, "applySwitch").mockReturnValueOnce(switched.promise);
  let save!: Promise<void>;
  await act(async () => { save = state.applySwitch({ target: next.stream }); });
  await reopenWorkspace();
  await act(async () => state.switchStream("//depot/other"));
  await act(async () => { switched.resolve(next); await save; });
  expect(activeDialogs.switchStream?.target).toBe("//depot/other");
  expect(activeDialogs.update).toBeNull();
  expect(p4Api.open).toHaveBeenCalledTimes(2);
});

const nextClient = { port: "perforce.example.com:1666", user: "alice", password: "", charset: "", client: "next" };

it.each(["/workspace", "/moved"])("does not reconfigure a reopened session when an old client save returns %s", async path => {
  const prepared = deferred<string>();
  vi.spyOn(p4Api, "prepareClient").mockReturnValueOnce(prepared.promise);
  let save!: Promise<void>;
  await act(async () => { save = state.saveConnection(nextClient); });
  await reopenWorkspace();
  model.setTabMeta.mockClear();
  await act(async () => { prepared.resolve(path); await save; });
  expect(model.retargetRepoTab).not.toHaveBeenCalled();
  expect(model.setTabMeta).not.toHaveBeenCalled();
  expect(p4Api.open).toHaveBeenCalledTimes(2);
  expect(state.connection?.client).toBe("example");
});

it("invalidates the actual destination tab when saving a client retargets to an existing root", async () => {
  const destination = { ...tab, id: "p4:/another/", path: "/another/" };
  const connection = { ...state.connection!, root: "/another" };
  const open = vi.mocked(p4Api.open);
  open.mockResolvedValueOnce({ status: "ready", connection, pending: [] });
  await activate(destination, [tab, destination]);
  await activate(tab);
  vi.spyOn(p4Api, "prepareClient").mockResolvedValue(connection.root);
  model.retargetRepoTab.mockReturnValueOnce({ targetId: destination.id, duplicate: true });
  await act(async () => state.saveConnection(nextClient));
  expect(model.retargetRepoTab).toHaveBeenCalledExactlyOnceWith(tab.id, connection.root, "next");
  open.mockResolvedValueOnce({ status: "ready", connection: { ...connection, client: "next" }, pending: [] });
  await activate(destination, [destination]);
  expect(open).toHaveBeenCalledTimes(3);
  expect(state.connection?.client).toBe("next");
});

it("drops a submitted history failure after closing the workspace", async () => {
  let fail!: (error: Error) => void;
  const submitted = vi.spyOn(p4Api, "submitted").mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  let read!: Promise<void>;
  await act(async () => { read = state.loadSubmitted(); });
  expect(state.submittedLoading).toBe(true);
  await closeWorkspace();
  expect(submitted.mock.calls[0][3].aborted).toBe(true);
  await act(async () => { fail(new Error("Disconnected")); await read; });
  expect(toast.error).not.toHaveBeenCalled();
});

it("cancels both submitted reads on a filter change and keeps the replacement page active", async () => {
  const page = deferred<Awaited<ReturnType<typeof p4Api.submitted>>>();
  const detail = deferred<Awaited<ReturnType<typeof p4Api.describe>>>();
  const submitted = vi.spyOn(p4Api, "submitted").mockReturnValueOnce(page.promise)
    .mockResolvedValueOnce({ changes: [], hasMore: false, scannedThrough: null });
  const describe = vi.spyOn(p4Api, "describe").mockReturnValueOnce(detail.promise);
  await act(async () => {
    void state.loadSubmitted();
    void state.selectSubmitted("10");
  });
  expect(submitted.mock.calls[0][3].aborted).toBe(false);
  expect(describe.mock.calls[0][2].aborted).toBe(false);
  await act(async () => state.setSubmittedFilter("alice", "example"));
  expect(submitted.mock.calls[0][3].aborted).toBe(true);
  expect(describe.mock.calls[0][2].aborted).toBe(true);
  expect(submitted.mock.calls[1][2]).toMatchObject({ user: "alice", client: "example", before: null });
  expect(submitted.mock.calls[1][3].aborted).toBe(false);
  await act(async () => {
    page.reject(new Error("Stale page"));
    detail.reject(new Error("Stale detail"));
  });
  expect(state.submittedLoading).toBe(false);
  expect(state.submittedDescribing).toBe(false);
  expect(state.submittedError).toBeNull();
  expect(toast.error).not.toHaveBeenCalled();
});

it("finishes the activity without showing a closed workspace's pending refresh error", async () => {
  let fail!: (error: Error) => void;
  vi.mocked(p4Api.refreshPending).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  let read!: Promise<void>;
  await act(async () => { read = state.refresh(); });
  await closeWorkspace();
  await act(async () => { fail(new Error("Disconnected")); await read; });
  expect(model.endActivity).toHaveBeenCalledWith("activity");
  expect(toast.error).not.toHaveBeenCalled();
});

it("shares one automatic login and retries each expired read without opening a prompt", async () => {
  const connection = state.connection!;
  connection.port = "ssl:server.example.com:1666";
  const list = vi.spyOn(p4Api, "listUsers")
    .mockRejectedValueOnce(P4_LOGIN).mockRejectedValueOnce(P4_LOGIN).mockResolvedValue(["alice"]);
  const saved = vi.spyOn(p4Api, "trySavedLogin").mockResolvedValue(true);
  const manual = vi.spyOn(p4Api, "login");
  await act(async () => {
    expect(await Promise.all([state.listUsers(), state.listUsers()])).toEqual([["alice"], ["alice"]]);
  });
  expect(list).toHaveBeenCalledTimes(4);
  expect(saved).toHaveBeenCalledExactlyOnceWith(connection);
  expect(manual).not.toHaveBeenCalled();
  expect(loginDialog.open).toBe(false);
});

it("falls back to an interactive login and only sends the selected credentials", async () => {
  const connection = state.connection!;
  connection.port = "ssl:server.example.com:1666";
  vi.spyOn(p4Api, "listUsers").mockRejectedValueOnce(P4_LOGIN).mockResolvedValue(["alice"]);
  const saved = vi.spyOn(p4Api, "trySavedLogin").mockResolvedValue(false);
  const remember = vi.spyOn(p4Api, "rememberLogin").mockResolvedValue(false);
  let read!: Promise<unknown>;
  await act(async () => { read = state.listUsers(); });
  expect(loginDialog.open).toBe(true);
  await act(async () => {
    loginDialog.finish(" sample ", true);
    expect(await read).toEqual(["alice"]);
  });
  expect(saved).toHaveBeenCalledOnce();
  expect(remember).toHaveBeenCalledExactlyOnceWith({
    port: connection.port, user: "alice", password: " sample ", charset: "",
  });
  expect(toast.warning).toHaveBeenCalledOnce();
});

it("uses a saved login during workspace discovery and ignores a stale result after closing", async () => {
  const connection = {...state.connection!, port: "ssl:server.example.com:1666"};
  await closeWorkspace();
  const open = vi.mocked(p4Api.open).mockResolvedValueOnce({status: "login", connection});
  const attempt = deferred<boolean>();
  const saved = vi.spyOn(p4Api, "trySavedLogin").mockReturnValueOnce(attempt.promise);
  await activate(tab, [tab]);
  expect(saved).toHaveBeenCalledOnce();
  await closeWorkspace();
  await act(async () => attempt.resolve(false));
  expect(loginDialog.open).toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
});

it("shares an expired ticket prompt and in-flight login across concurrent workspace reads", async () => {
  const list = vi.spyOn(p4Api, "listUsers")
    .mockRejectedValueOnce(P4_LOGIN).mockRejectedValueOnce(P4_LOGIN).mockRejectedValueOnce(P4_LOGIN)
    .mockResolvedValue(["example"]);
  const signedIn = deferred<void>();
  const login = vi.spyOn(p4Api, "login").mockReturnValueOnce(signedIn.promise);
  const reads: Promise<unknown>[] = [];
  const request = () => { reads.push(state.listUsers().catch(error => error)); };
  await act(async () => { request(); request(); });
  expect(loginDialog.open).toBe(true);
  await act(async () => loginDialog.finish("example"));
  expect(login).toHaveBeenCalledOnce();
  await act(async () => request());
  expect(loginDialog.open).toBe(false);
  expect(list).toHaveBeenCalledTimes(3);
  await act(async () => {
    signedIn.resolve();
    expect(await Promise.all(reads)).toEqual([["example"], ["example"], ["example"]]);
  });
  expect(list).toHaveBeenCalledTimes(6);
  expect(login).toHaveBeenCalledOnce();
});

it("rejects all waiters on cancellation and ignores a response from the previous prompt", async () => {
  vi.spyOn(p4Api, "listUsers").mockRejectedValue(P4_LOGIN);
  const login = vi.spyOn(p4Api, "login").mockResolvedValue(undefined);
  const request = () => state.listUsers().catch(error => error);
  let reads!: Promise<unknown>[];
  await act(async () => { reads = [request(), request()]; });
  const previous = loginDialog;
  await act(async () => {
    previous.finish(null);
    for (const error of await Promise.all(reads)) expect(error).toBeInstanceOf(LoginCancelled);
  });
  let next!: Promise<unknown>;
  await act(async () => { next = request(); });
  expect(loginDialog.open).toBe(true);
  await act(async () => previous.finish("example"));
  expect(login).not.toHaveBeenCalled();
  expect(loginDialog.open).toBe(true);
  await act(async () => { loginDialog.finish(null); expect(await next).toBeInstanceOf(LoginCancelled); });
});

it("does not restart workspace discovery after the opening login outlives its tab", async () => {
  const connection = state.connection!;
  await closeWorkspace();
  const open = vi.mocked(p4Api.open).mockResolvedValueOnce({ status: "login", connection });
  const pending = deferred<void>();
  vi.spyOn(p4Api, "login").mockReturnValueOnce(pending.promise);
  await activate(tab, [tab]);
  expect(loginDialog.open).toBe(true);
  await act(async () => loginDialog.finish("example"));
  await closeWorkspace();
  await act(async () => pending.resolve());
  expect(open).toHaveBeenCalledTimes(2);
});

it("does not retry a command when login completes after close and reopen", async () => {
  const list = vi.spyOn(p4Api, "listUsers").mockRejectedValueOnce(P4_LOGIN).mockResolvedValue(["alice"]);
  let finish!: () => void;
  const login = vi.spyOn(p4Api, "login").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let read!: Promise<unknown>;
  await act(async () => { read = state.listUsers().catch(error => error); });
  expect(loginDialog.open).toBe(true);
  await act(async () => { loginDialog.finish("example"); });
  expect(login).toHaveBeenCalledOnce();
  await reopenWorkspace();
  await act(async () => {
    finish();
    expect(await read).toBeInstanceOf(LoginCancelled);
  });
  expect(list).toHaveBeenCalledOnce();
});

it("discards a completed file move's refresh for a reopened session", async () => {
  let finish!: () => void;
  vi.spyOn(p4Api, "moveFile").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let move!: Promise<boolean>;
  await act(async () => { move = state.renameFile("/workspace/old.txt", "new.txt"); });
  await reopenWorkspace();
  vi.mocked(p4Api.refreshPending).mockClear();
  await act(async () => { finish(); expect(await move).toBe(true); });
  expect(p4Api.refreshPending).not.toHaveBeenCalled();
});

const selection = { files: [{ depotPath: "//depot/main/scene", action: "edit", rev: "1" }], total: 2, stream: false };

it.each([
  ["submitChange", "submit"],
  ["submitShelf", "submitShelf"],
] as const)("waits for the full pending refresh before announcing %s", async (action, command) => {
  const submit = vi.spyOn(p4Api, command).mockResolvedValue(undefined);
  let finish!: () => void;
  vi.mocked(p4Api.refreshPending).mockImplementationOnce(async (_, preview) => {
    preview?.([]);
    await new Promise<void>(resolve => { finish = resolve; });
    return [];
  });
  let result!: Promise<boolean>;
  await act(async () => { result = state[action]("42", "Update scene", selection); });
  expect(submit).toHaveBeenCalledExactlyOnceWith(expect.anything(), "42", "Update scene", selection);
  expect(state.busy).toBe(true);
  expect(toast.success).not.toHaveBeenCalled();
  await act(async () => { finish(); expect(await result).toBe(true); });
  expect(state.busy).toBe(false);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith("Submitted");
});

it("reports a refresh failure as a warning without asking to resubmit", async () => {
  const submit = vi.spyOn(p4Api, "submit").mockResolvedValue(undefined);
  vi.mocked(p4Api.refreshPending).mockRejectedValueOnce(new Error("Offline"));
  await act(async () => { expect(await state.submitChange("42", "Update scene", selection)).toBe(true); });
  expect(submit).toHaveBeenCalledOnce();
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith("Submitted", {
    description: "Could not refresh pending changes: Offline",
  });
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it("refreshes after a rejected default submit without announcing success", async () => {
  vi.spyOn(p4Api, "submit").mockRejectedValueOnce(new Error("Submit rejected"));
  await act(async () => { expect(await state.submitChange("default", "Update scene", selection)).toBe(false); });
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

it("keeps a confirmed changelist when its refresh fails and retries only the read", async () => {
  const create = vi.spyOn(p4Api, "newChange").mockResolvedValue("123");
  vi.mocked(p4Api.refreshPending).mockRejectedValueOnce(new Error("Connection lost"));
  await act(async () => { expect(await state.createChange("Review changes")).toBe(true); });
  expect(toast.warning).toHaveBeenCalledWith("Could not refresh pending changes: Connection lost");
  expect(state.busy).toBe(false);
  await act(async () => { await state.refresh(); });
  expect(create).toHaveBeenCalledOnce();
  expect(p4Api.refreshPending).toHaveBeenCalledTimes(2);
});

const shelfFile = {
  depotPath: "//depot/main/scene", localPath: "/workspace/scene", action: "edit", rev: "2",
  shelved: true, binary: false, status: "edit", detail: "",
};
const pendingShelf: P4Changelist = {
  id: "42", user: "alice", client: "example", status: "pending", description: "Scene",
  time: 0, shelved: true, files: [],
};

it("loads the opened preview if the selected shelved version of the same path is gone", async () => {
  const path = shelfFile.depotPath;
  const summary = { ...pendingShelf, files: [{ ...shelfFile, shelved: false }] };
  vi.mocked(p4Api.refreshPending).mockResolvedValue([summary]);
  const opened = { path, oldPath: null, binary: false, truncated: false, lines: [] };
  const read = vi.spyOn(p4Api, "openedDiff").mockResolvedValue(opened);
  vi.spyOn(p4Api, "shelfDiff").mockResolvedValue({ ...opened, binary: true });
  vi.spyOn(p4Api, "shelfDetail")
    .mockResolvedValueOnce({ ...pendingShelf, files: [shelfFile] })
    .mockResolvedValueOnce(pendingShelf);
  await act(async () => state.refresh());
  await act(async () => state.loadPendingShelf("42"));
  await act(async () => state.selectFile(path, true, "42"));
  expect(state.diff).toMatchObject({ binary: true });
  read.mockClear();
  await act(async () => state.refresh());
  await act(async () => state.loadPendingShelf("42"));
  expect(state.selectedFile).toBe(path);
  expect(state.selectedShelved).toBe(false);
  expect(state.diffLoading).toBe(false);
  expect(state.diff).toEqual(opened);
  expect(read).toHaveBeenCalledOnce();
});

it("coalesces a shelf read and retries its failure only on explicit request", async () => {
  vi.mocked(p4Api.refreshPending).mockResolvedValueOnce([pendingShelf]);
  const detail = vi.spyOn(p4Api, "shelfDetail")
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({ ...pendingShelf, files: [shelfFile] });
  const diff = vi.spyOn(p4Api, "shelfDiff").mockResolvedValue({
    path: shelfFile.depotPath, oldPath: null, binary: false, truncated: false, lines: [],
  });
  await act(async () => state.refresh());
  await act(async () => { await Promise.all([state.loadPendingShelf("42"), state.loadPendingShelf("42")]); });
  await act(async () => state.loadPendingShelf("42"));
  expect(state.pendingShelves["42"]).toMatchObject({ status: "error", message: "Unavailable" });
  expect(detail).toHaveBeenCalledExactlyOnceWith(state.connection, "42", true);
  expect(diff).not.toHaveBeenCalled();
  await act(async () => state.loadPendingShelf("42", true));
  expect(detail).toHaveBeenCalledTimes(2);
  expect(state.selectedShelved).toBe(true);
  expect(state.diff).toMatchObject({ path: shelfFile.depotPath });
  expect(diff).toHaveBeenCalledOnce();
});

it.each(["yours", "theirs", "merge"] as const)("refreshes only the resolved path after accepting %s", async mode => {
  const file = { ...shelfFile, shelved: false, status: "conflict" };
  const result = { ...file, status: "edit" };
  const change = { ...pendingShelf, shelved: false, files: [file] };
  vi.mocked(p4Api.refreshPending).mockResolvedValueOnce([change]);
  vi.spyOn(p4Api, "openedDiff").mockResolvedValue({
    path: file.depotPath, oldPath: null, binary: false, truncated: false, lines: [],
  });
  const accept = vi.spyOn(p4Api, "resolveAccept").mockResolvedValue(undefined);
  const files = vi.spyOn(p4Api, "pendingFiles").mockResolvedValue([{ change: change.id, file: result }]);
  await act(async () => state.refresh());
  await act(async () => state.setDescription("Still editing"));
  await act(async () => { expect(await state.resolveAccept(file.depotPath, mode)).toBe(true); });
  expect(accept).toHaveBeenCalledExactlyOnceWith(state.connection, file.depotPath, mode);
  expect(files).toHaveBeenCalledExactlyOnceWith(state.connection, [file.depotPath]);
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(state.pending[0].files).toEqual([result]);
  expect(state.description).toBe("Still editing");
  expect(state.selectedFile).toBe(file.depotPath);
  expect(state.busy).toBe(false);
});

it("keeps the original resolve error when rereading the workspace also fails", async () => {
  vi.spyOn(p4Api, "resolveAccept").mockRejectedValueOnce(new Error("Resolve rejected"));
  vi.mocked(p4Api.refreshPending).mockRejectedValueOnce(new Error("Offline"));
  await act(async () => { expect(await state.resolveAccept(shelfFile.depotPath, "merge")).toBe(false); });
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Resolve rejected");
  expect(toast.success).not.toHaveBeenCalled();
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

it("keeps the reviewed conflict fingerprint through external editing and rejected apply", async () => {
  const path = shelfFile.depotPath;
  const review = { base: "base", yours: "one", theirs: "two", fingerprint: "reviewed" };
  vi.spyOn(p4Api, "manualResolveView").mockResolvedValue(review);
  const edit = vi.spyOn(p4Api, "manualResolveExternal").mockResolvedValue("edited\n");
  const apply = vi.spyOn(p4Api, "manualResolveApply").mockRejectedValueOnce(new Error("File changed"));
  const { fingerprint } = await state.manualResolveView(path);
  await act(async () => {
    const edited = await state.manualResolveExternal(path, "draft", fingerprint);
    await expect(state.manualResolveApply(path, edited, fingerprint)).rejects.toThrow("File changed");
  });
  expect(edit).toHaveBeenCalledExactlyOnceWith(state.connection, path, "draft", fingerprint, model.prefs.p4MergeTool);
  expect(apply).toHaveBeenCalledExactlyOnceWith(state.connection, path, "edited\n", fingerprint);
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(toast.success).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it("shows Pending files before status enrichment and updates their conflict status", async () => {
  const file = {
    depotPath: "//depot/sample.txt", localPath: "/workspace/sample.txt", action: "edit",
    rev: "2", shelved: false, binary: false, status: "", detail: "",
  };
  const summary = {
    id: "42", user: "alice", client: "example", status: "pending", description: "Review",
    time: 0, shelved: false, files: [file], stream: null, shelvedStream: null,
  };
  let finish!: () => void;
  vi.mocked(p4Api.refreshPending).mockImplementationOnce(async (_connection, preview) => {
    preview?.([summary]);
    await new Promise<void>((resolve) => { finish = resolve; });
    return [{ ...summary, files: [{ ...file, status: "conflict" }] }];
  });
  const diff = vi.spyOn(p4Api, "openedDiff").mockResolvedValue({
    path: file.depotPath, oldPath: null, binary: false, truncated: false, lines: [],
  });
  let refresh!: Promise<void>;
  await act(async () => { refresh = state.refresh(); });
  expect(state.pending[0].files[0]).toEqual(file);
  expect(state.busy).toBe(true);
  expect(diff).not.toHaveBeenCalled();
  await act(async () => { finish(); await refresh; });
  expect(state.pending[0].files[0].status).toBe("conflict");
  expect(state.selectedFile).toBe(file.depotPath);
  expect(state.busy).toBe(false);
  expect(diff).toHaveBeenCalledOnce();
});

it("reports partial sync as one warning and finishes refreshing and releasing the workspace", async () => {
  await act(async () => state.sync());
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith("Skipped 2 writable files");
  expect(toast.error).not.toHaveBeenCalled(); expect(toast.success).not.toHaveBeenCalled();
  expect(p4Api.refreshPending).toHaveBeenCalled();
  expect(model.runActivity).toHaveBeenCalledExactlyOnceWith("Getting latest", "example", expect.any(Function), true, tab.id);
  expect(p4Api.sync).toHaveBeenCalledWith(expect.objectContaining({ client: "example" }), [], "activity", false);
  expect(state.busy).toBe(false);
});

it("uses the same skipped-file warning for revision updates", async () => {
  await act(async () => { await state.getRevision({
    paths: ["//depot/a.txt"], mode: "latest", value: "", force: false, safe: false,
    changelistFilesOnly: false, removeNotInLabel: true, preview: false,
  }).catch(() => {}); });
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith("Skipped 2 writable files");
  expect(toast.error).not.toHaveBeenCalled(); expect(state.busy).toBe(false);
});

it("reports busy and unreplaceable files once after the sync completes", async () => {
  vi.mocked(p4Api.sync).mockResolvedValueOnce({
    output: { ...skipped, failed: false, warnings: { inUse: 2, targetExists: 1 } }, autoResolve: null,
  });
  await act(async () => state.sync());
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith("Skipped 2 files in use by another process · Skipped 1 file because the existing target could not be replaced");
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it("keeps a mixed transport failure as an error", async () => {
  vi.mocked(p4Api.sync).mockResolvedValueOnce({ output: { ...skipped, diagnostics: 1, firstDiagnostic: "TCP receive failed." }, autoResolve: null });
  await act(async () => state.sync());
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("TCP receive failed. · Skipped 2 writable files");
  expect(toast.warning).not.toHaveBeenCalled(); expect(state.busy).toBe(false);
});

it("summarizes successful revision updates instead of showing the last file path", async () => {
  vi.mocked(p4Api.getRevision).mockResolvedValueOnce({...skipped, failed:false, added:0, warnings:{}});
  await act(async () => { await state.getRevision({
    paths: ["//depot/a.txt"], mode: "latest", value: "", force: false, safe: false,
    changelistFilesOnly: false, removeNotInLabel: true, preview: false,
  }); });
  expect(toast.success).toHaveBeenCalledExactlyOnceWith("Updated 1 file.");
});

function delayNextActivity() {
  const reserved = deferred<void>();
  model.runActivity.mockImplementationOnce(async (_label, _detail, run) => {
    await reserved.promise;
    return run("activity");
  });
  return reserved.resolve;
}

it.each(["latest", "revision"])("drops a %s sync reserved by a closed workspace and releases the lock", async kind => {
  const resume = delayNextActivity();
  const onActivity = vi.fn();
  let result!: Promise<unknown>;
  await act(async () => {
    result = kind === "latest" ? state.sync() : state.getRevision({
      paths: ["//depot/a.txt"], mode: "latest", value: "", force: true, safe: false,
      changelistFilesOnly: false, removeNotInLabel: true, preview: false,
    }, onActivity);
  });
  expect(state.busy).toBe(true);
  await reopenWorkspace();
  vi.mocked(p4Api.refreshPending).mockClear();
  await act(async () => { resume(); await result; });
  expect(p4Api.sync).not.toHaveBeenCalled();
  expect(p4Api.getRevision).not.toHaveBeenCalled();
  expect(onActivity).not.toHaveBeenCalled();
  expect(p4Api.refreshPending).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
  await act(async () => state.sync());
  expect(p4Api.sync).toHaveBeenCalledOnce();
});

it("keeps a reserved sync with its open workspace when another tab becomes active", async () => {
  const resume = delayNextActivity();
  const connection = state.connection;
  let sync!: Promise<void>;
  await act(async () => { sync = state.sync(["//depot/main/..."]); });
  const other = { ...tab, id: "repo:/other", path: "/other", vcs: "git" };
  await activate(other, [tab, other]);
  await act(async () => { resume(); await sync; });
  expect(p4Api.sync).toHaveBeenCalledExactlyOnceWith(connection, ["//depot/main/..."], "activity", model.prefs.p4AutoResolveAfterSync);
});

it("refreshes after cancelling Get latest and unlocks the workspace for a retry", async () => {
  let finishRefresh!: (changes: P4Changelist[]) => void;
  vi.mocked(p4Api.refreshPending).mockReturnValueOnce(new Promise(resolve => { finishRefresh = resolve; }));
  vi.mocked(p4Api.sync).mockRejectedValueOnce("Cancelled");
  await act(async () => state.sync());
  expect(toast.info).toHaveBeenCalledExactlyOnceWith("Cancelled: Get latest");
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
  await act(async () => state.sync());
  expect(p4Api.sync).toHaveBeenCalledTimes(2);
  await act(async () => finishRefresh([]));
});

it.each([false, true])("cancels Get Revision (preview: %s) without dismissing its form", async (preview) => {
  vi.mocked(p4Api.getRevision).mockRejectedValueOnce("Cancelled");
  const onActivity = vi.fn();
  await act(async () => {
    await expect(state.getRevision({
      paths: ["//depot/a.txt"], mode: "latest", value: "", force: false, safe: false,
      changelistFilesOnly: false, removeNotInLabel: true, preview,
    }, onActivity)).resolves.toBeNull();
  });
  expect(onActivity).toHaveBeenCalledExactlyOnceWith("activity");
  expect(model.runActivity).toHaveBeenCalledExactlyOnceWith(
    preview ? "Previewing revision" : "Getting revision", "example", expect.any(Function), true, tab.id,
  );
  expect(p4Api.refreshPending).toHaveBeenCalledTimes(preview ? 0 : 1);
  expect(toast.error).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it("keeps history subscribers idle when the pending description changes", async () => {
  historyRender.mockClear();
  await act(async () => state.setDescription("A different description"));
  expect(state.description).toBe("A different description");
  expect(historyRender).not.toHaveBeenCalled();
});

it("removes an obsolete pending diff after a quiet failure and retries just the preview", async () => {
  const path = "//depot/app.ts";
  vi.mocked(p4Api.refreshPending).mockResolvedValue([{
    id: "42", user: "alice", client: "example", status: "pending", description: "Review", time: 0, shelved: false,
    files: [{ depotPath: path, localPath: "", action: "edit", rev: "1", shelved: false, binary: false, status: "", detail: "" }],
  }]);
  const diff = { path, oldPath: null, binary: false, truncated: false, lines: [] };
  const read = vi.spyOn(p4Api, "openedDiff").mockResolvedValue(diff);
  await act(async () => state.refresh());
  expect(state.diff).toEqual(diff);
  read.mockRejectedValueOnce(new Error("Offline"));
  await act(async () => state.refresh(true));
  expect(state.diff).toBeNull();
  expect(state.diffLoading).toBe(false);
  expect(state.diffError).toContain("Offline");
  expect(toast.error).not.toHaveBeenCalled();
  await act(async () => state.retryDiff());
  expect(state.diffError).toBeNull();
  expect(state.diff).toEqual(diff);
  expect(p4Api.refreshPending).toHaveBeenCalledTimes(2);
});

it("keeps the newest submitted selection when delayed reads settle out of order", async () => {
  const reads: Array<() => void> = [];
  const describe = vi.spyOn(p4Api, "describe").mockImplementation((_connection, id) => new Promise(resolve => {
    reads.push(() => resolve({
      change: { id, user: "alice", client: "example", status: "submitted", description: id, time: 0, shelved: false, files: [] },
      diffs: [],
    }));
  }));
  await act(async () => {
    for (let id = 1; id <= 20; id++) void state.selectSubmitted(String(id));
  });
  expect(state.submittedLoading).toBe(false);
  expect(state.submittedDescribing).toBe(true);
  expect(describe.mock.calls.slice(0, -1).every(([, , signal]) => signal.aborted)).toBe(true);
  expect(describe.mock.calls[19][2].aborted).toBe(false);
  await act(async () => reads[0]());
  expect(state.submittedDescribing).toBe(true);
  await act(async () => reads[19]());
  expect(state.submittedDescribing).toBe(false);
  await act(async () => { for (const finish of reads.slice(1, 19)) finish(); });
  expect(state.submittedDetail?.id).toBe("20");
  expect(toast.error).not.toHaveBeenCalled();
});

it("tracks completed files across changelists and clears the percentage before refreshing", async () => {
  const progress: (number | undefined)[] = [];
  vi.spyOn(p4Api, "shelve").mockImplementation(async () => {
    progress.push(model.patchActivity.mock.lastCall?.[1]?.progress);
  });
  await act(async () => {
    await state.shelveFiles([
      { change: "12", path: "//depot/a" },
      { change: "13", path: "//depot/b" },
      { change: "12", path: "//depot/c" },
      { change: "default", path: "//depot/d" },
    ]);
  });
  expect(progress).toEqual([0, 66]);
  expect(model.patchActivity).toHaveBeenLastCalledWith("activity", { progress: undefined });
});

it("only requests the target preview when undo selects a conflict in another file", async () => {
  const request = { path: "//depot/main/scene", selector: { mode: "revision" as const, revision: "2" }, changeId: "42" };
  const preview = { target: "/workspace/scene", fingerprint: "approved", output: "" };
  const files = ["first", "scene"].map(name => ({
    depotPath: "//depot/main/" + name, localPath: "/workspace/" + name, action: "edit", rev: "2",
    shelved: false, binary: false, status: name === "scene" ? "conflict" : "edit", detail: "",
  }));
  vi.spyOn(p4Api, "applyUndo").mockResolvedValue("done");
  vi.mocked(p4Api.refreshPending).mockResolvedValueOnce([{
    id: "42", user: "alice", client: "example", status: "pending", description: "Undo",
    time: 0, shelved: false, files,
  }]);
  const diff = vi.spyOn(p4Api, "openedDiff").mockImplementation(async (_, path) =>
    ({ path, oldPath: null, binary: false, truncated: false, lines: [] }));
  await act(async () => { await state.applyUndo(request, preview); });
  expect(state.selectedFile).toBe(request.path);
  expect(state.resolveRequest).toMatchObject({ change: request.changeId, path: request.path });
  expect(diff.mock.calls.map(call => call[1])).toEqual([request.path]);
  await act(async () => state.dismissResolveRequest(state.resolveRequest!.id));
  expect(state.resolveRequest).toBeNull();
});

it.each(["success", "failure"])("ignores a superseded post-undo refresh on late %s", async outcome => {
  const request = { path: "//depot/main/scene", selector: { mode: "revision" as const, revision: "2" }, changeId: "42" };
  const preview = { target: request.path, fingerprint: "approved", output: "" };
  const pending = ["default", "42"].map(id => ({
    id, user: "alice", client: "example", status: "pending", description: id,
    time: 0, shelved: false, files: [],
  }));
  let finish!: () => void;
  vi.spyOn(p4Api, "applyUndo").mockResolvedValue("done");
  vi.mocked(p4Api.refreshPending).mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    if (outcome === "failure") throw new Error("Old request failed");
    return pending;
  }).mockResolvedValueOnce(pending);
  let undo!: Promise<string>;
  await act(async () => { undo = state.applyUndo(request, preview); });
  await act(async () => state.refresh());
  await act(async () => state.selectChange("default"));
  await act(async () => state.setDescription("New draft"));
  await act(async () => { finish(); expect(await undo).toBe("done"); });
  expect(state.selectedChange).toBe("default");
  expect(state.description).toBe("New draft");
  expect(toast.warning).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it("blocks overlapping undo and releases the owner even if recovery fails", async () => {
  const request = { path: "//depot/main/scene", selector: { mode: "revision" as const, revision: "2" }, changeId: "42" };
  const preview = { target: request.path, fingerprint: "approved", output: "" };
  const undo = vi.spyOn(p4Api, "applyUndo").mockRejectedValueOnce(new Error("Undo failed")).mockResolvedValue("done");
  vi.mocked(p4Api.refreshPending).mockRejectedValueOnce(new Error("Offline"));
  await act(async () => {
    const first = state.applyUndo(request, preview);
    const second = state.applyUndo(request, preview);
    await Promise.all([
      expect(first).rejects.toThrow("Undo failed"),
      expect(second).rejects.toThrow(/current workspace operation/i),
    ]);
  });
  expect(undo).toHaveBeenCalledExactlyOnceWith(state.connection, request, preview.fingerprint);
  expect(state.busy).toBe(false);
  await act(async () => { expect(await state.applyUndo(request, preview)).toBe("done"); });
  expect(undo).toHaveBeenCalledTimes(2);
  expect(state.busy).toBe(false);
});

it("invalidates only the workspace that started a background sync", async () => {
  const other = { ...tab, id: "p4:/other", path: "/other" };
  const initial = state.filesEpoch;
  let finish!: () => void;
  vi.mocked(p4Api.sync).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ output: skipped, autoResolve: null });
  }));
  vi.mocked(p4Api.open).mockResolvedValueOnce({
    status: "ready", connection: { ...state.connection!, client: "other", root: other.path }, pending: [],
  });
  let sync!: Promise<unknown>;
  await act(async () => { sync = state.sync(); });
  await activate(other, [tab, other]);
  expect(state.connection?.root).toBe(other.path);
  const before = state.filesEpoch;
  await act(async () => { finish(); await sync; });
  expect(state.filesEpoch).toBe(before);
  await activate(tab);
  expect(state.filesEpoch).toBe(initial + 1);
});

it("rejects stale shelf and changelist actions before starting a mutation", async () => {
  const remove = vi.spyOn(p4Api, "deleteShelf").mockResolvedValue(undefined);
  const discard = vi.spyOn(p4Api, "deleteChange").mockResolvedValue(undefined);
  const otherShelf = { ...pendingShelf, id: "43" };
  const empty = { ...pendingShelf, id: "44", shelved: false };
  vi.mocked(p4Api.refreshPending).mockResolvedValue([pendingShelf, otherShelf, empty]);
  await act(async () => state.refresh());
  const connection = state.connection!;
  const replaced = { ...connection };
  await act(async () => {
    state.selectChange("43");
    await state.deleteSelectedShelf("42", connection);
    await state.deleteSelectedShelf("43", replaced);
    state.selectChange("44");
    await state.deleteSelectedShelf("44", connection);
    expect(await state.deleteChange("44", replaced)).toBe(false);
    expect(await state.deleteChange("42", connection)).toBe(false);
  });
  expect(remove).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
  await act(async () => { expect(await state.deleteChange("44", connection)).toBe(true); });
  expect(discard).toHaveBeenCalledExactlyOnceWith(connection, "44");
});

it.each([
  ["shelveSelected", "shelve"],
  ["deleteSelectedShelf", "deleteShelf"],
] as const)("keeps %s on the original changelist during a selection change", async (action, command) => {
  let finish!: () => void;
  const run = vi.spyOn(p4Api, command).mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  vi.mocked(p4Api.refreshPending).mockResolvedValue([pendingShelf]);
  await act(async () => state.refresh());
  vi.mocked(p4Api.refreshPending).mockClear();
  await act(async () => state.selectChange("42"));
  let pending!: Promise<void>;
  await act(async () => { pending = state[action]("42", state.connection!); });
  await act(async () => state.selectChange("43"));
  expect(run).toHaveBeenCalledExactlyOnceWith(state.connection, "42");
  await act(async () => { finish(); await pending; });
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

const reviewedRevert = [{ change: "42", path: "//depot/main/scene", action: "add", rev: "1" }];

it("never replays a revert against a reopened workspace with the same connection details", async () => {
  const revert = vi.spyOn(p4Api, "revert").mockResolvedValue(undefined);
  const connection = state.connection!;
  await reopenWorkspace();
  await act(async () => {
    expect(await state.revertPaths(connection, reviewedRevert, true)).toBe(false);
    expect(await state.revertPaths(state.connection!, [], true)).toBe(false);
  });
  expect(revert).not.toHaveBeenCalled();
});

it.each(["submitChange", "submitShelf", "revertPaths", "revertUnchanged"] as const)(
  "invalidates cached directory state after %s", async action => {
    const epoch = state.filesEpoch;
    vi.spyOn(p4Api, "submit").mockResolvedValue(undefined);
    vi.spyOn(p4Api, "submitShelf").mockResolvedValue(undefined);
    vi.spyOn(p4Api, "revert").mockResolvedValue(undefined);
    vi.spyOn(p4Api, "revertUnchanged").mockResolvedValue(undefined);
    await act(async () => {
      if (action === "revertPaths") await state.revertPaths(state.connection!, reviewedRevert, false);
      else if (action === "revertUnchanged") await state.revertUnchanged();
      else await state[action]("42", "Update", selection);
    });
    if (action === "revertPaths") expect(p4Api.revert).toHaveBeenCalledExactlyOnceWith(state.connection, reviewedRevert, false);
    expect(state.filesEpoch).toBe(epoch + 1);
  },
);

it("ends detail loading on failure and retries the selected change", async () => {
  const change = { id: "42", user: "alice", client: "example", status: "submitted", description: "Review", time: 0, shelved: false, files: [] };
  vi.spyOn(p4Api, "describe").mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ change, diffs: [] });
  await act(async () => state.selectSubmitted("42"));
  expect(state.submittedDescribing).toBe(false);
  expect(state.submittedError).toContain("Offline");
  await act(async () => state.selectSubmitted("42"));
  expect(state.submittedDetail?.id).toBe("42");
  expect(state.submittedError).toBeNull();
});

it("lets a manual refresh replace a stale background read with a large default changelist", async () => {
  const files = Array.from({ length: 4096 }, (_, i) => ({
    depotPath: "//depot/example/item-" + i, localPath: "", action: "delete", rev: "3",
    binary: true, shelved: false, detail: "", status: "delete",
  }));
  const change = {
    id: "default", user: "alice", client: "example", status: "pending", description: "",
    time: 0, shelved: false, files,
  };
  let finish!: () => void;
  const refresh = vi.mocked(p4Api.refreshPending);
  refresh.mockImplementationOnce(async (_, preview) => {
    await new Promise<void>(resolve => { finish = resolve; });
    preview?.([]);
    return [];
  }).mockResolvedValueOnce([change]);
  vi.spyOn(p4Api, "openedDiff").mockRejectedValue(new Error("File removed"));
  let background!: Promise<void>;
  await act(async () => { background = state.refresh(true); });
  await act(async () => state.refresh());
  await act(async () => { finish(); await background; });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(refresh.mock.calls.map(call => call[3])).toEqual([false, true]);
  expect(state.pending[0].files).toHaveLength(files.length);
  expect(state.pending[0].files.at(-1)).toEqual(files.at(-1));
});

const groupedFiles = [
  { change: "10", path: "//depot/a", shelved: false },
  { change: "20", path: "//depot/b", shelved: false },
];

it("reloads pending shelves after a later group fails without reporting success", async () => {
  vi.spyOn(p4Api, "shelve").mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Busy"));
  await act(async () => { expect(await state.shelveFiles(groupedFiles)).toBe(false); });
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
  expect(toast.success).not.toHaveBeenCalled();
  expect(state.busy).toBe(false);
});

it.each(["shelve", "restoreShelf"] as const)("only retries the interrupted %s group after login", async command => {
  vi.spyOn(p4Api, "login").mockResolvedValue(undefined);
  const fail = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(P4_LOGIN).mockResolvedValue(undefined);
  vi.spyOn(p4Api, "shelve").mockImplementation(async (_, id) => fail(id));
  vi.spyOn(p4Api, "restoreShelf").mockImplementation(async (_, { changeId }) => { await fail(changeId); return []; });
  let run!: Promise<unknown>;
  await act(async () => {
    run = command === "shelve" ? state.shelveFiles(groupedFiles)
      : state.placeFiles(groupedFiles.map(file => ({ ...file, shelved: true })), "30", false);
  });
  expect(loginDialog.open).toBe(true);
  await act(async () => { loginDialog.finish("example"); await run; });
  expect(fail.mock.calls.flat()).toEqual(["10", "20", "20"]);
  expect(p4Api.refreshPending).toHaveBeenCalledOnce();
});

it("cancels the previous pending diff and coalesces rapid selections", async () => {
  const diff = { path: "//depot/old", oldPath: null, binary: false, truncated: false, lines: [] };
  const read = vi.spyOn(p4Api, "openedDiff").mockImplementationOnce((_, _path, _mode, signal) =>
    new Promise(resolve => signal.addEventListener("abort", () => resolve(diff))))
    .mockImplementation(async (_, path) => ({ ...diff, path }));
  await act(async () => state.selectFile(diff.path));
  await act(async () => {
    for (let i = 0; i < 20; i++) state.selectFile("//depot/file-" + i);
  });
  expect(read.mock.calls[0][3].aborted).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(state.diff).toEqual({ ...diff, path: "//depot/file-19" });
});
