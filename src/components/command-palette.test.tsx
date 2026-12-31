// @vitest-environment jsdom
import { fillText, pressKey } from "@/test/input";
import { Resource } from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference, t } from "@/i18n";
import { defaultPrefs } from "@/lib/prefs";
import { gitApi } from "@/lib/git";
import { tabFromPath, WELCOME_TAB_ID } from "@/state/session";
import { snapshot } from "@/state/snapshot-fixture";
import { dialog } from "@/test/dialog";
import type { CommitSummary, RecentRepo } from "@/types/git";
import { CommandCenter } from "./command-palette";

const project = tabFromPath("/project");
const scene = tabFromPath("/scene", undefined, "perforce");
const git = {
  tabs: [project, scene], activeTabId: project.id, snapshot: snapshot(), prefs: defaultPrefs,
  openPanel: null as string | null, recents: [] as RecentRepo[],
  setOpenPanel: vi.fn(), ensureBranches: vi.fn(), checkoutBranch: vi.fn(),
  selectCommit: vi.fn(),
  setActiveTab: vi.fn(), setView: vi.fn(), fetchRemote: vi.fn(), pullRemote: vi.fn(),
};
const navigation = { openPath: vi.fn(), openFolder: vi.fn() };
const p4 = { setView: vi.fn(), sync: vi.fn() };
vi.mock("@/state/git-context", () => ({ WELCOME_TAB_ID: "welcome", useGitPick: () => git }));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => navigation }));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => p4 }));

