// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { fillText, pressKey } from "@/test/input";
import { button as dialogButton, click, dialog } from "@/test/dialog";
import { Resource } from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { COMMIT_PAGE } from "@/state/session";
import { snapshot } from "@/state/snapshot-fixture";
import type { CommitSummary } from "@/types/git";
import { HistoryPane } from "./history-pane";
import { TooltipProvider } from "./ui/tooltip";

const actions = {
  ensureHistory: vi.fn(),
  loadMoreCommits: vi.fn(),
  selectCommit: vi.fn(),
  closeCommit: vi.fn(),
  setOpenPanel: vi.fn(),
  setView: vi.fn(),
  openComparison: vi.fn(),
  resetCommit: vi.fn(),
  createPatch: vi.fn(),
  undoLastCommit: vi.fn(),
  replayCommits: vi.fn(),
  mergeRef: vi.fn(),
  rebaseOnto: vi.fn(),
};
const historyRevs = ["refs/heads/main"];
let commits: CommitSummary[];
let commitsError: string | null;
let data: ReturnType<typeof snapshot>;
vi.mock("@/state/git-context", () => ({
  useGitPick: () => ({
    ...actions, snapshot: data, activeTabId: "project", commits, commitsError, historyRevs,
    commitsHasMore: false, commitsLoading: false, historySelection: null,
  }),
}));
vi.mock("./lazy-dialogs", () => ({ InteractiveRebaseDialog: () => null }));
vi.mock("./revision-meta", () => ({ HistoryMetadata: () => null }));

function commit(index: number): CommitSummary {
  return {
    id: `revision-${index}`, shortId: `abc${index}`, summary: `Change ${index}`, body: "",
    authorName: "Example", authorEmail: "dev@example.invalid", timestamp: 1700000000 - index,
    refs: [], parents: [`revision-${index + 1}`], onCurrentBranch: true, onTrackingBranch: false,
  };
}

let host: HTMLDivElement;
let root: Root;
const close = vi.fn(async () => {});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  data = snapshot();
  commits = [commit(1), commit(2), commit(3)];
  commitsError = null;
  vi.spyOn(gitApi, "openHistorySearch").mockResolvedValue(Object.assign(new Resource(7), { close }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<TooltipProvider><HistoryPane /></TooltipProvider>));
}

const input = () => host.querySelector("input")!;
const button = (text: string) => [...host.querySelectorAll("button")].find(node => node.textContent === text)!;

it("shows HEAD separately from the current branch and preserves remote branches and tags", async () => {
  commits[0].refs = [{ kind: "head", name: "HEAD" }, { kind: "branch", name: "main" }, { kind: "remote", name: "origin/main" }];
  commits[1].refs = [
    { kind: "tag", name: "v1" }, { kind: "tag", name: "v2" },
    { kind: "tag", name: "v3" }, { kind: "tag", name: "v4" },
  ];
  await render();
  const badges = () => [...host.querySelectorAll('button [role="img"][aria-label]')].map(node => node.getAttribute("aria-label"));
  expect(badges()).toEqual(["HEAD", "Current branch main", "Remote branch origin/main", "Tag v1", "Tag v2", "Tag v3\nTag v4"]);
  const row = host.querySelector('[title="Change 1"]')!.closest("button")!;
  expect([...row.querySelectorAll('[role="img"]')].map(badge => badge.textContent)).toEqual(["HEAD", "main", "+1"]);
  expect(host.textContent).toContain("+2");
  commits = [{ ...commits[0], refs: [{ kind: "head", name: "HEAD" }] }];
  await render();
  expect(badges()).toEqual(["HEAD"]);
});

it("keeps a long current branch next to HEAD when multiple branches share a commit", async () => {
  const name = "feature/viewport/rendering-optimizations";
  data.repo.currentBranch = name;
  commits[0].refs = [{ kind: "head", name: "HEAD" }, { kind: "branch", name: "dev" }, { kind: "branch", name }];
  await render();
  const row = host.querySelector('[title="Change 1"]')!.closest("button")!;
  expect([...row.querySelectorAll('[role="img"]')].map(badge => badge.textContent)).toEqual(["HEAD", name, "+1"]);
});

