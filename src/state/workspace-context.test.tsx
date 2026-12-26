// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { gitApi } from "@/lib/git";
import { defaultPrefs } from "@/lib/prefs";
import { workspaceApi } from "@/lib/workspace";
import { deferred } from "@/test/deferred";
import type { AppSession, RecentRepo } from "@/types/git";
import { tabFromPath } from "./session";
import { useP4PendingExpansion } from "./use-p4-pending-expansion";
import { useWorkspaceSelect, WorkspaceProvider } from "./workspace-context";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const project = "/work/project";
const stored = project + "/";
const recent = { path: project, name: "project", lastOpened: 1 };
let root: Root;
let model: ReturnType<typeof useModel>;

function useModel() {
  const workspace = useWorkspaceSelect(state => state);
  const pending = useP4PendingExpansion(project, "default");
  return { ...workspace, pending };
}

function Probe() {
  const value = useModel();
  useLayoutEffect(() => { model = value; });
  return null;
}

async function mount() {
  await act(async () => root.render(<WorkspaceProvider><Probe /></WorkspaceProvider>));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  vi.spyOn(workspaceApi, "getPrefs").mockResolvedValue(defaultPrefs);
  vi.spyOn(workspaceApi, "listRecents").mockResolvedValue([]);
  vi.spyOn(workspaceApi, "loadSession").mockResolvedValue({
    openPaths: [project], active: project,
    historyRevs: { [stored]: ["main"] },
    historyExpanded: { [stored]: [] },
    p4PendingExpanded: { [stored]: ["change:42", "shelf:42"] },
  });
  vi.spyOn(workspaceApi, "saveSession").mockResolvedValue();
  vi.spyOn(gitApi, "gitExecutables").mockResolvedValue({ active: "git", pathGit: "git" });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("restores tabs and history even if the recent list is unavailable", async () => {
  vi.mocked(workspaceApi.listRecents).mockRejectedValueOnce(new Error("Cannot read recent projects"));
  await mount();
  expect(model.loading).toBe(false);
  expect(model.activeTabId).toBe("repo:" + project);
  expect(model.savedHistory(project)).toEqual({ revs: ["main"], expanded: [] });
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Cannot read recent projects");
  expect(workspaceApi.saveSession).not.toHaveBeenCalled();
  model.saveHistory(project, "revs", ["topic"]);
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    openPaths: [project], active: "repo:" + project,
  }));
});

it("keeps recent projects accessible after a session read failure", async () => {
  vi.mocked(workspaceApi.listRecents).mockResolvedValueOnce([recent]);
  vi.mocked(workspaceApi.loadSession).mockRejectedValueOnce(new Error("Cannot read session"));
  await mount();
  expect(model.loading).toBe(false);
  expect(model.recents).toEqual([recent]);
  expect(model.activeTabId).toBe("welcome");
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Cannot read session");
  expect(workspaceApi.saveSession).not.toHaveBeenCalled();
});

it("preserves the tab opened from the menu while the saved session is loading", async () => {
  const saved = deferred<AppSession>();
  vi.mocked(workspaceApi.loadSession).mockReturnValueOnce(saved.promise);
  await mount();
  expect(model.loading).toBe(true);
  const opened = { ...tabFromPath("/work/new"), branch: "topic" };
  const latest = { path: opened.path, name: opened.name, lastOpened: 2 };
  vi.mocked(workspaceApi.listRecents).mockResolvedValueOnce([latest]);
  await act(async () => {
    model.commitTabs([opened]);
    model.commitActiveTabId(opened.id);
    await model.refreshRecents();
  });
  expect(workspaceApi.saveSession).not.toHaveBeenCalled();
  await act(async () => saved.resolve({ openPaths: [project, opened.path + "/"], active: project }));
  expect(model.loading).toBe(false);
  expect(model.recents).toEqual([latest]);
  expect(model.tabs).toEqual([tabFromPath(project), opened]);
  expect(model.activeTabId).toBe(opened.id);
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    openPaths: [project, opened.path], active: opened.id,
  }));
});

it("falls back to the initial recent list if a refresh fails during startup", async () => {
  const saved = deferred<AppSession>();
  vi.mocked(workspaceApi.loadSession).mockReturnValueOnce(saved.promise);
  vi.mocked(workspaceApi.listRecents).mockResolvedValueOnce([recent]).mockRejectedValueOnce(new Error("Refresh failed"));
  await mount();
  await act(async () => model.refreshRecents());
  await act(async () => saved.resolve({ openPaths: [], active: "welcome" }));
  expect(model.recents).toEqual([recent]);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Refresh failed");
});

