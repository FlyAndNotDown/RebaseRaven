import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceSnapshot } from "@/types/git";
import {
  WELCOME_TAB_ID,
  defaultFetchRemote,
  findRepoTab,
  lookupPathList,
  placeOpenedRepoTab,
  primaryRemote,
  reorderAppTabs,
  restoreWorkspaceTabs,
  relocatedSession,
  emptySession,
  tabFromPath,
  withPathList,
  type AppTab,
} from "./session";

function withRemotes(names: string[], upstream: string | null = null) {
  return {
    repo: { upstream },
    remotes: names.map((name) => ({ name, url: null, pushUrl: null })),
  } as unknown as WorkspaceSnapshot;
}

beforeEach(() => vi.stubGlobal("navigator", { userAgent: "Windows" }));
afterEach(() => vi.unstubAllGlobals());

describe("remotes", () => {
  it("fetches from the upstream's remote, preferring the longest matching name", () => {
    expect(defaultFetchRemote(withRemotes(["origin", "origin-mirror"], "origin-mirror/main"))).toBe(
      "origin-mirror",
    );
    expect(defaultFetchRemote(withRemotes(["origin", "fork"], "fork/feature"))).toBe("fork");
  });

  it("falls back to origin, or nothing", () => {
    expect(defaultFetchRemote(withRemotes(["fork", "origin"]))).toBe("origin");
    expect(defaultFetchRemote(withRemotes(["fork"]))).toBeUndefined();
  });

  it("reads the remote from an upstream that is not configured yet", () => {
    expect(defaultFetchRemote(withRemotes(["origin"], "fork/feature"))).toBe("fork");
    expect(defaultFetchRemote(withRemotes([], "fork/feature"))).toBe("fork");
  });

  it("picks origin as the primary remote, else the first", () => {
    expect(primaryRemote(withRemotes(["fork", "origin"]))).toBe("origin");
    expect(primaryRemote(withRemotes(["fork", "upstream"]))).toBe("fork");
    expect(primaryRemote(null)).toBeUndefined();
  });
});

describe("tabs", () => {
  const tabs: AppTab[] = [
    { id: WELCOME_TAB_ID, kind: "welcome" },
    tabFromPath("E:\\a"),
    tabFromPath("E:\\b"),
    tabFromPath("E:\\c"),
  ];

  it("moves a tab before or after another", () => {
    const ids = (list: AppTab[]) => list.map((tab) => tab.id);
    expect(ids(reorderAppTabs(tabs, "repo:E:\\c", "repo:E:\\a", "before"))).toEqual([
      WELCOME_TAB_ID,
      "repo:E:\\c",
      "repo:E:\\a",
      "repo:E:\\b",
    ]);
    expect(ids(reorderAppTabs(tabs, "repo:E:\\a", "repo:E:\\c", "after"))).toEqual([
      WELCOME_TAB_ID,
      "repo:E:\\b",
      "repo:E:\\c",
      "repo:E:\\a",
    ]);
  });

  it("returns the same array when nothing moves", () => {
    expect(reorderAppTabs(tabs, "repo:E:\\a", "repo:E:\\b", "before")).toBe(tabs);
    expect(reorderAppTabs(tabs, "missing", "repo:E:\\b", "before")).toBe(tabs);
  });

  it("finds a repo tab regardless of slash direction and case", () => {
    expect(findRepoTab(tabs, "e:/B/")?.id).toBe("repo:E:\\b");
    expect(tabFromPath("E:\\code\\rebaseraven").name).toBe("rebaseraven");
  });

  it("keeps Git and Perforce of the same folder as different tabs", () => {
    const git = tabFromPath("E:\\client");
    const perforce = tabFromPath("E:\\client", "client", "perforce");
    expect(git.id).toBe("repo:E:\\client");
    expect(perforce.id).toBe("p4:E:\\client");
    const open = placeOpenedRepoTab(placeOpenedRepoTab([], git), perforce);
    expect(open.map((tab) => tab.id)).toEqual([git.id, perforce.id]);
    expect(findRepoTab(open, "E:\\client", "perforce")?.id).toBe(perforce.id);
    expect(findRepoTab(open, "E:\\client", "git")?.id).toBe(git.id);
  });
});

