// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { click, dialog } from "@/test/dialog";
import { fillText, pressKey } from "@/test/input";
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
  mergeRef: vi.fn(),
  rebaseOnto: vi.fn(),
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
  stubResizeObserver();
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

async function context(node: Element) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  });
}

async function choose(node: Element, label: string) {
  await context(node);
  await act(async () => item(label).click());
}

it.each(["Merge", "Rebase onto"])("closes %s if the checked-out tip advances", async action => {
  await render();
  await choose(refRow("Branch main"), action);
  expect(dialog().textContent).toContain("main");
  data = { ...data, repo: { ...data.repo, headId: "updated" } };
  await render();
  expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
  expect(actions.mergeRef).not.toHaveBeenCalled();
  expect(actions.rebaseOnto).not.toHaveBeenCalled();
});

it("keeps a typed rebase base on an unrelated refresh and submits the full ref", async () => {
  await render();
  await choose(refRow("Branch main"), "Rebase onto");
  await act(async () => dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  await fillText(dialog().querySelector("input")!, "  previous  ");
  data = { ...data, status: { unstaged: [], staged: [] } };
  await render();
  await click("Rebase");
  expect(actions.rebaseOnto).toHaveBeenCalledExactlyOnceWith("refs/heads/main", "main", "previous", {
    tabId: "project", repoPath: data.repo.path, headId: data.repo.headId, branch: data.repo.currentBranch,
  });
});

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
  await fillText(input(), "  TOOLS ");
  expect(refRow("Branch main")).toBeTruthy();
  expect(await pressKey(input(), "Enter")).toBe(true);
  expect(refRow("Branch team/core/topic/tools")).toBeTruthy();
  expect(refRow("Branch main")).toBeNull();
  await fillText(input(), "missing");
  await pressKey(input(), "Enter");
  expect(host.textContent).toContain("No matching branches");
  await pressKey(input(), "Escape");
  expect(input().value).toBe("");
  expect(refRow("Branch main")).toBeTruthy();
  expect(actions.setHistoryExpanded).not.toHaveBeenCalled();
});

it("leaves Enter and Escape to the input method while composing a filter", async () => {
  await render();
  await fillText(input(), "stable");
  expect(await pressKey(input(), "Enter", { isComposing: true })).toBe(false);
  expect(refRow("Branch main")).toBeTruthy();
  expect(await pressKey(input(), "Escape", { keyCode: 229 })).toBe(false);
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
  await pressKey(refRow("Branch review"), "Enter");
  await pressKey(refRow("Branch main"), " ", { shiftKey: true });
  await pressKey(refRow("Branch stable").querySelector("button")!, "Enter");
  await choose(refRow("Branch main"), "Compare");
  expect(actions.openComparison).toHaveBeenCalledExactlyOnceWith(
    { rev: "refs/heads/main", label: "main" },
    { rev: "refs/heads/review", label: "review" },
  );
});

it("keeps collapsed branches in a multi-selection but excludes branches hidden by a filter", async () => {
  await render();
  await pressKey(refRow("Branch main"), "Enter");
  await pressKey(refRow("Branch topic/tools"), "Enter", { metaKey: true });
  historyExpanded = DEFAULT_HISTORY_EXPANDED;
  await render();
  expect(refRow("Branch topic/tools")).toBeNull();
  await choose(refRow("Branch main"), "Show in history");
  expect(actions.setHistoryRevs).toHaveBeenCalledExactlyOnceWith(["refs/heads/main", "refs/heads/topic/tools"]);
  await fillText(input(), "main");
  await pressKey(input(), "Enter");
  await context(refRow("Branch main"));
  expect(item("Compare")).toBeUndefined();
  expect(item("Checkout")).toBeTruthy();
});

it("only changes visibility for the chosen branches and preserves same-name tags", async () => {
  historyRevs = ["refs/tags/stable", "refs/heads/stable"];
  await render();
  const stable = refRow("Branch stable");
  await pressKey(stable, "Enter");
  await pressKey(refRow("Branch review"), " ", { ctrlKey: true });
  await choose(stable, "Show in history");
  expect(actions.setHistoryRevs).toHaveBeenLastCalledWith([...historyRevs, "refs/heads/review"]);
  await choose(stable, "Hide from history");
  expect(actions.setHistoryRevs).toHaveBeenLastCalledWith(["refs/tags/stable"]);
});

it("checks out a nested tag using its full ref and fetches from the exact configured remote", async () => {
  historyExpanded = [...DEFAULT_HISTORY_EXPANDED, "tag/release"];
  await render();
  await choose(refRow("Tag release/first"), "Checkout");
  expect(actions.checkoutBranch).toHaveBeenCalledExactlyOnceWith("refs/tags/release/first");
  const remote = [...host.querySelectorAll("button")].find(button => button.textContent === "team/core")!;
  await choose(remote, "Fetch");
  expect(actions.fetchRemote).toHaveBeenCalledExactlyOnceWith("team/core");
});

it("reviews a range without the current branch and resumes after confirming an unmerged branch", async () => {
  actions.deleteBranch.mockResolvedValueOnce("unmerged").mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  await render();
  await pressKey(refRow("Branch topic/tools"), " ");
  await pressKey(refRow("Branch review"), " ", { shiftKey: true });
  await choose(refRow("Branch main"), "Delete");
  expect(dialog().textContent).toContain("refs/heads/main");
  expect(dialog().textContent).toContain("refs/heads/review");
  expect(dialog().textContent).not.toContain("topic/tools");
  expect(actions.deleteBranch).not.toHaveBeenCalled();
  await click("Delete");
  expect(actions.deleteBranch).toHaveBeenCalledTimes(1);
  await click("Delete anyway");
  const owner = { tabId: "project", repoPath: data.repo.path };
  expect(actions.deleteBranch.mock.calls).toEqual([
    ["refs/heads/main", false, owner],
    ["refs/heads/main", true, owner],
    ["refs/heads/review", false, owner],
  ]);
  expect(refRow("Branch main").getAttribute("aria-pressed")).toBe("false");
});
