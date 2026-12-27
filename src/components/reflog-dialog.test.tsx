// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { snapshot } from "@/state/snapshot-fixture";
import { deferred } from "@/test/deferred";
import { button, click, dialog } from "@/test/dialog";
import { fillText, pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import type { ReflogEntry } from "@/types/git";
import { ReflogDialog } from "./reflog-dialog";
import { TooltipProvider } from "./ui/tooltip";

const actions = {
  resetCommit: vi.fn(),
  checkoutDetached: vi.fn(),
  selectCommit: vi.fn(),
  createBranch: vi.fn(),
};
const entry: ReflogEntry = {
  selector: "HEAD@{1}", id: "a".repeat(40), shortId: "aaaaaaa", message: "commit: First change",
  timestamp: 1600000010, summary: "First change",
};
let data: ReturnType<typeof snapshot>;
let activeTabId: string;
let root: Root;
const close = vi.fn();
vi.mock("@/state/git-context", () => ({
  useGitPick: () => ({ ...actions, snapshot: data, activeTabId }),
}));

beforeEach(() => {
  stubResizeObserver();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLanguagePreference("en");
  root = createRoot(document.createElement("div"));
  data = snapshot();
  data.repo.path = "/project";
  activeTabId = "first";
  vi.spyOn(gitApi, "headReflog").mockResolvedValue([entry]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function show(open = true) {
  await act(async () => root.render(
    <TooltipProvider><ReflogDialog open={open} onOpenChange={close} /></TooltipProvider>,
  ));
}

function item(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)!;
}

async function menu() {
  await pressKey(button("Actions for HEAD@{1}"), "Enter");
}

async function choose(label: string) {
  await act(async () => item(label).click());
}

async function reset(label: string) {
  await menu();
  await pressKey(item("Reset main here"), "ArrowRight");
  await choose(label);
}

it("shows a localized fallback for a blank error instead of remaining busy", async () => {
  vi.mocked(gitApi.headReflog).mockRejectedValueOnce(" ");
  await show();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Could not load the reflog.");
  expect(dialog().querySelector('[role="status"]')).toBeNull();
});

it("clears stale errors, ignores superseded loads and reads again when reopened", async () => {
  const pending = deferred<ReflogEntry[]>();
  vi.mocked(gitApi.headReflog).mockRejectedValueOnce(new Error("History unavailable"))
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce([]);
  await show();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("History unavailable");
  data.repo.path = "/other";
  await show();
  expect(dialog().querySelector('[role="status"]')).toBeTruthy();
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  data.repo.path = "/project";
  await show();
  await act(async () => pending.resolve([entry]));
  expect(dialog().textContent).toContain("The reflog is empty.");
  expect(dialog().textContent).not.toContain(entry.shortId);
  await show(false);
  await show();
  expect(dialog().textContent).toContain(entry.shortId);
  expect(gitApi.headReflog).toHaveBeenCalledTimes(4);
});

it.each([
  ["Show in history", actions.selectCommit],
  ["Check out without a branch", actions.checkoutDetached],
] as const)("uses the full commit ID for %s when HEAD is detached", async (label, action) => {
  data.repo.isDetached = true;
  await show();
  await menu();
  expect(item("Reset main here")).toBeUndefined();
  await choose(label);
  expect(action).toHaveBeenCalledExactlyOnceWith(entry.id);
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});

it("starts a branch at the chosen commit and leaves the reflog open", async () => {
  actions.createBranch.mockResolvedValueOnce(true);
  await show();
  await menu();
  await choose("Create branch here…");
  expect(dialog().textContent).toContain(entry.shortId);
  await fillText(dialog().querySelector("input")!, " recover ");
  await click("Create");
  expect(actions.createBranch).toHaveBeenCalledExactlyOnceWith("recover", true, entry.id);
  expect(close).not.toHaveBeenCalled();
  expect(dialog().textContent).toContain("Reflog");
});

it.each([
  ["Soft · keep changes staged", "soft"],
  ["Mixed · keep changes unstaged", "mixed"],
  ["Hard · discard changes…", "hard"],
])("sends the reviewed branch and tip for %s", async (label, mode) => {
  await show();
  await reset(label);
  if (mode === "hard") {
    expect(actions.resetCommit).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain(entry.shortId);
    data = { ...data, status: { staged: [], unstaged: [] } };
    await show();
    await click("Reset");
  }
  expect(gitApi.headReflog).toHaveBeenCalledOnce();
  expect(actions.resetCommit).toHaveBeenCalledExactlyOnceWith(entry.id, mode, {
    tabId: "first", repoPath: "/project", branch: "main", headId: data.repo.headId,
  });
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});

it.each(["tab", "path", "branch", "tip", "detached"])("withdraws a pending hard reset on a %s change", async kind => {
  await show();
  await reset("Hard · discard changes…");
  expect(dialog().textContent).toContain("Hard reset main?");
  if (kind === "tab") activeTabId = "second";
  if (kind === "path") data.repo.path = "/other";
  if (kind === "branch") data.repo.currentBranch = "review";
  if (kind === "tip") data.repo.headId = "another";
  if (kind === "detached") data.repo.isDetached = true;
  vi.mocked(gitApi.headReflog).mockResolvedValueOnce([]);
  await show();
  expect(dialog().textContent).toContain("The reflog is empty.");
  expect(document.body.textContent).not.toContain("Hard reset");
  expect(actions.resetCommit).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});