it("keeps a delayed recent list from restoring a forgotten repository", async () => {
  vi.mocked(workspaceApi.listRecents).mockResolvedValueOnce([recent]);
  await mount();
  const read = deferred<RecentRepo[]>();
  vi.mocked(workspaceApi.listRecents).mockReturnValueOnce(read.promise);
  const forget = vi.spyOn(workspaceApi, "forgetRecent").mockResolvedValue([]);
  let refresh!: Promise<void>, removal!: Promise<void>;
  await act(async () => {
    refresh = model.refreshRecents();
    removal = model.forgetRecent(project, "git");
  });
  await act(async () => {
    read.resolve([recent]);
    await Promise.all([refresh, removal]);
  });
  expect(forget).toHaveBeenCalledExactlyOnceWith(project, "git");
  expect(model.recents).toEqual([]);
});

it("removes only the selected version control system at a shared path", async () => {
  const client = { ...recent, vcs: "perforce", name: "client" };
  vi.mocked(workspaceApi.listRecents).mockResolvedValueOnce([recent, client]);
  const forget = vi.spyOn(workspaceApi, "forgetRecent").mockResolvedValue([recent]);
  await mount();
  expect(model.recents).toEqual([recent, client]);
  await act(async () => model.forgetRecent(project, "perforce"));
  expect(forget).toHaveBeenCalledExactlyOnceWith(project, "perforce");
  expect(model.recents).toEqual([recent]);
});

it("accepts a subsequent recent list after a failed removal", async () => {
  await mount();
  vi.spyOn(workspaceApi, "forgetRecent").mockRejectedValue(new Error("Cannot remove project"));
  vi.mocked(workspaceApi.listRecents).mockResolvedValueOnce([recent]);
  await act(async () => {
    await Promise.all([model.forgetRecent(project, "git"), model.refreshRecents()]);
  });
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Cannot remove project");
  expect(model.recents).toEqual([recent]);
});

it("keeps Git filters and a collapsed tree under one saved key across equivalent paths", async () => {
  await mount();
  expect(model.savedHistory(project)).toEqual({ revs: ["main"], expanded: [] });
  model.saveHistory(project, "revs", ["topic"]);
  expect(model.savedHistory(stored)).toEqual({ revs: ["topic"], expanded: [] });
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    historyRevs: { [stored]: ["topic"] },
  }));
});

it("skips saves for metadata and repeat focus but persists a reordered background tab", async () => {
  await mount();
  const current = tabFromPath(project);
  const other = tabFromPath("/work/other");
  await act(async () => {
    model.setTabMeta(current.id, "Custom label");
    model.commitTabs([{ ...current, branch: "topic" }]);
    model.commitActiveTabId(current.id);
  });
  const save = vi.mocked(workspaceApi.saveSession);
  expect(save).not.toHaveBeenCalled();
  await act(async () => model.commitTabs([current, other]));
  save.mockClear();
  await act(async () => model.commitTabs([other, current]));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    openPaths: [other.path, project], active: current.id,
  }));
});

it.each(["git", "perforce"] as const)("reuses the existing %s tab and its history when retargeting to an alias", async vcs => {
  await mount();
  const source = tabFromPath(project, "source", vcs);
  const destination = tabFromPath("/work/destination/", "existing", vcs);
  const sibling = tabFromPath("/work/destination", "other client", vcs === "git" ? "perforce" : "git");
  await act(async () => {
    model.commitTabs([source, sibling, destination]);
    model.commitActiveTabId(source.id);
    model.saveHistory(destination.path, "revs", ["keep"]);
  });
  vi.mocked(workspaceApi.saveSession).mockClear();
  await act(async () => { model.retargetRepoTab(source.id, "/work/destination", "moved", true); });
  expect(model.tabs).toEqual([sibling, destination]);
  expect(model.activeTabId).toBe(destination.id);
  expect(model.savedHistory(destination.path).revs).toEqual(["keep"]);
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    openPaths: [sibling.path, destination.path], active: destination.id,
  }));
});

it("keeps an equivalent path in the other VCS separate when moving a Git tab", async () => {
  await mount();
  const source = tabFromPath(project);
  const sibling = tabFromPath("/work/destination/", "client", "perforce");
  const destination = tabFromPath("/work/destination", "moved");
  await act(async () => {
    model.commitTabs([source, sibling]);
    model.retargetRepoTab(source.id, destination.path, destination.name, true);
  });
  expect(model.tabs).toEqual([destination, sibling]);
  expect(model.activeTabId).toBe(destination.id);
  expect(model.savedHistory(destination.path)).toEqual({ revs: ["main"], expanded: [] });
});

it("keeps shelf expansion when updating changes through a different spelling of the root", async () => {
  await mount();
  expect([...model.pending.openChanges]).toEqual(["42"]);
  expect([...model.pending.shelvedOpen]).toEqual(["42"]);
  await act(async () => model.pending.setExpanded(() => new Set()));
  expect([...model.pending.openChanges]).toEqual([]);
  expect([...model.pending.shelvedOpen]).toEqual(["42"]);
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    p4PendingExpanded: { [stored]: ["shelf:42"] },
  }));
});
