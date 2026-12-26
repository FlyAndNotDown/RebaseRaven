// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { DEFAULT_HISTORY_EXPANDED } from "@/lib/remote-refs";
import { snapshot } from "@/state/snapshot-fixture";
import type { BranchInfo } from "@/types/git";
import { HistoryBranches } from "./history-branches";
import { TooltipProvider } from "./ui/tooltip";

const actions = {
  setHistoryRevs: vi.fn(),
  setHistoryExpanded: vi.fn(),
  checkoutBranch: vi.fn(),
  fetchRemote: vi.fn(),
  openComparison: vi.fn(),
  deleteBranch: vi.fn(),
  deleteTag: vi.fn(),
};
let data: ReturnType<typeof snapshot>;
let historyExpanded: string[] | null;
let historyRevs: string[];
vi.mock("@/state/git-context", () => ({
  useGitPick: () => ({ ...actions, snapshot: data, activeTabId: "project", historyExpanded, historyRevs }),
}));
vi.mock("./repo-structure", () => ({ RepoStructure: () => null }));
vi.mock("./lazy-dialogs", () => ({ AddRemoteDialog: () => null }));

function branch(name: string, remote = false): BranchInfo {
  const isHead = name === "topic/tools";
  return {
    name,
    fullRef: `refs/${remote ? "remotes" : "heads"}/${name}`,
    isRemote: remote,
    isHead,
    upstream: isHead ? "team/core/topic/tools" : null,
  };
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  data = snapshot();
  data.branches.current = data.repo.currentBranch = "topic/tools";
  data.repo.upstream = "team/core/topic/tools";
  data.branches.local = ["main", "review", "stable", "topic/tools"].map(name => branch(name));
  data.branches.remote = ["origin/main", "origin/HEAD", "team/core/topic/tools", "team/core/review"]
    .map(name => branch(name, true));
  data.branches.tags = [{ name: "release/first" }, { name: "stable" }];
  data.remotes = ["origin", "team", "team/core"].map(name => ({ name, url: ".", pushUrl: null }));
  historyRevs = [];
  historyExpanded = [...DEFAULT_HISTORY_EXPANDED, "local/topic", "remote:team/core"];
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<TooltipProvider><HistoryBranches /></TooltipProvider>));
}

const input = () => host.querySelector("input")!;
const refRow = (label: string) => host.querySelector<HTMLElement>(`[role="button"][aria-label="${label}"]`)!;
const menu = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const item = (label: string) => menu().find(node => node.textContent === label)!;

async function typeQuery(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function key(node: Element, value: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: value, ...options });
  await act(async () => { node.dispatchEvent(event); });
  return event.defaultPrevented;
}

async function context(node: Element) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  });
}

it("opens the current branch folders and the most specific configured remote only on first visit", async () => {
  historyExpanded = null;
  await render();
  expect(actions.setHistoryExpanded).toHaveBeenCalledExactlyOnceWith([
    ...DEFAULT_HISTORY_EXPANDED, "local/topic", "remote:team/core",
  ]);
  historyExpanded = [];
  await render();
  expect(actions.setHistoryExpanded).toHaveBeenCalledOnce();
  expect(refRow("Branch topic/tools")).toBeNull();
  const local = [...host.querySelectorAll("button")].find(button => button.textContent === "Local")!;
  await act(async () => local.click());
  expect(actions.setHistoryExpanded).toHaveBeenLastCalledWith(["section:local"]);
});

it("applies the filter on Enter, reveals nested refs and clears it on Escape", async () => {
  await render();
  expect(refRow("Branch origin/HEAD")).toBeNull();
  expect(refRow("Branch team/core/topic/tools")).toBeNull();
  await typeQuery("  TOOLS ");
  expect(refRow("Branch main")).toBeTruthy();
  expect(await key(input(), "Enter")).toBe(true);
  expect(refRow("Branch team/core/topic/tools")).toBeTruthy();
  expect(refRow("Branch main")).toBeNull();
  await typeQuery("missing");
  await key(input(), "Enter");
  expect(host.textContent).toContain("No matching branches");
  await key(input(), "Escape");
  expect(input().value).toBe("");
  expect(refRow("Branch main")).toBeTruthy();
  expect(actions.setHistoryExpanded).not.toHaveBeenCalled();
});

it("leaves Enter and Escape to the input method while composing a filter", async () => {
  await render();
  await typeQuery("stable");
  expect(await key(input(), "Enter", { isComposing: true })).toBe(false);
  expect(refRow("Branch main")).toBeTruthy();
  expect(await key(input(), "Escape", { keyCode: 229 })).toBe(false);
  expect(input().value).toBe("stable");
});

it("keeps same-name branches and tags separate when toggling history visibility", async () => {
  historyRevs = ["refs/heads/stable"];
  await render();
  const local = refRow("Branch stable");
  const tag = refRow("Tag stable");
  await act(async () => tag.querySelector("button")!.click());
  expect(actions.setHistoryRevs).toHaveBeenLastCalledWith(["refs/heads/stable", "refs/tags/stable"]);
  await act(async () => local.querySelector("button")!.click());
  expect(actions.setHistoryRevs).toHaveBeenLastCalledWith([]);
  expect(local.getAttribute("aria-pressed")).toBe("false");
});

it("compares the selected range in tree order and ignores nested watch button keys", async () => {
  await render();
  await key(refRow("Branch review"), "Enter");
  await key(refRow("Branch main"), " ", { shiftKey: true });
  await key(refRow("Branch stable").querySelector("button")!, "Enter");
  await context(refRow("Branch main"));
  await act(async () => item("Compare").click());
  expect(actions.openComparison).toHaveBeenCalledExactlyOnceWith(
    { rev: "refs/heads/main", label: "main" },
    { rev: "refs/heads/review", label: "review" },
  );
});
