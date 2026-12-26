// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { WorkspaceNavigationProvider, useWorkspaceNavigation } from "@/state/workspace-navigation";
import { workspaceApi } from "@/lib/workspace";
import { WorkspaceProvider } from "@/state/workspace-context";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { GitProvider, useGitPick } from "@/state/git-context";
import { ChangesPane } from "@/components/changes-pane";
import { AppToolbar } from "@/components/app-toolbar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { resolveCommitEditor } from "@/state/commit-editor";
import { activityApi } from "@/lib/activity";
import { deleteBranchBatch } from "@/lib/branch-deletion";
import { deferred } from "@/test/deferred";
import { fillText, pressKey } from "@/test/input";
import detectionPayload from "@/test/ambiguous-repository.json?raw";
import { gitApi } from "@/lib/git";
import { captureHead } from "./use-head-scope";
import { defaultPrefs } from "@/lib/prefs";
import { setLanguagePreference } from "@/i18n";
import type { WorkspaceSnapshot } from "@/types/git";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
const A = "/work/first",
  B = "/work/second";
let model: ReturnType<typeof useModel>, root: Root, container: HTMLDivElement;
let snapshots: Record<string, WorkspaceSnapshot>;
let pending: {
  path: string;
  resolve: (value: WorkspaceSnapshot) => void;
  reject: (error: Error) => void;
}[];
function initial(path: string): WorkspaceSnapshot {
  return {
    repo: {
      path,
      name: path.split("/").pop() || "repository",
      headId: "first",
      currentBranch: "main",
      isDetached: false,
      ahead: 0,
      behind: 0,
      upstream: null,
      rebase: null,
      operation: null,
    },
    status: {
      staged: [
        { path: "file.txt", kind: "modified", staged: true, oldPath: null },
      ],
      unstaged: [],
    },
    branches: {
      current: "main",
      isDetached: false,
      local: [],
      remote: [],
      tags: [],
    },
    remotes: [],
    stashes: [],
    headCommit: {
      id: "first",
      shortId: "first",
      summary: "Original summary",
      body: "Original details",
      authorName: "Alice",
      authorEmail: "alice@example.com",
      timestamp: 0,
      parents: [],
      refs: [],
      onCurrentBranch: true,
      onTrackingBranch: false,
    },
  };
}
function useModel() {
  const navigation = useWorkspaceNavigation();
  const git = useGitPick([
    "snapshot",
    "activeTabId",
    "activeTab",
    "view",
    "commitEditor",
    "commitDraft",
    "loading",
    "prefsReady",
    "prefs",
    "updatePrefs",
    "updatePanelLayout",
    "selectChange",
    "changeDiff",
    "changeDiffError",
    "commits",
    "commitsLoading",
    "commitsError",
    "setHistoryRevs",
    "loadMoreCommits",
    "setActiveTab",
    "setView",
    "setCommitEditor",
    "commit",
    "stage",
    "discard",
    "stashSave",
    "saveConflict",
    "deleteBranch",
    "deleteTag",
    "deleteRemote",
    "commitAndPush",
    "pushRemote",
    "fetchRemote",
    "publishPrompt",
    "confirmPublish",
    "undoLastCommit",
    "resetCommit",
    "replayCommits",
    "refreshRepository",
    "operationContinue",
    "rebaseOnto",
    "rebaseInteractive",
    "mergeRef",
    "updateSubmodules",
    "changeSubmodule",
    "applyPatch",
    "createPatch",
    "retargetRepoTab",
    "closeTab",
  ]);
  return { ...git, ...navigation };
}
function capture(next: ReturnType<typeof useModel>) {
  model = next;
}
function Harness() {
  const current = useModel();
  useLayoutEffect(() => capture(current), [current]);
  return (
    <TooltipProvider>
      {current.publishPrompt ? <AppToolbar /> : null}
      {current.snapshot && current.view === "changes" ? (
        <ChangesPane key={current.activeTabId} />
      ) : null}
    </TooltipProvider>
  );
}
beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
});
afterAll(() => vi.unstubAllGlobals());
async function open(path: string) {
  await act(async () => {
    await model.openPath(path, "git");
  });
}
function input() {
  return container.querySelector("textarea")!;
}
async function type(text: string) {
  await fillText(input(), text);
  expect(input().value).toBe(text);
  expect(model.commitEditor?.text).toBe(text);
}
async function switchTo(path: string) {
  await act(async () => {
    model.setActiveTab("repo:" + path);
  });
}
async function remount() {
  await act(async () => {
    model.setView("history");
  });
  await act(async () => {
    model.setView("changes");
  });
}
async function amend() {
  await act(async () => {
    model.setCommitEditor(model.activeTabId, {
      ...resolveCommitEditor(model),
      amend: true,
    });
  });
}
async function start() {
  let result!: Promise<boolean>;
  await act(async () => {
    result = model.commit(input().value, resolveCommitEditor(model).amend);
    await Promise.resolve();
  });
  return { result };
}
async function finish() {
  const item = pending.shift()!;
  await act(async () => {
    snapshots[item.path] = {
      ...snapshots[item.path],
      repo: { ...snapshots[item.path].repo, headId: "committed" },
      status: { staged: [], unstaged: [] },
    };
    item.resolve(snapshots[item.path]);
  });
}
async function enablePush(upstream: string | null = "origin/main") {
  for (const path of [A, B])
    snapshots[path] = {
      ...snapshots[path],
      repo: { ...snapshots[path].repo, upstream },
      remotes: [
        {
          name: "origin",
          url: "https://example.invalid/repository.git",
          pushUrl: null,
        },
      ],
    };
  await act(async () => {
    await model.refreshRepository();
  });
}
async function startPush() {
  let result!: Promise<boolean>;
  await act(async () => {
    result = model.commitAndPush(
      input().value,
      resolveCommitEditor(model).amend,
    );
    await Promise.resolve();
  });
  return { result };
}
beforeEach(async () => {
  setLanguagePreference("en");
  vi.mocked(openDialog).mockReset();
  vi.mocked(saveDialog).mockReset();
  snapshots = { [A]: initial(A), [B]: initial(B) };
  pending = [];
  vi.spyOn(activityApi, "reserve").mockResolvedValue({close: vi.fn(async () => {})});
  vi.spyOn(workspaceApi, "getPrefs").mockResolvedValue({
    ...defaultPrefs,
    analyticsEnabled: false,
  });
  vi.spyOn(workspaceApi, "listRecents").mockResolvedValue([]);
  vi.spyOn(workspaceApi, "loadSession").mockResolvedValue({
    openPaths: [],
    openRepos: [],
    active: "welcome",
    historyRevs: {},
    historyExpanded: {},
  });
  vi.spyOn(workspaceApi, "saveSession").mockResolvedValue();
  vi.spyOn(gitApi, "gitExecutables").mockResolvedValue({
    active: "git",
    pathGit: "git",
  });
  vi.spyOn(gitApi, "syncWatches").mockResolvedValue();
  vi.spyOn(gitApi, "openRepository").mockImplementation(
    async (path) => snapshots[path],
  );
  vi.spyOn(gitApi, "refreshWorkspace").mockImplementation(
    async (path) => snapshots[path],
  );
  vi.spyOn(gitApi, "getBranches").mockImplementation(
    async (path) => snapshots[path].branches,
  );
  vi.spyOn(gitApi, "getCommits").mockResolvedValue([]);
  vi.spyOn(gitApi, "commit").mockImplementation(
    (path) =>
      new Promise((resolve, reject) => pending.push({ path, resolve, reject })),
  );
  vi.spyOn(gitApi, "pushRemote").mockImplementation(
    async (path, _activity, options) => {
      if (options?.setUpstream)
        snapshots[path] = {
          ...snapshots[path],
          repo: {
            ...snapshots[path].repo,
            upstream: options.remote + "/" + snapshots[path].repo.currentBranch,
          },
        };
      return snapshots[path];
    },
  );
  vi.spyOn(gitApi, "operationContinue").mockImplementation(async (path) => {
    snapshots[path] = {
      ...snapshots[path],
      repo: { ...snapshots[path].repo, operation: null, headId: "continued" },
    };
    return snapshots[path];
  });
  vi.spyOn(gitApi, "undoLastCommit").mockImplementation(async (path) => ({
    snapshot: snapshots[path],
    message: "Recovered summary\n\nRecovered details",
  }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <WorkspaceProvider><GitProvider>
        <WorkspaceNavigationProvider><Harness /></WorkspaceNavigationProvider>
      </GitProvider></WorkspaceProvider>,
    );
  });
  expect(model.loading).toBe(false);
  await open(A);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

it("limits resets to the tab, checked-out branch and tip that were confirmed", async () => {
  const reset = vi.spyOn(gitApi, "resetToCommit").mockResolvedValue(snapshots[A]);
  const scope = { tabId: model.activeTabId, repoPath: A, branch: "main", headId: "first" };
  await act(async () => {
    for (const change of [{ repoPath: B }, { branch: "topic" }, { headId: "other" }, { branch: null }]) {
      expect(await model.resetCommit("target", "hard", { ...scope, ...change })).toBe(false);
    }
    expect(reset).not.toHaveBeenCalled();
    expect(await model.resetCommit("target", "soft", scope)).toBe(true);
  });
  expect(reset).toHaveBeenCalledExactlyOnceWith(A, "target", "soft", { branch: "main", headId: "first" });
  await open(B);
  await act(async () => {
    expect(await model.resetCommit("target", "hard", scope)).toBe(false);
  });
  expect(reset).toHaveBeenCalledOnce();
});

function afterReplay(id: string, parent: string) {
  const result = initial(A);
  result.repo.headId = id;
  result.headCommit = { ...result.headCommit!, id, parents: [parent] };
  return result;
}

it("pins the next replay step to the last new commit in the original tab", async () => {
  const first = deferred<WorkspaceSnapshot>();
  const replay = vi.spyOn(gitApi, "replayCommit").mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(afterReplay("after-two", "after-one"));
  const scope = captureHead(model.activeTabId, model.snapshot);
  let result!: Promise<boolean>;
  await act(async () => {
    result = model.replayCommits("cherry-pick", [{ id: "one" }, { id: "two" }], scope);
  });
  await open(B);
  await act(async () => {
    first.resolve(afterReplay("after-one", "first"));
    expect(await result).toBe(true);
  });
  expect(replay.mock.calls).toEqual([
    [A, "one", "cherry-pick", { branch: "main", headId: "first" }],
    [A, "two", "cherry-pick", { branch: "main", headId: "after-one" }],
  ]);
  expect(model.snapshot?.repo.path).toBe(B);
  await switchTo(A);
  expect(model.snapshot?.repo.headId).toBe("after-two");
});

it.each(["branch", "ancestry", "missing", "stale"])("stops replay after an unexpected %s result", async reason => {
  const result = afterReplay("after", reason === "ancestry" ? "unrelated" : "first");
  if (reason === "branch") result.repo.currentBranch = "other";
  if (reason === "missing") result.headCommit = null;
  const replay = vi.spyOn(gitApi, "replayCommit");
  if (reason === "stale") replay.mockRejectedValueOnce({ code: "staleReview", message: "Changed" });
  else replay.mockResolvedValueOnce(result);
  const scope = captureHead(model.activeTabId, model.snapshot);
  vi.mocked(toast.error).mockClear();
  await act(async () => {
    expect(await model.replayCommits("revert", [{ id: "one" }, { id: "two" }], scope)).toBe(false);
  });
  expect(replay).toHaveBeenCalledExactlyOnceWith(A, "one", "revert", { branch: "main", headId: "first" });
  expect(toast.error).toHaveBeenCalledWith("The checked-out branch or its tip changed. Review the operation again.");
});

it("never submits a commit while the input method is still composing the message", async () => {
  await type("Draft note");
  expect(await pressKey(input(), "Enter", { metaKey: true, isComposing: true })).toBe(false);
  expect(await pressKey(input(), "Enter", { ctrlKey: true, keyCode: 229 })).toBe(false);
  expect(gitApi.commit).not.toHaveBeenCalled();
  await type("Ready message");
  expect(await pressKey(input(), "Enter", { metaKey: true })).toBe(true);
  expect(gitApi.commit).toHaveBeenCalledExactlyOnceWith(A, "Ready message", false);
  await finish();
  expect(input().value).toBe("");
});

it("drops late tool errors and progress updates after closing the provider", async () => {
  const calls = vi.mocked(listen).mock.calls.slice().reverse();
  const error = calls.find(([name]) => name === "tool-error")![1];
  const progress = calls.find(([name]) => name === "activity-progress")![1];
  await act(async () => root.render(null));
  vi.mocked(toast.error).mockClear();
  const frame = vi.spyOn(window, "requestAnimationFrame");
  error({ event: "tool-error", id: 1, payload: { message: "Closed" } });
  progress({ event: "activity-progress", id: 2, payload: { id: "finished", line: "Done" } });
  expect(toast.error).not.toHaveBeenCalled();
  expect(frame).not.toHaveBeenCalled();
});

it("releases the folder picker after failure or dismissal without opening a repository", async () => {
  const detect = vi.spyOn(workspaceApi, "detectRepository");
  vi.mocked(openDialog).mockRejectedValueOnce(new Error("Cannot choose a folder")).mockResolvedValueOnce(null);
  await model.openFolder();
  expect(toast.error).toHaveBeenCalledWith("Cannot choose a folder");
  await model.openFolder();
  expect(openDialog).toHaveBeenCalledTimes(2);
  expect(detect).not.toHaveBeenCalled();
});

it("lets a reopened tab pick a patch while an obsolete picker is still settling", async () => {
  const previous = deferred<string>();
  vi.mocked(openDialog).mockReturnValueOnce(previous.promise).mockResolvedValueOnce("/patches/current.diff");
  const apply = vi.spyOn(gitApi, "applyPatch").mockImplementation(async path => snapshots[path]);
  const pending = model.applyPatch();
  await act(async () => model.closeTab(model.activeTabId));
  await open(A);
  await act(async () => { await model.applyPatch(); });
  previous.reject(new Error("Old picker"));
  await pending;
  expect(toast.error).not.toHaveBeenCalledWith("Old picker");
  expect(apply).toHaveBeenCalledExactlyOnceWith(A, "/patches/current.diff");
});

it.each(["apply", "export"])("reports native patch %s picker failures without running Git", async kind => {
  const apply = vi.spyOn(gitApi, "applyPatch").mockResolvedValue(snapshots[A]);
  const write = vi.spyOn(gitApi, "writeCommitPatch").mockResolvedValue();
  vi.mocked(kind === "apply" ? openDialog : saveDialog).mockRejectedValueOnce(new Error("Picker unavailable"));
  if (kind === "apply") await model.applyPatch();
  else await model.createPatch(snapshots[A].headCommit!);
  expect(toast.error).toHaveBeenCalledWith("Picker unavailable");
  expect(apply).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("applies a selected patch to the repository that opened the picker", async () => {
  const choice = deferred<string>();
  vi.mocked(openDialog).mockReturnValueOnce(choice.promise);
  const apply = vi.spyOn(gitApi, "applyPatch").mockImplementation(async path => snapshots[path]);
  const result = model.applyPatch();
  await open(B);
  await act(async () => {
    choice.resolve("/patches/fix.diff");
    await result;
  });
  expect(apply).toHaveBeenCalledExactlyOnceWith(A, "/patches/fix.diff");
  expect(model.snapshot?.repo.path).toBe(B);
});

it.each(["apply", "export"])("ignores the pending patch %s picker after close and reopen", async kind => {
  const selection = deferred<string>();
  const apply = vi.spyOn(gitApi, "applyPatch").mockResolvedValue(snapshots[A]);
  const write = vi.spyOn(gitApi, "writeCommitPatch").mockResolvedValue();
  vi.mocked(kind === "apply" ? openDialog : saveDialog).mockReturnValueOnce(selection.promise);
  const result = kind === "apply" ? model.applyPatch() : model.createPatch(snapshots[A].headCommit!);
  await act(async () => { model.closeTab(model.activeTabId); });
  await open(A);
  await act(async () => {
    selection.resolve("/patches/example.patch");
    await result;
  });
  expect(apply).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("waits a full interval after manual fetch before fetching in the background", async () => {
  await enablePush();
  vi.useFakeTimers();
  try {
    vi.spyOn(workspaceApi, "setPrefs").mockImplementation(async prefs => prefs);
    vi.spyOn(gitApi, "fetchRemote").mockResolvedValue(snapshots[A]);
    const background = vi.spyOn(gitApi, "fetchInBackground").mockResolvedValue(snapshots[A]);
    await act(async () => { await model.updatePrefs({ ...model.prefs, autoFetchMinutes: 1 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await act(async () => { await model.fetchRemote(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(background).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(background).toHaveBeenCalledExactlyOnceWith(A, expect.any(String), false);
  } finally {
    vi.useRealTimers();
  }
});

it("preserves a resized panel when an earlier preference save completes", async () => {
  let finish!: () => void;
  vi.spyOn(workspaceApi, "setPrefs").mockImplementation(prefs => new Promise(resolve => { finish = () => resolve(prefs); }));
  const saveLayouts = vi.spyOn(workspaceApi, "savePanelLayouts").mockResolvedValue();
  const layout = { "changes-files": 50, "changes-diff": 50 };
  let save!: Promise<unknown>;
  await act(async () => { save = model.updatePrefs({ ...model.prefs, diffSplit: true }); });
  await act(async () => { model.updatePanelLayout("changes", layout); });
  expect(saveLayouts).toHaveBeenCalledWith(expect.objectContaining({ changes: layout }));
  await act(async () => { finish(); await save; });
  expect(model.prefs.diffSplit).toBe(true);
  expect(model.prefs.panelLayouts.changes).toEqual(layout);
});

it("opens the detected Git root when a nested folder matches both systems", async () => {
  vi.spyOn(workspaceApi, "detectRepository").mockResolvedValue(JSON.parse(detectionPayload));
  await act(async () => { await model.openPath(B + "/src"); });
  await act(async () => { model.chooseRepoKind("git"); });
  expect(model.snapshot?.repo.path).toBe(B);
});

it("keeps a newer commit when a delayed folder open resolves to the existing Git root", async () => {
  const before = snapshots[A];
  const opening = deferred<WorkspaceSnapshot>();
  vi.mocked(gitApi.openRepository).mockReturnValueOnce(opening.promise);
  let opened!: Promise<void>;
  await act(async () => { opened = model.openPath(A + "/nested", "git"); });
  await type("Newer than the folder request");
  const operation = await start();
  await finish();
  expect(await operation.result).toBe(true);
  expect(model.snapshot?.repo.headId).toBe("committed");
  await act(async () => { opening.resolve(before); await opened; });
  expect(model.activeTabId).toBe("repo:" + A);
  expect(model.snapshot?.repo.headId).toBe("committed");
  expect(model.snapshot?.status.staged).toEqual([]);
});

it("reuses a Perforce tab at the same root without loading a Git snapshot", async () => {
  const detected = JSON.parse(detectionPayload);
  vi.spyOn(workspaceApi, "detectRepository").mockResolvedValue(detected);
  vi.mocked(gitApi.openRepository).mockClear();
  await act(async () => { await model.openPath(detected.path); });
  await act(async () => { model.chooseRepoKind("perforce"); });
  const tab = model.activeTab;
  expect(tab).toMatchObject({ kind: "repo", vcs: "perforce", path: detected.connection.root });
  await act(async () => { await model.openPath(detected.connection.root, "perforce"); });
  expect(model.activeTab).toBe(tab);
  expect(gitApi.openRepository).not.toHaveBeenCalled();
});

it.each(["git", "perforce"] as const)("persists one coherent session per %s tab open and close", async vcs => {
  const save = vi.mocked(workspaceApi.saveSession).mockClear();
  const id = (vcs === "git" ? "repo:" : "p4:") + B;
  await act(async () => model.openPath(B, vcs));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    openPaths: [A, B], active: id,
  }));
  save.mockClear();
  await act(async () => model.closeTab(id));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    openPaths: [A], active: "repo:" + A,
  }));
});

it.each(["merge", "rebase", "interactive"] as const)("checks the reviewed tip when a queued %s starts", async operation => {
  const merge = vi.spyOn(gitApi, "mergeRef").mockResolvedValue(snapshots[A]);
  const rebase = vi.spyOn(gitApi, "rebaseOnto").mockResolvedValue(snapshots[A]);
  const interactive = vi.spyOn(gitApi, "rebaseInteractive").mockResolvedValue(snapshots[A]);
  const scope = captureHead(model.activeTabId, model.snapshot);
  await type("Move HEAD");
  const commit = await start();
  let result!: Promise<boolean>;
  await act(async () => {
    result = operation === "merge" ? model.mergeRef("target", "target", scope)
      : operation === "rebase" ? model.rebaseOnto("target", "target", undefined, scope)
        : model.rebaseInteractive("target", [{ id: "first", action: "pick", message: "" }], scope);
  });
  await finish();
  expect(await commit.result).toBe(true);
  await act(async () => { expect(await result).toBe(false); });
  expect(merge).not.toHaveBeenCalled();
  expect(rebase).not.toHaveBeenCalled();
  expect(interactive).not.toHaveBeenCalled();
  expect(model.snapshot?.repo.headId).toBe("committed");
  expect(toast.error).toHaveBeenCalledWith("The checked-out branch or its tip changed. Review the operation again.");
});

it("refreshes the original repository after a failed rebase finishes in the background", async () => {
  let fail!: (error: Error) => void;
  vi.spyOn(gitApi, "rebaseOnto").mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  let rebasing!: Promise<boolean>;
  await act(async () => { rebasing = model.rebaseOnto("refs/heads/target", "target", undefined, captureHead(model.activeTabId, model.snapshot)); });
  await open(B);
  vi.mocked(gitApi.refreshWorkspace).mockClear();
  await act(async () => {
    fail(new Error("Conflict"));
    expect(await rebasing).toBe(false);
  });
  expect(gitApi.refreshWorkspace).toHaveBeenCalledExactlyOnceWith(A);
  expect(model.activeTabId).toBe("repo:" + B);
});

it.each([
  ["rebaseOnto", () => model.rebaseOnto("refs/heads/target", "target", undefined, captureHead(model.activeTabId, model.snapshot))],
  ["updateSubmodules", () => model.updateSubmodules(["library"])],
  ["syncSubmodules", () => model.changeSubmodule({ kind: "sync", paths: ["library"], recursive: true })],
] as const)("does not refresh a new session when %s fails in the old one", async (method, run) => {
  let fail!: (error: Error) => void;
  vi.spyOn(gitApi, method).mockImplementation(() => new Promise<WorkspaceSnapshot>((_, reject) => { fail = reject; }));
  let result!: Promise<boolean>;
  await act(async () => { result = run(); });
  await act(async () => { model.closeTab(model.activeTabId); });
  await open(A);
  await act(async () => { model.setView("history"); });
  vi.mocked(gitApi.refreshWorkspace).mockClear();
  await act(async () => {
    fail(new Error("Conflict"));
    expect(await result).toBe(false);
  });
  expect(gitApi.refreshWorkspace).not.toHaveBeenCalled();
  expect(model.view).toBe("history");
});

it("coalesces watcher events until the rebase has finished", async () => {
  let finish!: (value: WorkspaceSnapshot) => void;
  vi.spyOn(gitApi, "rebaseOnto").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const notify = vi.mocked(listen).mock.calls.slice().reverse().find(([event]) => event === "repo-changed")![1];
  let rebasing!: Promise<boolean>;
  await act(async () => {
    rebasing = model.rebaseOnto("refs/heads/target", "target", undefined, captureHead(model.activeTabId, model.snapshot));
  });
  vi.mocked(gitApi.refreshWorkspace).mockClear();
  await act(async () => {
    for (let i = 0; i < 8; i++) {
      notify({ event: "repo-changed", id: 1, payload: { path: A, paths: ["file.txt"] } });
      await Promise.resolve();
    }
  });
  expect(gitApi.refreshWorkspace).not.toHaveBeenCalled();
  await act(async () => {
    snapshots[A] = { ...snapshots[A], repo: { ...snapshots[A].repo, headId: "rebased" } };
    finish(snapshots[A]);
    expect(await rebasing).toBe(true);
  });
  expect(gitApi.refreshWorkspace).toHaveBeenCalledExactlyOnceWith(A, false);
  expect(model.snapshot?.repo.headId).toBe("rebased");
});

it("keeps typed messages and amend mode across actual repository and view remounts", async () => {
  await type("First draft\n\nDetails");
  await amend();
  expect(resolveCommitEditor(model).amend).toBe(true);
  await open(B);
  await type("Second draft");
  await switchTo(A);
  expect(input().value).toBe("First draft\n\nDetails");
  expect(resolveCommitEditor(model).amend).toBe(true);
  await remount();
  expect(input().value).toBe("First draft\n\nDetails");
  await switchTo(B);
  expect(input().value).toBe("Second draft");
  expect(resolveCommitEditor(model).amend).toBe(false);
});

it("clears only the owning repository after an asynchronous commit and tab switch", async () => {
  await type("Commit A");
  const operation = await start();
  await open(B);
  await type("Keep B");
  await finish();
  expect(await operation.result).toBe(true);
  expect(input().value).toBe("Keep B");
  await switchTo(A);
  expect(input().value).toBe("");
});

it("preserves text re-entered while the same commit is pending", async () => {
  await type("Repeated text");
  const operation = await start();
  await type("");
  await type("Repeated text");
  await finish();
  expect(await operation.result).toBe(true);
  expect(input().value).toBe("Repeated text");
});

it("preserves a fresh draft typed after switching away and back during a commit", async () => {
  await type("Submitted");
  const operation = await start();
  await open(B);
  await switchTo(A);
  await type("Next change");
  await finish();
  expect(await operation.result).toBe(true);
  expect(input().value).toBe("Next change");
});

it("keeps the editor and amend choice on a failed commit", async () => {
  await type("Retain failed commit");
  await amend();
  const operation = await start();
  await act(async () => {
    pending.shift()!.reject(new Error("Rejected by commit hook"));
  });
  expect(await operation.result).toBe(false);
  expect(input().value).toBe("Retain failed commit");
  expect(resolveCommitEditor(model).amend).toBe(true);
});

async function notificationUndo() {
  vi.mocked(toast.success).mockClear();
  await type("Ready");
  const operation = await start();
  await finish();
  expect(await operation.result).toBe(true);
  const action = vi.mocked(toast.success).mock.calls.at(-1)?.[1]?.action;
  if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Undo action");
  expect(action.label).toBe("Undo");
  return async () => {
    const host = document.createElement("div");
    const notification = createRoot(host);
    try {
      await act(async () => notification.render(<button onClick={action.onClick}>{action.label}</button>));
      await act(async () => host.querySelector("button")!.click());
    } finally {
      await act(async () => notification.unmount());
    }
  };
}

it.each(["new commit", "other branch", "reopen"])("rejects an old Undo notification after %s", async kind => {
  const undo = await notificationUndo();
  if (kind === "reopen") {
    await act(async () => model.closeTab(model.activeTabId));
    await open(A);
  } else {
    const update = kind === "new commit" ? { headId: "later" } : { currentBranch: "other" };
    snapshots[A] = { ...snapshots[A], repo: { ...snapshots[A].repo, ...update } };
    await act(async () => { await model.refreshRepository(); });
  }
  await type("Do not replace this draft");
  await undo();
  expect(gitApi.undoLastCommit).not.toHaveBeenCalled();
  expect(input().value).toBe("Do not replace this draft");
});

it("allows a notification to undo its own commit after switching tabs", async () => {
  const undo = await notificationUndo();
  await open(B);
  await undo();
  expect(gitApi.undoLastCommit).toHaveBeenCalledExactlyOnceWith(A, { branch: "main", headId: "committed" });
  expect(model.activeTabId).toBe("repo:" + B);
  expect(model.commitDraft).toBeNull();
  await switchTo(A);
  expect(input().value).toContain("Recovered summary");
});

it("restores Undo messages on remount and respects an explicit clear", async () => {
  await act(async () => {
    await model.undoLastCommit();
  });
  await remount();
  expect(input().value).toBe("Recovered summary\n\nRecovered details");
  await type("");
  await remount();
  expect(input().value).toBe("");
});

it("removes a consumed Undo request after a successful commit", async () => {
  await act(async () => {
    await model.undoLastCommit();
  });
  const operation = await start();
  await finish();
  expect(await operation.result).toBe(true);
  await remount();
  expect(input().value).toBe("");
  expect(model.commitDraft).toBe(null);
});

it("keeps custom text when a banner continues using the native merge message", async () => {
  snapshots[A] = {
    ...snapshots[A],
    repo: {
      ...snapshots[A].repo,
      operation: {
        kind: "merge",
        message: "Native merge",
        headName: null,
        onto: null,
        step: null,
        total: null,
      },
    },
  };
  await act(async () => {
    await model.refreshRepository();
  });
  expect(input().value).toBe("Native merge");
  await type("Custom explanation");
  await act(async () => {
    await model.operationContinue();
  });
  expect(input().value).toBe("Custom explanation");
});

it("clears the message actually used for operation continuation", async () => {
  snapshots[A] = {
    ...snapshots[A],
    repo: {
      ...snapshots[A].repo,
      operation: {
        kind: "merge",
        message: "Native merge",
        headName: null,
        onto: null,
        step: null,
        total: null,
      },
    },
  };
  await act(async () => {
    await model.refreshRepository();
  });
  await type("Edited merge");
  await act(async () => {
    await model.operationContinue("Edited merge");
  });
  expect(input().value).toBe("");
});

it("disables amend after an external HEAD change while retaining text", async () => {
  await type("Reviewed text");
  await amend();
  snapshots[A] = {
    ...snapshots[A],
    repo: { ...snapshots[A].repo, headId: "external" },
  };
  await act(async () => {
    await model.refreshRepository();
  });
  expect(resolveCommitEditor(model).amend).toBe(false);
  expect(input().value).toBe("Reviewed text");
});

it("retains the editor when an open worktree tab is retargeted", async () => {
  await type("Retain relocated draft");
  await amend();
  await act(async () => {
    model.retargetRepoTab("repo:" + A, "/work/relocated", "relocated", true);
  });
  expect(input().value).toBe("Retain relocated draft");
  expect(resolveCommitEditor(model).amend).toBe(true);
});

it("reuses the initialized root tab and draft when another tab resolves to its subdirectory", async () => {
  await type("Keep the root draft");
  await open(B);
  const folder = A + "/src";
  vi.mocked(gitApi.openRepository).mockResolvedValueOnce(initial(A));
  await act(async () => model.retargetRepoTab("repo:" + B, folder, "src"));
  expect(model.activeTabId).toBe("repo:" + A);
  expect(input().value).toBe("Keep the root draft");
  expect(workspaceApi.saveSession).toHaveBeenLastCalledWith(expect.objectContaining({
    openPaths: [A], active: "repo:" + A,
  }));
});

it("persists the actual Git root as the active tab without opening it twice", async () => {
  await open(B);
  const rootPath = "/work/relocated";
  const folder = rootPath + "/nested";
  const read = vi.mocked(gitApi.openRepository).mockClear().mockResolvedValueOnce(initial(rootPath));
  await act(async () => model.retargetRepoTab("repo:" + B, folder, "nested"));
  expect(read).toHaveBeenCalledExactlyOnceWith(folder);
  expect(model.activeTabId).toBe("repo:" + rootPath);
  expect(model.snapshot?.repo.path).toBe(rootPath);
  expect(workspaceApi.saveSession).toHaveBeenLastCalledWith(expect.objectContaining({
    openPaths: [A, rootPath], active: "repo:" + rootPath,
  }));
});

it("allows a replacement tab to load while an old read at the same path is still pending", async () => {
  await open(B);
  const path = "/work/reused";
  const id = "repo:" + path;
  const stale = deferred<WorkspaceSnapshot>(), current = deferred<WorkspaceSnapshot>();
  const read = vi.mocked(gitApi.openRepository).mockClear()
    .mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise);
  await act(async () => model.retargetRepoTab("repo:" + B, path, "reused"));
  await act(async () => model.closeTab(id));
  await act(async () => model.retargetRepoTab("repo:" + A, path, "reused"));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => stale.resolve(initial(path)));
  expect(model.snapshot).toBeNull();
  await switchTo(path);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => current.resolve(initial(path)));
  expect(model.snapshot?.repo.path).toBe(path);
});

it("ignores a failed initial repository read after the tab has closed", async () => {
  const stale = deferred<WorkspaceSnapshot>();
  vi.mocked(gitApi.openRepository).mockReturnValueOnce(stale.promise);
  await act(async () => model.retargetRepoTab("repo:" + A, B, "second"));
  await act(async () => model.closeTab("repo:" + B));
  await act(async () => stale.reject(new Error("Closed folder unavailable")));
  expect(toast.error).not.toHaveBeenCalledWith("Closed folder unavailable");
});

it("discards a delayed diff after reopening the same repository", async () => {
  const diff = { path: "file.txt", oldPath: null, binary: false, truncated: false, lines: [] };
  let finish!: (value: typeof diff) => void;
  vi.spyOn(gitApi, "getWorkdirDiff").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let request!: Promise<void>;
  await act(async () => { request = model.selectChange(diff.path, true); });
  await act(async () => { model.closeTab(model.activeTabId); });
  await open(A);
  await act(async () => { finish(diff); await request; });
  expect(model.changeDiff).toBeNull();
});

it("does not clear a reopened repository session when an older commit completes", async () => {
  await type("Old submission");
  const operation = await start();
  await open(B);
  await act(async () => {
    model.closeTab("repo:" + A);
  });
  await open(A);
  await type("New session text");
  await finish();
  expect(await operation.result).toBe(true);
  expect(input().value).toBe("New session text");
});

it("keeps commit and push on the originating repository after a tab switch", async () => {
  await enablePush();
  await type("Commit then push");
  const operation = await startPush();
  await open(B);
  await type("Keep B");
  await finish();
  expect(await operation.result).toBe(true);
  expect(input().value).toBe("Keep B");
  expect(gitApi.pushRemote).toHaveBeenCalledExactlyOnceWith(
    A,
    expect.any(String),
    {
      remote: "origin",
      force: false,
      setUpstream: false,
      expectedBranch: "main",
    },
  );
});

it("skips the push if the originating tab closes while its commit is pending", async () => {
  await enablePush();
  await type("Commit then close");
  const operation = await startPush();
  await open(B);
  await act(async () => {
    model.closeTab("repo:" + A);
  });
  await finish();
  expect(await operation.result).toBe(false);
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("does not push from a reopened session after its previous commit completes", async () => {
  await enablePush();
  await type("Commit before reopening");
  const operation = await startPush();
  await open(B);
  await act(async () => model.closeTab("repo:" + A));
  await open(A);
  await finish();
  expect(await operation.result).toBe(false);
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("stops a delayed push after the originating repository changes branch", async () => {
  await enablePush();
  await type("Commit on main");
  const operation = await startPush();
  snapshots[A] = {
    ...snapshots[A],
    repo: { ...snapshots[A].repo, currentBranch: "another" },
  };
  await finish();
  expect(await operation.result).toBe(false);
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("publishes the original repository and branch after switching tabs", async () => {
  await enablePush(null);
  await act(async () => {
    expect(await model.pushRemote()).toBe(false);
  });
  expect(model.publishPrompt).toEqual({
    tabId: "repo:" + A,
    name: "first",
    branch: "main",
    remote: "origin",
  });
  await open(B);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("first / main");
  const confirm = [...dialog!.querySelectorAll("button")].find((button) => button.textContent === "Publish");
  expect(confirm).toBeDefined();
  await act(async () => {
    confirm!.click();
    await Promise.resolve();
  });
  expect(gitApi.pushRemote).toHaveBeenCalledExactlyOnceWith(
    A,
    expect.any(String),
    {
      remote: "origin",
      force: false,
      setUpstream: true,
      expectedBranch: "main",
    },
  );
});

it("does not publish another repository if the prompt owner has closed", async () => {
  await enablePush(null);
  await act(async () => {
    await model.pushRemote();
  });
  await open(B);
  await act(async () => {
    model.closeTab("repo:" + A);
  });
  expect(model.publishPrompt).toBeNull();
  await act(async () => {
    await model.confirmPublish();
  });
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("cancels a pending publication when its worktree is retargeted", async () => {
  await enablePush(null);
  await act(async () => {
    await model.pushRemote();
  });
  await act(async () => {
    model.retargetRepoTab("repo:" + A, "/work/relocated", "relocated", true);
  });
  expect(model.publishPrompt).toBeNull();
  await act(async () => {
    await model.confirmPublish();
  });
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("rejects a stale publication confirmation after changing branch", async () => {
  await enablePush(null);
  await act(async () => {
    await model.pushRemote();
  });
  snapshots[A] = {
    ...snapshots[A],
    repo: { ...snapshots[A].repo, currentBranch: "another" },
  };
  await act(async () => {
    await model.refreshRepository();
  });
  await open(B);
  await act(async () => {
    await model.confirmPublish();
  });
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
});

it("respects amend mode in the actual menu without automatically force pushing", async () => {
  await enablePush();
  snapshots[A] = { ...snapshots[A], status: { staged: [], unstaged: [] } };
  await act(async () => {
    await model.refreshRepository();
  });
  await type("Amended message");
  await amend();
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Commit options"]',
  )!;
  await act(async () => {
    trigger.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
    );
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((value) => value.textContent === "Amend and push");
  expect(item).toBeDefined();
  expect(item!.getAttribute("data-disabled")).toBeNull();
  await act(async () => {
    item!.click();
    await Promise.resolve();
  });
  expect(gitApi.commit).toHaveBeenCalledWith(A, "Amended message", true);
  await open(B);
  await finish();
  expect(gitApi.pushRemote).toHaveBeenCalledWith(
    A,
    expect.any(String),
    expect.objectContaining({ force: false, expectedBranch: "main" }),
  );
});

it("does not create a commit for an unavailable push destination", async () => {
  await type("Keep this message");
  const operation = await startPush();
  expect(await operation.result).toBe(false);
  expect(gitApi.commit).not.toHaveBeenCalled();
  expect(input().value).toBe("Keep this message");
});

it.each([null, "HEAD"])("does not publish or commit and push a detached HEAD displayed as %s", async (currentBranch) => {
  await type("Keep this message");
  await enablePush(null);
  snapshots[A] = {
    ...snapshots[A],
    repo: { ...snapshots[A].repo, currentBranch, isDetached: true },
  };
  await act(async () => {
    await model.refreshRepository();
  });
  await act(async () => {
    expect(await model.pushRemote()).toBe(false);
  });
  expect(model.publishPrompt).toBeNull();
  const operation = await startPush();
  expect(gitApi.commit).not.toHaveBeenCalled();
  expect(await operation.result).toBe(false);
  expect(gitApi.pushRemote).not.toHaveBeenCalled();
  expect(input().value).toBe("Keep this message");
});

it("keeps all reviewed tag deletions on the original repository during a tab switch", async () => {
  const local = deferred<WorkspaceSnapshot>();
  const remove = vi.spyOn(gitApi, "deleteTag").mockReturnValue(local.promise);
  const remote = vi.spyOn(gitApi, "deleteRemoteTag").mockImplementation(async path => snapshots[path]);
  const owner = { tabId: model.activeTabId, repoPath: A };
  let pending!: Promise<boolean>;
  await act(async () => { pending = model.deleteTag("v1", ["origin", "backup"], owner); });
  expect(remove).toHaveBeenCalledExactlyOnceWith(A, "v1");
  await open(B);
  await act(async () => {
    local.resolve(snapshots[A]);
    expect(await pending).toBe(true);
  });
  expect(remote.mock.calls).toEqual([
    [A, "origin", "v1", expect.any(String)],
    [A, "backup", "v1", expect.any(String)],
  ]);
  expect(remote.mock.calls[0][3]).not.toBe(remote.mock.calls[1][3]);
  expect(model.snapshot?.repo.path).toBe(B);
});

it("stops a tag deletion queue when its repository closes and reopens", async () => {
  vi.spyOn(gitApi, "deleteTag").mockResolvedValue(snapshots[A]);
  const first = deferred<WorkspaceSnapshot>();
  const remote = vi.spyOn(gitApi, "deleteRemoteTag").mockReturnValueOnce(first.promise)
    .mockResolvedValue(snapshots[A]);
  let pending!: Promise<boolean>;
  await act(async () => { pending = model.deleteTag("v1", ["origin", "backup"]); });
  expect(remote).toHaveBeenCalledExactlyOnceWith(A, "origin", "v1", expect.any(String));
  await act(async () => { model.closeTab(model.activeTabId); });
  await open(A);
  await act(async () => {
    first.resolve(snapshots[A]);
    await pending;
  });
  expect(remote).toHaveBeenCalledOnce();
});

it.each(["branch", "tag"])("skips a remote %s deletion if the tab closes while reserving the activity", async kind => {
  const reservation = deferred<Awaited<ReturnType<typeof activityApi.reserve>>>();
  vi.mocked(activityApi.reserve).mockReturnValueOnce(reservation.promise);
  vi.spyOn(gitApi, "deleteTag").mockResolvedValue(snapshots[A]);
  const branch = vi.spyOn(gitApi, "deleteBranch").mockResolvedValue(snapshots[A]);
  const tag = vi.spyOn(gitApi, "deleteRemoteTag").mockResolvedValue(snapshots[A]);
  let pending!: Promise<boolean | "unmerged">;
  await act(async () => {
    pending = kind === "branch" ? model.deleteBranch("refs/remotes/origin/topic") : model.deleteTag("v1", ["origin"]);
  });
  expect(activityApi.reserve).toHaveBeenCalledOnce();
  await act(async () => { model.closeTab(model.activeTabId); });
  await open(A);
  const close = vi.fn(async () => {});
  await act(async () => {
    reservation.resolve({ close });
    await pending;
  });
  expect(close).toHaveBeenCalledOnce();
  expect(branch).not.toHaveBeenCalled();
  expect(tag).not.toHaveBeenCalled();
});

it("rejects tag and remote removals if the reviewed tab no longer owns that path", async () => {
  const owner = { tabId: model.activeTabId, repoPath: B };
  const removeTag = vi.spyOn(gitApi, "deleteTag").mockResolvedValue(snapshots[A]);
  const removeRemote = vi.spyOn(gitApi, "deleteRemote").mockResolvedValue(snapshots[A]);
  await act(async () => {
    expect(await model.deleteTag("v1", [], owner)).toBe(false);
    expect(await model.deleteRemote("origin", owner)).toBe(false);
  });
  expect(removeTag).not.toHaveBeenCalled();
  expect(removeRemote).not.toHaveBeenCalled();
});

it("keeps reviewed branch deletions scoped to their repository after switching tabs", async () => {
  const remove=vi.spyOn(gitApi,"deleteBranch").mockImplementation(async path=>snapshots[path]);
  const owner={tabId:model.activeTabId,repoPath:A};await open(B);
  let result:boolean|"unmerged"=false;
  await act(async()=>{result=await model.deleteBranch("refs/heads/reviewed",false,owner);});
  expect(result).toBe(true);expect(remove).toHaveBeenCalledWith(A,"refs/heads/reviewed",expect.any(String),false);expect(model.snapshot?.repo.path).toBe(B);
  await act(async()=>{result=await model.deleteBranch("refs/heads/reviewed",false,{...owner,repoPath:B});});
  expect(result).toBe(false);expect(remove).toHaveBeenCalledOnce();
});

it.each(["deleted", "unmerged"])("stops a branch batch if the closed session reports the branch as %s", async outcome => {
  const first = deferred<WorkspaceSnapshot>();
  const remove = vi.spyOn(gitApi, "deleteBranch").mockReturnValueOnce(first.promise).mockResolvedValue(snapshots[A]);
  const owner = { tabId: model.activeTabId, repoPath: A };
  const branches = ["one", "two"].map(name => ({
    name, fullRef: "refs/heads/" + name, isHead: false, isRemote: false, upstream: null,
  }));
  let batch!: ReturnType<typeof deleteBranchBatch>;
  await act(async () => {
    batch = deleteBranchBatch(branches, (ref, force) => model.deleteBranch(ref, force, owner));
  });
  expect(remove).toHaveBeenCalledExactlyOnceWith(A, branches[0].fullRef, expect.any(String), false);
  await act(async () => { model.closeTab(owner.tabId); });
  await open(A);
  await act(async () => {
    if (outcome === "deleted") first.resolve(snapshots[A]);
    else first.reject(new Error("Branch is not fully merged"));
    await batch;
  });
  expect(remove).toHaveBeenCalledOnce();
  expect(await batch).toMatchObject({ kind: "failed" });
});

it("reloads visible history after deleting an unfiltered branch", async () => {
  vi.spyOn(gitApi,"deleteBranch").mockImplementation(async path=>snapshots[path]);
  await act(async () => {model.setView("history");});
  vi.mocked(gitApi.getCommits).mockClear();
  await act(async () => {expect(await model.deleteBranch("refs/heads/reviewed")).toBe(true);});
  expect(gitApi.getCommits).toHaveBeenCalledWith(A,expect.any(Number),0,undefined,[],expect.any(Function),expect.any(Function));
});

it.each(["discard", "stash"] as const)("reports a stale %s without replacing the snapshot or claiming success", async action => {
  const before = model.snapshot;
  const expected = {
    branch: "main", headId: "a1",
    files: [{ unstaged: { path: "note", kind: "modified", staged: false, oldPath: null }, staged: null }],
  };
  const failed = { code: "staleReview", message: "Changed" };
  const discard = vi.spyOn(gitApi, "discardPaths").mockRejectedValue(failed);
  const stash = vi.spyOn(gitApi, "stashSave").mockRejectedValue(failed);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  await act(async () => {
    if (action === "discard") await model.discard(expected);
    else expect(await model.stashSave("Save", false, expected)).toBe(false);
  });
  if (action === "discard") expect(discard).toHaveBeenCalledExactlyOnceWith(A, expected);
  else expect(stash).toHaveBeenCalledExactlyOnceWith(A, "Save", false, expected);
  expect(model.snapshot).toBe(before);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("The selected files or HEAD changed. Refresh and review the changes again.");
  expect(toast.success).not.toHaveBeenCalled();
});

it("reports a stale Git conflict without replacing the snapshot or claiming success", async () => {
  const before = model.snapshot;
  const save = vi.spyOn(gitApi, "saveConflict").mockRejectedValue({ code: "staleReview", message: "Changed" });
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  await act(async () => {
    expect(await model.saveConflict("note.txt", "resolved\n", "review")).toBe(false);
  });
  expect(save).toHaveBeenCalledExactlyOnceWith(A, "note.txt", "resolved\n", "review");
  expect(model.snapshot).toBe(before);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("The conflict changed. Copy your edits, then reopen the file.");
  expect(toast.success).not.toHaveBeenCalled();
});

it("serializes index writes while allowing a different repository to stage", async () => {
  const queued: ((status: WorkspaceSnapshot["status"]) => void)[] = [];
  const stage = vi.spyOn(gitApi, "stagePaths").mockImplementation(() =>
    new Promise((resolve) => queued.push(resolve)));
  let first!: Promise<void>, second!: Promise<void>, other!: Promise<void>;
  await act(async () => { first = model.stage(["a"]); second = model.stage(["b"]); });
  expect(stage.mock.calls).toEqual([[A, ["a"]]]);
  await open(B);
  await act(async () => { other = model.stage(["c"]); });
  expect(stage).toHaveBeenCalledWith(B, ["c"]);
  await act(async () => { queued[1](snapshots[B].status); await other; });
  await act(async () => { queued[0](snapshots[A].status); await first; });
  expect(stage.mock.calls.at(-1)).toEqual([A, ["b"]]);
  await act(async () => { queued[2](snapshots[A].status); await second; });
});

it("ignores a refresh snapshot that arrives after staging completes", async () => {
  const original = snapshots[A];
  const staged = {...original, status: {...original.status, staged: []}};
  vi.spyOn(gitApi, "stagePaths").mockResolvedValue(staged.status);
  vi.mocked(gitApi.refreshWorkspace).mockImplementation(path =>
    new Promise((resolve, reject) => pending.push({path, resolve, reject})));
  let refresh!: Promise<void>;
  await act(async () => { refresh = model.refreshRepository(); });
  await act(async () => { await model.stage(["edited"]); });
  await act(async () => { pending[0].resolve(original); await refresh; });
  expect(model.snapshot?.status.staged).toEqual([]);
});

it("stages the surviving multi-selection from a row menu after a status refresh", async () => {
  const files = ["a.txt", "b.txt", "c.txt"].map(path => ({
    path, oldPath: null, kind: "modified" as const, staged: false,
  }));
  const stage = vi.spyOn(gitApi, "stagePaths").mockResolvedValue(snapshots[A].status);
  vi.spyOn(gitApi, "getWorkdirDiff").mockResolvedValue({
    path: "a.txt", oldPath: null, binary: false, truncated: false, lines: [],
  });
  snapshots[A] = { ...snapshots[A], status: { staged: [], unstaged: files } };
  await act(async () => { await model.refreshRepository(); });
  const list = container.querySelector('[role="listbox"]')!;
  const row = (name: string) => [...list.querySelectorAll("button")].find(button => button.textContent?.endsWith(name))!;
  await act(async () => { await model.selectChange("a.txt", false); });
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
  });
  snapshots[A] = { ...snapshots[A], status: { staged: [], unstaged: files.slice(0, 2) } };
  await act(async () => { await model.refreshRepository(); });
  await act(async () => {
    row("b.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click());
  expect(stage).toHaveBeenCalledExactlyOnceWith(A, ["a.txt", "b.txt"]);
});

it("counts a partially staged path once and navigates its two scopes independently", async () => {
  const staged = snapshots[A].status.staged[0];
  snapshots[A] = { ...snapshots[A], status: { staged: [staged], unstaged: [{ ...staged, staged: false }] } };
  const diff = vi.spyOn(gitApi, "getWorkdirDiff").mockResolvedValue({
    path: staged.path, oldPath: null, binary: false, truncated: false, lines: [],
  });
  await act(async () => { await model.refreshRepository(); });
  expect(container.textContent).toContain("1 changed file");
  const list = container.querySelector('[role="listbox"]')!;
  Object.defineProperty(list.closest('[data-slot="scroll-area-viewport"]'), "clientHeight", { value: 500 });
  for (const key of ["ArrowDown", "ArrowDown", "ArrowUp"]) {
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }
  expect(diff.mock.calls.map(([, path, staged]) => [path, staged])).toEqual([
    ["file.txt", false], ["file.txt", true], ["file.txt", false],
  ]);
});

it("uses the latest status to hint at untracked previews only on the working side", async () => {
  const staged = { ...snapshots[A].status.staged[0], kind: "deleted" as const };
  const untracked = { ...staged, staged: false, kind: "untracked" as const };
  snapshots[A] = { ...snapshots[A], status: { staged: [staged], unstaged: [untracked] } };
  const read = vi.spyOn(gitApi, "getWorkdirDiff").mockResolvedValue({
    path: staged.path, oldPath: null, binary: false, truncated: false, lines: [],
  });
  await act(async () => { await model.refreshRepository(); });
  await act(async () => { await model.selectChange(staged.path, true); });
  await act(async () => { await model.selectChange(staged.path, false); });
  snapshots[A] = { ...snapshots[A], status: { staged: [], unstaged: [{ ...untracked, kind: "modified" }] } };
  await act(async () => { await model.refreshRepository(); });
  expect(read.mock.calls.map(call => call[5])).toEqual([false, true, false]);
});

it("lets the same working file be retried after a diff error", async () => {
  const diff = { path: "file.txt", oldPath: null, binary: false, truncated: false, lines: [] };
  vi.spyOn(gitApi, "getWorkdirDiff").mockRejectedValueOnce(new Error("Read failed")).mockResolvedValue(diff);
  await act(async () => model.selectChange(diff.path, true));
  expect(model.changeDiffError).toBe("Read failed");
  await act(async () => model.selectChange(diff.path, true));
  expect(model.changeDiffError).toBeNull();
  expect(model.changeDiff).toEqual(diff);
});

it("revalidates cached diffs only when their tab resumes with a different whitespace mode", async () => {
  vi.spyOn(workspaceApi, "setPrefs").mockImplementation(async prefs => prefs);
  const read = vi.spyOn(gitApi, "getWorkdirDiff").mockResolvedValue({
    path: "file.txt", oldPath: null, binary: false, truncated: false, lines: [],
  });
  await act(async () => model.selectChange("file.txt", true));
  await open(B);
  await act(async () => model.selectChange("file.txt", true));
  const mode = !model.prefs.diffIgnoreWhitespace;
  await act(async () => model.updatePrefs({ ...model.prefs, diffIgnoreWhitespace: mode }));
  expect(read.mock.calls.map(([repo]) => repo)).toEqual([A, B, B]);
  await switchTo(A);
  expect(read.mock.calls.at(-1)?.slice(0, 4)).toEqual([A, "file.txt", true, mode]);
  await switchTo(B);
  expect(read).toHaveBeenCalledTimes(4);
});

it("removes the old diff when an explicit refresh fails to read the selected file", async () => {
  const diff = { path: "file.txt", oldPath: null, binary: false, truncated: false, lines: [] };
  vi.spyOn(gitApi, "getWorkdirDiff").mockResolvedValueOnce(diff).mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue(diff);
  await act(async () => model.selectChange(diff.path, true));
  await act(async () => model.refreshRepository());
  expect(model.changeDiff).toBeNull();
  expect(model.changeDiffError).toBe("Unavailable");
  await act(async () => model.refreshRepository());
  expect(model.changeDiff).toEqual(diff);
  expect(model.changeDiffError).toBeNull();
});

it("drops old branch rows on filter changes and retries the failed filter on manual refresh", async () => {
  const original = snapshots[A].headCommit!;
  const other = { ...original, id: "other" };
  const read = vi.mocked(gitApi.getCommits).mockResolvedValueOnce([original])
    .mockRejectedValueOnce(new Error("Read failed")).mockResolvedValueOnce([other]);
  await act(async () => model.setView("history"));
  expect(model.commits).toEqual([original]);
  await act(async () => model.setHistoryRevs(["refs/heads/other"]));
  expect(model.commits).toEqual([]);
  expect(model.commitsLoading).toBe(false);
  expect(model.commitsError).toBe("Read failed");
  await act(async () => model.refreshRepository());
  expect(model.commitsError).toBeUndefined();
  expect(read.mock.calls.at(-1)?.[4]).toEqual(["refs/heads/other"]);
  expect(model.commits).toEqual([other]);
});

it("keeps a complete page after a failed append and retries at the same offset", async () => {
  const page = Array.from({ length: 80 }, (_, i) => ({ ...snapshots[A].headCommit!, id: String(i) }));
  const read = vi.mocked(gitApi.getCommits).mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error("Page failed")).mockResolvedValueOnce([snapshots[A].headCommit!]);
  await act(async () => model.setView("history"));
  await act(async () => model.loadMoreCommits());
  expect(model.commits).toEqual(page);
  expect(model.commitsError).toBe("Page failed");
  await act(async () => model.loadMoreCommits());
  expect(model.commitsError).toBeUndefined();
  expect(read.mock.calls.map(call => call[2])).toEqual([0, 80, 80]);
  expect(model.commits).toHaveLength(81);
});

it("coalesces rapid worktree selections into the last native preview", async () => {
  const read = vi.spyOn(gitApi, "getWorkdirDiff").mockImplementation(async (_, path) => ({
    path, oldPath: null, binary: false, truncated: false, lines: [],
  }));
  await act(async () => {
    await Promise.all(Array.from({ length: 20 }, (_, index) => model.selectChange("item-" + index, false)));
  });
  expect(read).toHaveBeenCalledOnce();
  expect(model.changeDiff?.path).toBe("item-19");
});