let host: HTMLDivElement;
let root: Root;
const scrollIntoView = HTMLElement.prototype.scrollIntoView;
const branch = (name: string, remote = false) => ({
  name, fullRef: `refs/${remote ? "remotes" : "heads"}/${name}`,
  isHead: name === "main", isRemote: remote, upstream: null,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  git.openPanel = null;
  git.activeTabId = project.id;
  git.prefs = defaultPrefs;
  git.recents = [];
  git.snapshot = snapshot();
  git.snapshot.branches.local = [branch("main"), ...Array.from({ length: 9 }, (_, i) => branch("topic-" + i))];
  git.snapshot.branches.remoteLoaded = false;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render(panel: string | null = "palette") {
  git.openPanel = panel;
  await act(async () => root.render(<CommandCenter />));
}

const options = () => [...dialog().querySelectorAll<HTMLButtonElement>('[role="option"]')];
const input = () => dialog().querySelector("input")!;
const modifier = /Mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

const press = (key: string, target: EventTarget = window, extra?: KeyboardEventInit) => pressKey(target, key, extra);
const search = (query: string) => fillText(input(), query);

it("keeps global shortcuts active without enumerating branches when closed", async () => {
  const branches = git.snapshot.branches;
  const read = vi.fn(() => branches);
  Object.defineProperty(git.snapshot, "branches", { get: read });
  await render(null);
  expect(await press("2", window, modifier)).toBe(true);
  expect(git.setView).toHaveBeenCalledExactlyOnceWith("history");
  expect(await press("F1")).toBe(true);
  expect(git.setOpenPanel).toHaveBeenCalledExactlyOnceWith("palette");
  expect(read).not.toHaveBeenCalled();
  expect(git.ensureBranches).not.toHaveBeenCalled();
});

it("returns focus to the invoking control when the palette is dismissed", async () => {
  const opener = document.createElement("button");
  host.before(opener);
  try {
    opener.focus();
    await render();
    expect(document.activeElement).toBe(input());
    await press("Escape", input());
    expect(git.setOpenPanel).toHaveBeenCalledWith(null);
    await render(null);
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  } finally {
    opener.remove();
  }
});

it("suggests actions without listing targets, then offers a branch picker with scoped search", async () => {
  git.recents = [{ path: "/other", name: "other", lastOpened: 1 }];
  git.snapshot.branches.local[1].oid = "712fdeabc32";
  await render();
  expect(options().length).toBeLessThanOrEqual(7);
  expect(options().every(item => item.querySelector("svg"))).toBe(true);
  expect(dialog().textContent).not.toMatch(/topic-|\/other/);
  await search("Switch branch");
  expect(options().map(item => item.textContent)).toEqual(["Switch branch"]);
  expect(git.ensureBranches).not.toHaveBeenCalled();
  await press("Enter", input());
  expect(git.checkoutBranch).not.toHaveBeenCalled();
  expect(git.ensureBranches).toHaveBeenCalledExactlyOnceWith();
  expect(input().value).toBe("");
  expect(input().getAttribute("aria-activedescendant")).toBe(options()[0].id);
  expect(options().some(item => item.textContent?.includes("main"))).toBe(false);
  expect(options()[0].querySelector('[data-slot="badge"]')?.textContent).toBe("topic-0");
  expect(options()[0].textContent).toContain("712fdea");
  await search("topic-8");
  expect(options()).toHaveLength(1);
  await press("Enter", input(), { isComposing: true });
  expect(git.checkoutBranch).not.toHaveBeenCalled();
  await press("Enter", input());
  expect(git.setOpenPanel).toHaveBeenCalledWith(null);
  expect(git.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/heads/topic-8");
});

it("only requests remote refs for a branch intent and uses the latest query when they arrive", async () => {
  await render();
  await search("   ");
  await search("history");
  await search("push");
  await search("topic-8");
  expect(git.ensureBranches).not.toHaveBeenCalled();
  await search("origin");
  await search("origin/rare");
  expect(git.ensureBranches).toHaveBeenCalledOnce();
  expect(dialog().textContent).toContain("No matching commands");
  git.snapshot = snapshot({ branches: {
    ...git.snapshot.branches, remoteLoaded: true,
    remote: [branch("origin/main", true), branch("origin/rare", true)],
  } });
  await render();
  expect(options()).toHaveLength(1);
  await act(async () => options()[0].click());
  expect(git.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/remotes/origin/rare");
  expect(git.ensureBranches).toHaveBeenCalledOnce();
});

it("ignores editable controls, composition, and other dialogs when routing shortcuts", async () => {
  await render(null);
  const field = document.createElement("input");
  host.append(field);
  expect(await press("2", field, modifier)).toBe(false);
  expect(await press("F1", window, { isComposing: true })).toBe(false);
  field.setAttribute("role", "dialog");
  expect(await press("F1")).toBe(false);
  expect(await press("2", window, modifier)).toBe(false);
  expect(git.setView).not.toHaveBeenCalled();
  expect(git.setOpenPanel).not.toHaveBeenCalled();
});

it("routes view and sync shortcuts to Perforce and never reads Git branches there", async () => {
  git.activeTabId = scene.id;
  await render(null);
  await press("2", window, modifier);
  await press("F", window, { ...modifier, shiftKey: true });
  expect(p4.setView).toHaveBeenCalledExactlyOnceWith("submitted");
  expect(p4.sync).toHaveBeenCalledOnce();
  expect(git.fetchRemote).not.toHaveBeenCalled();
  await render();
  await search("topic-2");
  expect(options()).toHaveLength(0);
  expect(git.ensureBranches).not.toHaveBeenCalled();
});

it("keeps a localized branch name literal and wraps the active option with the arrow keys", async () => {
  setLanguagePreference("zh-CN");
  const unusual = "topic-$&";
  git.snapshot.branches.local = [branch("main"), branch("topic-a"), branch(unusual)];
  await render();
  await search("topic-");
  await press("ArrowUp", input());
  const selected = () => options().find(item => item.getAttribute("aria-selected") === "true");
  expect(selected()?.textContent).toBe(unusual);
  expect(selected()?.getAttribute("aria-label")).toBe(t("desktop.commandPalette.switchTo", { name: unusual }));
  await press("ArrowDown", input());
  await press("Enter", input());
  expect(git.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/heads/topic-a");
});

it("retains the first 60 equal matches and ignores Enter when there are no results", async () => {
  git.snapshot.branches.remoteLoaded = true;
  git.snapshot.branches.remote = Array.from({ length: 120 }, (_, i) => branch(`origin/topic-${i}`, true));
  await render();
  expect(options().some(item => item.textContent?.includes("origin/"))).toBe(false);
  await search("origin/topic");
  expect(options()).toHaveLength(60);
  expect(options()[59].textContent).toContain("origin/topic-59");
  await search("no-such-branch");
  await press("ArrowDown", input());
  await press("Enter", input());
  expect(git.checkoutBranch).not.toHaveBeenCalled();
  expect(git.setOpenPanel).not.toHaveBeenCalled();
  expect(git.ensureBranches).not.toHaveBeenCalled();
});

it("cycles between repositories from the welcome tab and wraps both ends", async () => {
  git.activeTabId = WELCOME_TAB_ID;
  await render(null);
  await press("Tab", window, modifier);
  await press("Tab", window, { ...modifier, shiftKey: true });
  git.activeTabId = scene.id;
  await render(null);
  await press("PageDown", window, modifier);
  expect(git.setActiveTab.mock.calls).toEqual([[project.id], [scene.id], [project.id]]);
});

it("hides open aliases without hiding a recent workspace of the other system", async () => {
  git.recents = [
    { path: project.path + "/", name: "already-open", lastOpened: 8, vcs: "git" },
    { path: project.path, name: "other-client", lastOpened: 7, vcs: "perforce" },
  ];
  await render();
  expect(dialog().textContent).not.toContain("already-open");
  await search("other-client");
  expect(options()).toHaveLength(1);
  await press("Enter", input());
  expect(navigation.openPath).toHaveBeenCalledExactlyOnceWith(project.path, "perforce");
});

it("keeps recents in the repository picker, searches by path, and detects legacy entries", async () => {
  git.recents = Array.from({ length: 9 }, (_, i) => ({
    path: `/team/special-${i}`, name: `project-${i}`, lastOpened: 10 - i,
  }));
  await render();
  expect(dialog().textContent).not.toContain("/team/");
  await act(async () => options().find(item => item.textContent === "Switch repository")!.click());
  expect(options().filter(item => item.textContent?.includes("/team/"))).toHaveLength(9);
  await search("special-8");
  expect(options()).toHaveLength(1);
  await act(async () => options()[0].click());
  expect(navigation.openPath).toHaveBeenCalledExactlyOnceWith("/team/special-8", undefined);
});

it("restores the previous query and selection on Escape or empty Backspace, including nested pickers", async () => {
  setLanguagePreference("zh-CN");
  await render();
  await search(t("desktop.commandPalette.switch"));
  expect(options().map(row => row.textContent)).toEqual([t("desktop.commandPalette.switchBranch"), t("desktop.commandPalette.switchRepository")]);
  await press("ArrowDown", input());
  await press("Enter", input());
  expect(options().some(row => row.textContent?.includes(scene.path))).toBe(true);
  await press("Backspace", input());
  expect(input().value).toBe(t("desktop.commandPalette.switch"));
  expect(options()[1].getAttribute("aria-selected")).toBe("true");
  await search(t("desktop.commandPalette.switchBranch"));
  await press("Enter", input());
  await search("topic-1");
  await press("Escape", input());
  expect(input().value).toBe(t("desktop.commandPalette.switchBranch"));
  expect(git.setOpenPanel).not.toHaveBeenCalled();
  await search("");
  await act(async () => options().find(row => row.textContent === t("desktop.commandPalette.all"))!.click());
  expect(options().some(row => row.textContent?.includes(t("desktop.commandPalette.undo_last_commit")))).toBe(true);
  await press("Enter", input());
  expect(input().getAttribute("aria-label")).toBe(t("desktop.commandPalette.switchBranch"));
  await press("Backspace", input());
  expect(input().getAttribute("aria-label")).toBe(t("desktop.commandPalette.all"));
  expect(git.checkoutBranch).not.toHaveBeenCalled();
});

it("recognizes Git commands without suggesting unrelated actions or loading their targets", async () => {
  await render();
  await search("git switch");
  expect(options().map(item => item.textContent)).toEqual(["Switch branch"]);
  expect(git.ensureBranches).not.toHaveBeenCalled();
  await search("git log");
  expect(options().map(item => item.textContent)).toEqual(["Find commit"]);
});

it.each(["git switch", "checkout", "localized"])("accepts a %s prefix without executing while typing", async prefix => {
  setLanguagePreference("zh-CN");
  await render();
  const action = prefix === "localized" ? t("desktop.commandPalette.switchBranch") : prefix;
  await search(`${action} topic-8`);
  expect(input().value).toBe("topic-8");
  expect(options()).toHaveLength(1);
  expect(git.checkoutBranch).not.toHaveBeenCalled();
  await press("Enter", input());
  expect(git.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/heads/topic-8");
});

it("shows a short commit ID, debounces hash search and selects the full ID", async () => {
  vi.useFakeTimers();
  const id = "c1c2c3cc".padEnd(40, "a");
  const close = vi.fn(async () => {});
  const open = vi.spyOn(gitApi, "openHistorySearch").mockResolvedValue(Object.assign(new Resource(9), { close }));
  const getCommits = vi.spyOn(gitApi, "getCommits").mockResolvedValue([{ id, summary: "Test subject", authorName: "Alex" } as CommitSummary]);
  await render();
  await search("find commit");
  expect(open).not.toHaveBeenCalled();
  await press("Enter", input());
  expect(options()[0].querySelector('[data-slot="badge"]')?.textContent).toBe(id.slice(0, 7));
  expect(close).toHaveBeenCalledOnce();
  await search("c1c2");
  await search("c1c2c3");
  expect(options()).toHaveLength(0);
  await press("Enter", input());
  expect(git.selectCommit).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(getCommits).toHaveBeenCalledTimes(2);
  expect(getCommits).toHaveBeenLastCalledWith(git.snapshot.repo.path, 60, 0, { query: "c1c2c3", rid: 9 });
  await press("Enter", input());
  expect(git.selectCommit).toHaveBeenCalledExactlyOnceWith(id);
  expect(git.ensureBranches).not.toHaveBeenCalled();
});

it("releases the history reader when leaving commit search and ignores its late result", async () => {
  const close = vi.fn(async () => {});
  vi.spyOn(gitApi, "openHistorySearch").mockResolvedValue(Object.assign(new Resource(10), { close }));
  let finish!: (value: CommitSummary[]) => void;
  vi.spyOn(gitApi, "getCommits").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await render();
  await search("find commit");
  await press("Enter", input());
  expect(dialog().querySelector('[role="listbox"]')?.getAttribute("aria-busy")).toBe("true");
  await press("Backspace", input());
  expect(close).toHaveBeenCalledOnce();
  await act(async () => finish([{ id: "a343def", summary: "Stale subject" } as CommitSummary]));
  expect(input().value).toBe("find commit");
  expect(dialog().textContent).not.toContain("Stale subject");
  expect(close).toHaveBeenCalledOnce();
});

it("opens an existing tab from the repository picker instead of reopening it", async () => {
  await render();
  await search("switch repository");
  await press("Enter", input());
  await press("Enter", input());
  expect(git.setActiveTab).toHaveBeenCalledExactlyOnceWith(scene.id);
  expect(navigation.openPath).not.toHaveBeenCalled();
});

it("keeps both pull modes and uses the preferred one for the shortcut", async () => {
  git.prefs = { ...defaultPrefs, pullRebase: true };
  await render(null);
  await press("l", window, { ...modifier, shiftKey: true });
  expect(git.pullRemote).toHaveBeenCalledWith(undefined, true);
  await render();
  await search("pull");
  expect(options()).toHaveLength(2);
  expect(options()[0].textContent).toContain("rebase");
  await act(async () => options()[1].click());
  expect(git.pullRemote).toHaveBeenLastCalledWith(undefined, false);
});