it("keeps a long branch readable and exposes its remote name on the overflow badge", async () => {
  const name = "feature/viewport/rendering-optimizations";
  commits[0].refs = [{ kind: "branch", name }, { kind: "remote", name: `origin/${name}` }];
  await render();
  const row = host.querySelector('[title="Change 1"]')!.closest("button")!;
  expect(row.textContent).toContain(name);
  expect(row.querySelector('[aria-label^="Remote branch"]')?.textContent).toBe("+1");
  expect(row.querySelector('[aria-label^="Remote branch"]')?.getAttribute("aria-label")).toBe(`Remote branch origin/${name}`);
});

async function chooseCommitAction(label: string) {
  const row = host.querySelector('[title="Change 2"]')!.closest("button")!;
  await act(async () => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  });
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)!;
  await act(async () => item.click());
}

async function openReset() {
  await chooseCommitAction("Reset");
  expect(dialog().textContent).toContain("Reset main?");
}

it.each(["Revert", "Cherry-pick", "Merge", "Rebase onto"])(
  "withdraws %s when a different branch checks out the same commit",
  async label => {
    commits[1].onCurrentBranch = label === "Revert";
    await render();
    await chooseCommitAction(label);
    expect(dialog().textContent).toContain("abc2");
    data = { ...data, repo: { ...data.repo, currentBranch: "other" } };
    await render();
    expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    data.repo.currentBranch = "main";
    await render();
    expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    for (const action of [actions.replayCommits, actions.mergeRef, actions.rebaseOnto]) {
      expect(action).not.toHaveBeenCalled();
    }
  },
);

it.each(["Revert", "Cherry-pick"])("sends the reviewed checkout and selected commit to %s", async label => {
  commits[1].onCurrentBranch = label === "Revert";
  await render();
  await chooseCommitAction(label);
  await click(label);
  expect(actions.replayCommits).toHaveBeenCalledExactlyOnceWith(label.toLowerCase(), [commits[1]], {
    tabId: "project", repoPath: data.repo.path, branch: "main", headId: data.repo.headId,
  });
});

it("rebases onto the selected commit without asking for another revision", async () => {
  commits[1].onCurrentBranch = false;
  await render();
  await chooseCommitAction("Rebase onto");
  expect(dialog().textContent).toContain("Rebase onto abc2?");
  expect(dialog().querySelector("input")).toBeNull();
  expect(actions.rebaseOnto).not.toHaveBeenCalled();
  await click("Rebase");
  expect(actions.rebaseOnto).toHaveBeenCalledExactlyOnceWith(commits[1].id, "abc2", undefined, {
    tabId: "project", repoPath: data.repo.path, branch: "main", headId: data.repo.headId,
  });
});

it("requires an old base only for a custom range and discards it when unchecked", async () => {
  commits[1].onCurrentBranch = false;
  await render();
  await chooseCommitAction("Rebase onto");
  const toggle = dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  await act(async () => toggle.click());
  const oldBase = dialog().querySelector("input")!;
  await fillText(oldBase, "   ");
  expect(dialogButton("Rebase").disabled).toBe(true);
  await fillText(oldBase, "previous");
  expect(dialog().textContent).toContain("previous..main");
  await act(async () => toggle.click());
  expect(dialog().querySelector("input")).toBeNull();
  expect(dialog().textContent).not.toContain("previous");
  await click("Rebase");
  expect(actions.rebaseOnto).toHaveBeenCalledExactlyOnceWith(commits[1].id, "abc2", undefined, expect.anything());
});

