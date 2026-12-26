// @vitest-environment jsdom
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
  createPatch: vi.fn(),
  undoLastCommit: vi.fn(),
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
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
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
async function typeQuery(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(key: string, options: KeyboardEventInit = {}) {
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...options }));
  });
}

it("only starts a read for confirmed text and clears both the draft and results", async () => {
  const read = vi.spyOn(gitApi, "getCommits").mockResolvedValue([]);
  await render();
  await typeQuery("  author:Example  ");
  await press("Enter", { isComposing: true });
  await press("Escape", { keyCode: 229 });
  expect(input().value).toBe("  author:Example  ");
  expect(gitApi.openHistorySearch).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Change 1");
  await press("Enter");
  expect(read).toHaveBeenCalledExactlyOnceWith(
    data.repo.path, COMMIT_PAGE, 0, { query: "author:Example", rid: 7 }, historyRevs, expect.any(Function),
  );
  expect(host.textContent).toContain("No matching commits");
  await typeQuery("pending draft");
  await act(async () => button("Clear filter").click());
  expect(input().value).toBe("");
  expect(host.textContent).toContain("Change 1");
  expect(close).toHaveBeenCalledOnce();
});

it("retries the applied search without losing a later draft and closes the reader on Escape", async () => {
  const read = vi.spyOn(gitApi, "getCommits")
    .mockRejectedValueOnce(new Error("History unavailable")).mockResolvedValue([commit(7)]);
  await render();
  await typeQuery("subject");
  await press("Enter");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("History unavailable");
  await typeQuery("unsent");
  await act(async () => button("Retry").click());
  expect(read.mock.calls.map(args => args[3])).toEqual([
    { query: "subject", rid: 7 }, { query: "subject", rid: 7 },
  ]);
  expect(host.textContent).toContain("Change 7");
  expect(input().value).toBe("unsent");
  await press("Escape");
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
