// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { deferred } from "@/test/deferred";
import { button, click, dialog } from "@/test/dialog";
import type { WorktreeInfo } from "@/types/git";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RepoStructure } from "./repo-structure";

const { snapshot, api, actions } = vi.hoisted(() => ({
  snapshot: {
    repo: { path: "/sample", headId: "abc", currentBranch: "main" },
    branches: { local: [{ name: "feature", isHead: false }] },
    status: { staged: [], unstaged: [] },
  },
  api: {
    addWorktree: vi.fn(), removeWorktree: vi.fn(), listWorktrees: vi.fn(), listSubmodules: vi.fn(),
  },
  actions: { beginActivity: vi.fn(), endActivity: vi.fn() },
}));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => ({}) }));
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ snapshot, ...actions }) }));
vi.mock("@/lib/git", async original => ({
  ...await original<typeof import("@/lib/git")>(),
  gitApi: api,
}));

const side: WorktreeInfo = {
  path: "/side tree ", branch: "side", head: "abc", fingerprint: "reviewed", current: false, main: false,
  bare: false, detached: false, locked: false, lockReason: null, missing: false, prunable: false, pruneReason: null,
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.resetAllMocks();
  snapshot.branches.local = [{ name: "feature", isHead: false }];
  api.listSubmodules.mockResolvedValue([]);
  api.listWorktrees.mockResolvedValue([side]);
  actions.beginActivity.mockReturnValue("removal");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<TooltipProvider><RepoStructure /></TooltipProvider>));
}

function row(label: string) {
  return [...host.querySelectorAll("button")].find(button => button.textContent?.startsWith(label))!;
}

async function context(label: string) {
  await act(async () => { row(label).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })); });
}

function item(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)!;
}

async function confirmRemoval(branch: string) {
  await context(branch);
  await act(async () => item("Remove…").click());
  return dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!;
}

it("requires a new branch choice if the worktree target disappears while the dialog is open", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New worktree"]')!.click());
  const form = dialog().querySelector("form")!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(false);
  snapshot.branches.local = [{ name: "another", isHead: false }];
  await render();
  expect(submit.disabled).toBe(true);
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(api.addWorktree).not.toHaveBeenCalled();
});

it("keeps the reviewed worktree on failure and resets force for a newly selected replacement", async () => {
  await render();
  const force = await confirmRemoval("side");
  await act(async () => force.click());
  api.listWorktrees.mockResolvedValue([{ ...side, branch: "replacement", fingerprint: "new" }]);
  api.removeWorktree.mockRejectedValue(new Error("Worktrees changed"));
  await click("Remove");
  expect(api.removeWorktree).toHaveBeenCalledWith("/sample", side.path, true, "reviewed");
  expect(actions.endActivity).toHaveBeenCalledWith("removal");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Worktrees changed");
  expect(row("replacement")).toBeDefined();
  await click("Remove");
  expect(api.removeWorktree).toHaveBeenLastCalledWith("/sample", side.path, true, "reviewed");
  await click("Cancel");
  expect((await confirmRemoval("replacement")).getAttribute("aria-checked")).toBe("false");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  api.removeWorktree.mockResolvedValue(undefined);
  await click("Remove");
  expect(api.removeWorktree).toHaveBeenLastCalledWith("/sample", side.path, false, "new");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("runs one deletion and one activity until Git finishes", async () => {
  const result = deferred<void>();
  api.removeWorktree.mockReturnValue(result.promise);
  await render();
  const force = await confirmRemoval("side");
  const remove = button("Remove");
  await act(async () => { remove.click(); remove.click(); });
  expect(api.removeWorktree).toHaveBeenCalledOnce();
  expect(actions.beginActivity).toHaveBeenCalledOnce();
  expect(actions.endActivity).not.toHaveBeenCalled();
  expect(force.disabled && button("Cancel").disabled).toBe(true);
  api.listWorktrees.mockResolvedValue([]);
  await act(async () => result.resolve());
  expect(actions.endActivity).toHaveBeenCalledExactlyOnceWith("removal");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(row("side")).toBeUndefined();
});