describe("restoring workspace tabs", () => {
  it("preserves the first spelling and order, separating Git and Perforce at the same root", () => {
    const restored = restoreWorkspaceTabs({
      openPaths: ["ignored"],
      openRepos: [
        { path: "E:\\Project" }, { path: "e:/project/", vcs: "git" },
        { path: "E:\\Project", vcs: "perforce" }, { path: "E:\\Other", vcs: "unknown" },
      ],
      active: "p4:e:/project/",
    }, [{ path: "e:/project", name: "scene", vcs: "perforce", lastOpened: 1 }]);
    expect(restored.tabs).toEqual([
      tabFromPath("E:\\Project"), tabFromPath("E:\\Project", "scene", "perforce"), tabFromPath("E:\\Other"),
    ]);
    expect(restored.activeId).toBe("p4:E:\\Project");
  });

  it.each(["e:/other/", "repo:e:/other", "repo:\\\\?\\E:\\Other"])(
    "matches %s against a legacy path list and uses the first matching recent name",
    active => {
      const restored = restoreWorkspaceTabs({ openPaths: ["E:\\Project", "E:\\Other"], active }, [
        { path: "e:/other", name: "latest", lastOpened: 2 },
        { path: "E:\\Other", name: "older", lastOpened: 1 },
      ]);
      expect(restored.tabs[1].name).toBe("latest");
      expect(restored.activeId).toBe("repo:E:\\Other");
    },
  );

  it("leaves case-sensitive roots distinct and falls back to the first tab for a missing selection", () => {
    vi.stubGlobal("navigator", { userAgent: "Linux" });
    const restored = restoreWorkspaceTabs({ openPaths: ["/Work", "/work", "/work/"], active: "repo:/gone" }, []);
    expect(restored.tabs.map(tab => tab.path)).toEqual(["/Work", "/work"]);
    expect(restored.activeId).toBe("repo:/Work");
  });

  it("keeps welcome focused without adding it to the tab list", () => {
    expect(restoreWorkspaceTabs({ openPaths: [], active: "repo:absent" }, []))
      .toEqual({ tabs: [], activeId: WELCOME_TAB_ID });
    expect(restoreWorkspaceTabs({ openPaths: ["/work"], active: WELCOME_TAB_ID }, []))
      .toEqual({ tabs: [tabFromPath("/work")], activeId: WELCOME_TAB_ID });
  });
});

describe("opening into tabs", () => {
  const welcome: AppTab = { id: WELCOME_TAB_ID, kind: "welcome" };
  const repoA = tabFromPath("E:\\a");
  const repoB = tabFromPath("E:\\b");

  it("appends a repository and drops the welcome page from the strip", () => {
    expect(placeOpenedRepoTab([welcome, repoA], repoB).map((tab) => tab.id)).toEqual([
      repoA.id,
      repoB.id,
    ]);
    expect(placeOpenedRepoTab([repoA], repoB).map((tab) => tab.id)).toEqual([repoA.id, repoB.id]);
  });

  it("keeps an open repository where it is and drops the welcome page", () => {
    expect(placeOpenedRepoTab([repoA, welcome], repoA)).toEqual([repoA]);
  });

  it("leaves an already open repository where it is", () => {
    const open = [repoA];
    expect(placeOpenedRepoTab(open, repoA)).toBe(open);
  });
});

describe("lookupPathList", () => {
  it("preserves exact matches and indexes newly added paths without changing previous snapshots", () => {
    const original = { "E:\\Repo": ["main"], "e:/repo": ["topic"] };
    expect(lookupPathList(original, "E:/other/")).toBeNull();
    const next = withPathList(original, "E:/Other", []);
    expect(lookupPathList(next, "e:\\other")).toEqual([]);
    expect(lookupPathList(original, "E:/other/")).toBeNull();
    expect(lookupPathList(next, "e:/repo")).toEqual(["topic"]);
    expect(lookupPathList(next, "E:/REPO/")).toEqual(["main"]);
    expect(lookupPathList(next, "constructor")).toBeNull();
  });

  it("matches the stored key by normalized path", () => {
    const map = { "E:\\Repo": ["main"] };
    expect(lookupPathList(map, "e:/repo")).toEqual(["main"]);
    expect(lookupPathList(map, "E:\\other")).toBeNull();
  });
});

it("retargets a worktree session without losing selections, commit drafts or history", () => {
  const previous = { ...emptySession("/work/old"), commitsLoading: true,
    historyRevs: ["feature"], view: "history" as const,
    changeSelection: { type: "change" as const, path: "file.txt", staged: false },
    commitDraft: { text: "Keep this draft", nonce: 8 },
    commitEditor: { text: "Keep my edits", amend: true, headId: "reviewed", preparedMessage: "", draftNonce: 8 },
    snapshot: { repo: { path: "/work/old", name: "old", currentBranch: "feature" } } as WorkspaceSnapshot,
  };
  const next = relocatedSession(previous, "/work/new", "new");
  expect(next.path).toBe("/work/new");
  expect(next.snapshot?.repo).toEqual({ path: "/work/new", name: "new", currentBranch: "feature" });
  expect(next.commitsLoading).toBe(false);
  expect(next.commitDraft).toEqual(previous.commitDraft);
  expect(next.commitEditor).toBe(previous.commitEditor);
  expect(next.changeSelection).toEqual(previous.changeSelection);
  expect(next.historyRevs).toEqual(["feature"]);
  expect(previous.path).toBe("/work/old");
});
