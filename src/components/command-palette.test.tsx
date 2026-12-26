// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference, t } from "@/i18n";
import { defaultPrefs } from "@/lib/prefs";
import { tabFromPath, WELCOME_TAB_ID } from "@/state/session";
import { snapshot } from "@/state/snapshot-fixture";
import { dialog } from "@/test/dialog";
import type { RecentRepo } from "@/types/git";
import { CommandCenter } from "./command-palette";

const project = tabFromPath("/project");
const scene = tabFromPath("/scene", undefined, "perforce");
const git = {
  tabs: [project, scene], activeTabId: project.id, snapshot: snapshot(), prefs: defaultPrefs,
  openPanel: null as string | null, recents: [] as RecentRepo[],
  setOpenPanel: vi.fn(), ensureBranches: vi.fn(), checkoutBranch: vi.fn(),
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

async function press(key: string, target: EventTarget = window, extra?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

async function search(query: string) {
  const field = input();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, query);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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

it("caps the quiet list, skips the current branch and searches all local branches", async () => {
  await render();
  const items = options().filter(item => item.textContent?.startsWith("Switch to "));
  expect(items.map(item => item.firstElementChild?.textContent)).toEqual(
    Array.from({ length: 6 }, (_, i) => `Switch to topic-${i}`),
  );
  expect(git.ensureBranches).not.toHaveBeenCalled();
  await search("topic-8");
  expect(options()).toHaveLength(1);
  await press("Enter", input(), { isComposing: true });
  expect(git.checkoutBranch).not.toHaveBeenCalled();
  await press("Enter", input());
  expect(git.setOpenPanel).toHaveBeenCalledWith(null);
  expect(git.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/heads/topic-8");
});

it("loads remote refs on the first search and uses the current query when they arrive", async () => {
  await render();
  await search("   ");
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
  expect(selected()?.textContent).toContain(t("desktop.commandPalette.switchBranch", { name: unusual }));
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

it("keeps the first six unopened recents, searches by path, and detects legacy entries", async () => {
  git.recents = Array.from({ length: 9 }, (_, i) => ({
    path: `/team/special-${i}`, name: `project-${i}`, lastOpened: 10 - i,
  }));
  await render();
  expect(options().filter(item => item.textContent?.includes("/team/"))).toHaveLength(6);
  await search("special-8");
  expect(options()).toHaveLength(1);
  await act(async () => options()[0].click());
  expect(navigation.openPath).toHaveBeenCalledExactlyOnceWith("/team/special-8", undefined);
});
