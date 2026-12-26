// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { deferred } from "@/test/deferred";
import { button, click, dialog } from "@/test/dialog";
import type { StatusSnapshot, SubmoduleInfo, WorktreeInfo } from "@/types/git";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RepoStructure } from "./repo-structure";

const { snapshot, api, actions } = vi.hoisted(() => ({
  snapshot: {
    repo: { path: "/sample", headId: "abc", currentBranch: "main" },
    branches: { local: [{ name: "feature", isHead: false }] },
    status: { staged: [], unstaged: [] } as StatusSnapshot,
  },
  api: {
    addWorktree: vi.fn(), removeWorktree: vi.fn(), listWorktrees: vi.fn(), listSubmodules: vi.fn(),
  },
  actions: { beginActivity: vi.fn(), endActivity: vi.fn(), openPath: vi.fn(), updateSubmodules: vi.fn(), changeSubmodule: vi.fn() },
}));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => actions }));
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ snapshot, ...actions }) }));
vi.mock("@/lib/git", async original => ({
  ...await original<typeof import("@/lib/git")>(),
  gitApi: api,
}));

const side: WorktreeInfo = {
  path: "/side tree ", branch: "side", head: "abc", fingerprint: "reviewed", current: false, main: false,
  bare: false, detached: false, locked: false, lockReason: null, missing: false, prunable: false, pruneReason: null,
};
const shared: SubmoduleInfo = {
  path: "lib/shared", name: "shared", url: "https://example.invalid/shared", branch: null, state: "clean", commit: "abc",
};
function status(...paths: string[]): StatusSnapshot {
  return { staged: [], unstaged: paths.map(path => ({ path, oldPath: null, staged: false, kind: "modified" })) };
}
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.resetAllMocks();
  snapshot.repo = { path: "/sample", headId: "abc", currentBranch: "main" };
  snapshot.status = status();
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

it("loads a dirty submodule once and scopes file-only refreshes to submodule paths", async () => {
  snapshot.status = status(shared.path);
  api.listSubmodules.mockResolvedValue([shared]);
  await render();
  expect(row(shared.path).textContent).toContain("Local changes");
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  expect(api.listWorktrees).toHaveBeenCalledOnce();
  snapshot.status = status(shared.path, "unrelated");
  await render();
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  snapshot.status = status("unrelated");
  await render();
  expect(row(shared.path).textContent).not.toContain("Local changes");
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  snapshot.status = status(".gitmodules");
  await render();
  expect(api.listSubmodules).toHaveBeenCalledTimes(3);
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("reloads definitions when .gitmodules is the source of a rename", async () => {
  api.listSubmodules.mockResolvedValueOnce([shared]);
  await render();
  expect(row(shared.path)).toBeDefined();
  snapshot.status = {
    staged: [{ path: "archived", oldPath: ".gitmodules", kind: "renamed", staged: true }],
    unstaged: [],
  };
  await render();
  expect(row(shared.path)).toBeUndefined();
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("retries a failed worktree listing without reloading the healthy submodules", async () => {
  api.listSubmodules.mockResolvedValue([shared]);
  api.listWorktrees.mockRejectedValueOnce(new Error("Listing failed"));
  await render();
  expect(row(shared.path)).toBeDefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Listing failed");
  await act(async () => row("Retry").click());
  expect(row("side")).toBeDefined();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(api.listWorktrees).toHaveBeenCalledTimes(2);
  expect(api.listSubmodules).toHaveBeenCalledOnce();
});

it("rechecks a newly discovered path edited during loading, including when it is staged", async () => {
  const first = deferred<SubmoduleInfo[]>();
  api.listSubmodules.mockReturnValueOnce(first.promise).mockResolvedValue([shared]);
  await render();
  snapshot.status = status(shared.path);
  await render();
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  await act(async () => first.resolve([shared]));
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  expect(row(shared.path).textContent).toContain("Local changes");
  snapshot.status = { staged: snapshot.status.unstaged.map(file => ({ ...file, staged: true })), unstaged: [] };
  await render();
  expect(api.listSubmodules).toHaveBeenCalledTimes(3);
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("does not restart a pending module refresh on unrelated edits or accept an older result", async () => {
  const pending = deferred<SubmoduleInfo[]>();
  api.listSubmodules.mockResolvedValueOnce([shared]).mockReturnValueOnce(pending.promise).mockResolvedValue([]);
  await render();
  snapshot.status = status(shared.path);
  await render();
  snapshot.status = status(shared.path, "unrelated");
  await render();
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  snapshot.status = status(".gitmodules");
  await render();
  expect(api.listSubmodules).toHaveBeenCalledTimes(3);
  await act(async () => pending.resolve([shared]));
  expect(row(shared.path)).toBeUndefined();
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("ignores late lists from the previous repository even after the current list fails", async () => {
  const pending = deferred<WorktreeInfo[]>();
  api.listWorktrees.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("Current failure"));
  api.listSubmodules.mockResolvedValueOnce([shared]);
  await render();
  snapshot.repo = { ...snapshot.repo, path: "/next" };
  await render();
  await act(async () => pending.resolve([side]));
  expect(row("side")).toBeUndefined();
  expect(row(shared.path)).toBeUndefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Current failure");
  expect(api.listWorktrees).toHaveBeenLastCalledWith("/next");
});