it("does not offer a stale HEAD row as the target of a later Undo", async () => {
  commits[1].refs = [{ name: "main", kind: "head" }];
  data.repo.ahead = 1;
  await render();
  await chooseCommitAction("Undo");
  expect(actions.undoLastCommit).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("confirms a pushed commit only while its branch and tip are unchanged", async () => {
  commits[1].refs = [{ name: "main", kind: "head" }];
  data.repo.headId = commits[1].id;
  data.headCommit = commits[1];
  await render();
  await chooseCommitAction("Undo");
  expect(dialog().textContent).toContain("Change 2");
  data.repo.currentBranch = "other";
  await render();
  expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
  expect(actions.undoLastCommit).not.toHaveBeenCalled();
  data.repo.currentBranch = "main";
  await render();
  await chooseCommitAction("Undo");
  await click("Undo commit");
  expect(actions.undoLastCommit).toHaveBeenCalledExactlyOnceWith({
    tabId: "project", repoPath: data.repo.path, branch: "main", headId: commits[1].id,
  });
});

it("preserves a reviewed reset across status-only updates and defaults to mixed", async () => {
  await render();
  await openReset();
  data = { ...data, repo: { ...data.repo, ahead: 1 } };
  await render();
  await click("Reset");
  expect(actions.resetCommit).toHaveBeenCalledExactlyOnceWith(commits[1].id, "mixed", {
    tabId: "project", branch: "main", headId: data.repo.headId, repoPath: data.repo.path,
  });
});

it.each(["branch", "tip", "path", "detached"])("drops the reviewed hard reset on a %s change", async kind => {
  await render();
  await openReset();
  const hard = [...dialog().querySelectorAll("button")].find(item => item.textContent?.startsWith("Hard"))!;
  await act(async () => hard.click());
  expect(dialog().textContent).toContain("Hard reset");
  if (kind === "branch") data.repo.currentBranch = "topic";
  if (kind === "tip") data.repo.headId = "other";
  if (kind === "path") data.repo.path = "/other";
  if (kind === "detached") data.repo.isDetached = true;
  await render();
  expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
  expect(actions.resetCommit).not.toHaveBeenCalled();
});

it("only starts a read for confirmed text and clears both the draft and results", async () => {
  const read = vi.spyOn(gitApi, "getCommits").mockResolvedValue([]);
  await render();
  await fillText(input(), "  author:Example  ");
  await pressKey(input(), "Enter", { isComposing: true });
  await pressKey(input(), "Escape", { keyCode: 229 });
  expect(input().value).toBe("  author:Example  ");
  expect(gitApi.openHistorySearch).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Change 1");
  await pressKey(input(), "Enter");
  expect(read).toHaveBeenCalledExactlyOnceWith(
    data.repo.path, COMMIT_PAGE, 0, { query: "author:Example", rid: 7 }, historyRevs, expect.any(Function),
  );
  expect(host.textContent).toContain("No matching commits");
  await fillText(input(), "pending draft");
  await act(async () => button("Clear filter").click());
  expect(input().value).toBe("");
  expect(host.textContent).toContain("Change 1");
  expect(close).toHaveBeenCalledOnce();
});

it("releases an applied search immediately when its text is deleted", async () => {
  vi.spyOn(gitApi, "getCommits").mockResolvedValue([commit(7)]);
  await render();
  await fillText(input(), "subject");
  await pressKey(input(), "Enter");
  expect(host.textContent).toContain("Change 7");
  await fillText(input(), "");
  expect(host.textContent).toContain("Change 1");
  expect(close).toHaveBeenCalledOnce();
});

it("retries the applied search without losing a later draft and closes the reader on Escape", async () => {
  const read = vi.spyOn(gitApi, "getCommits")
    .mockRejectedValueOnce(new Error("History unavailable")).mockResolvedValue([commit(7)]);
  await render();
  await fillText(input(), "subject");
  await pressKey(input(), "Enter");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("History unavailable");
  await fillText(input(), "unsent");
  await act(async () => button("Retry").click());
  expect(read.mock.calls.map(args => args[3])).toEqual([
    { query: "subject", rid: 7 }, { query: "subject", rid: 7 },
  ]);
  expect(host.textContent).toContain("Change 7");
  expect(input().value).toBe("unsent");
  await pressKey(input(), "Escape");
  expect(close).toHaveBeenCalledTimes(2);
  expect(input().value).toBe("");
  expect(host.textContent).toContain("Change 1");
});

it("retries the correct page when the first or a subsequent read fails", async () => {
  commits = [];
  commitsError = "Read failed";
  await render();
  expect(actions.ensureHistory).not.toHaveBeenCalled();
  await act(async () => button("Retry").click());
  expect(actions.ensureHistory).toHaveBeenCalledOnce();
  commits = [commit(1)];
  await render();
  expect(host.textContent).toContain("Change 1");
  await act(async () => button("Retry").click());
  expect(actions.loadMoreCommits).toHaveBeenCalledOnce();
});

it("links an empty history to changes and opens the reflog from the toolbar", async () => {
  commits = [];
  await render();
  expect(actions.ensureHistory).toHaveBeenCalledOnce();
  await act(async () => button("Review changes").click());
  expect(actions.setView).toHaveBeenCalledExactlyOnceWith("changes");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Reflog"]')!.click());
  expect(actions.setOpenPanel).toHaveBeenCalledExactlyOnceWith("reflog");
});
