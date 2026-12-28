// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field } from "@/test/dialog";
import { snapshot as workspace } from "@/state/snapshot-fixture";
import type { StatusSnapshot, SubmoduleInfo, WorkspaceSnapshot, WorktreeInfo } from "@/types/git";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RepoStructure } from "./repo-structure";

const { api, actions } = vi.hoisted(() => ({
  api: {
    addWorktree: vi.fn(), removeWorktree: vi.fn(), pruneWorktrees: vi.fn(), listWorktrees: vi.fn(), listSubmodules: vi.fn(),
  },
  actions: { browse: vi.fn(), beginActivity: vi.fn(), endActivity: vi.fn(), openPath: vi.fn(), updateSubmodules: vi.fn(), changeSubmodule: vi.fn() },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: actions.browse }));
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
let snapshot: WorkspaceSnapshot;

function branch(name: string) {
  return { name, fullRef: `refs/heads/${name}`, isHead: false, isRemote: false, upstream: null };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  stubResizeObserver();
  vi.resetAllMocks();
  snapshot = workspace();
  snapshot.repo.path = "/sample";
  snapshot.branches.local = [branch("feature")];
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

async function render(next: Partial<WorkspaceSnapshot> = {}) {
  snapshot = { ...snapshot, ...next };
  await act(async () => root.render(<TooltipProvider><RepoStructure snapshot={snapshot} /></TooltipProvider>));
}

function row(label: string) {
  return [...host.querySelectorAll("button")].find(button => button.textContent?.startsWith(label))!;
}

async function context(label: string) {
  await act(async () => { row(label).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })); });
}

async function doubleClick(label: string) {
  await act(async () => { row(label).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
}

function item(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)!;
}

async function confirmRemoval(branch: string) {
  await context(branch);
  await act(async () => item("Remove…").click());
  return dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!;
}

it("waits for the folder picker before creating a worktree", async () => {
  const choice = deferred<string>();
  actions.browse.mockReturnValue(choice.promise);
  api.addWorktree.mockResolvedValue("/sample/selected");
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New worktree"]')!.click());
  const form = dialog().querySelector("form")!;
  await act(async () => {
    button("Browse").click();
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(api.addWorktree).not.toHaveBeenCalled();
  expect(button("Create").disabled).toBe(true);
  await act(async () => choice.resolve("/sample/selected"));
  expect(field("worktree-folder").value).toBe("/sample/selected");
  await click("Create");
  expect(api.addWorktree).toHaveBeenCalledExactlyOnceWith("/sample", "/sample/selected", { branch: "feature", newBranch: undefined });
});

it("requires a new branch choice if the worktree target disappears while the dialog is open", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New worktree"]')!.click());
  const form = dialog().querySelector("form")!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(false);
  await render({ branches: { ...snapshot.branches, local: [branch("another")] } });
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
  api.listSubmodules.mockResolvedValue([shared]);
  await render({ status: status(shared.path) });
  expect(row(shared.path).textContent).toContain("Local changes");
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  expect(api.listWorktrees).toHaveBeenCalledOnce();
  await render({ status: status(shared.path, "unrelated") });
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  await render({ status: status("unrelated") });
  expect(row(shared.path).textContent).not.toContain("Local changes");
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  await render({ status: status(".gitmodules") });
  expect(api.listSubmodules).toHaveBeenCalledTimes(3);
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("reloads definitions when .gitmodules is the source of a rename", async () => {
  api.listSubmodules.mockResolvedValueOnce([shared]);
  await render();
  expect(row(shared.path)).toBeDefined();
  await render({ status: {
    staged: [{ path: "archived", oldPath: ".gitmodules", kind: "renamed", staged: true }],
    unstaged: [],
  } });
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
  await render({ status: status(shared.path) });
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  await act(async () => first.resolve([shared]));
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  expect(row(shared.path).textContent).toContain("Local changes");
  await render({ status: { staged: snapshot.status.unstaged.map(file => ({ ...file, staged: true })), unstaged: [] } });
  expect(api.listSubmodules).toHaveBeenCalledTimes(3);
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("does not restart a pending module refresh on unrelated edits or accept an older result", async () => {
  const pending = deferred<SubmoduleInfo[]>();
  api.listSubmodules.mockResolvedValueOnce([shared]).mockReturnValueOnce(pending.promise).mockResolvedValue([]);
  await render();
  await render({ status: status(shared.path) });
  await render({ status: status(shared.path, "unrelated") });
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  await render({ status: status(".gitmodules") });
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
  await render({ repo: { ...snapshot.repo, path: "/next" } });
  await act(async () => pending.resolve([side]));
  expect(row("side")).toBeUndefined();
  expect(row(shared.path)).toBeUndefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Current failure");
  expect(api.listWorktrees).toHaveBeenLastCalledWith("/next");
});

it("preserves independent section expansion and shows fresh entries on reopen", async () => {
  api.listSubmodules.mockResolvedValue([shared]);
  await render();
  await act(async () => row("Worktrees").click());
  expect(row("Worktrees").getAttribute("aria-expanded")).toBe("false");
  expect(row("side")).toBeUndefined();
  expect(row(shared.path)).toBeDefined();
  await act(async () => row("Submodules").click());
  api.listWorktrees.mockResolvedValue([{ ...side, branch: "updated" }]);
  await render({ repo: { ...snapshot.repo, headId: "updated" } });
  expect(row(shared.path)).toBeUndefined();
  expect(row("updated")).toBeUndefined();
  await act(async () => row("Worktrees").click());
  expect(row("updated")).toBeDefined();
  expect(row("Submodules").getAttribute("aria-expanded")).toBe("false");
  expect(api.listWorktrees).toHaveBeenCalledTimes(2);
});

it("opens initialized submodules and checks out only the selected missing one", async () => {
  const missing = { ...shared, path: "lib/other", state: "uninitialized" };
  api.listSubmodules.mockResolvedValue([shared, missing]);
  await render();
  await doubleClick(missing.path);
  expect(actions.openPath).not.toHaveBeenCalled();
  await doubleClick(shared.path);
  expect(actions.openPath).toHaveBeenCalledExactlyOnceWith("/sample/lib/shared", "git");
  await context(missing.path);
  expect(item("Open in a new tab")).toBeUndefined();
  expect(item("Deinitialize…")).toBeUndefined();
  await act(async () => item("Check out").click());
  expect(actions.updateSubmodules).toHaveBeenCalledExactlyOnceWith([missing.path]);
});

it("synchronizes the selected URL recursively and refreshes only the submodule list", async () => {
  api.listSubmodules.mockResolvedValue([shared]);
  actions.changeSubmodule.mockResolvedValue(true);
  await render();
  await context(shared.path);
  await act(async () => item("Synchronize URL").click());
  expect(actions.changeSubmodule).toHaveBeenCalledExactlyOnceWith({ kind: "sync", paths: [shared.path], recursive: true });
  expect(api.listSubmodules).toHaveBeenCalledTimes(2);
  expect(api.listWorktrees).toHaveBeenCalledOnce();
});

it("does not open missing, bare or current worktrees or remove a locked worktree", async () => {
  api.listWorktrees.mockResolvedValue([
    { ...side, path: "/sample", branch: "primary", main: true, current: true },
    { ...side, path: "/store", branch: "store", bare: true },
    { ...side, path: "/missing", branch: "relocated", missing: true },
    { ...side, locked: true, lockReason: "External drive" },
  ]);
  await render();
  for (const label of ["primary", "store", "relocated", "side"]) await doubleClick(label);
  expect(actions.openPath).toHaveBeenCalledExactlyOnceWith(side.path, "git");
  expect(row("side").getAttribute("aria-description")).toContain("External drive");
  await context("side");
  expect(item("Unlock worktree")).toBeDefined();
  expect(item("Remove…")).toBeUndefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(api.removeWorktree).not.toHaveBeenCalled();
});

it("refreshes just the worktrees after pruning from the section menu", async () => {
  await render();
  await context("Worktrees");
  await act(async () => item("Prune missing").click());
  expect(api.pruneWorktrees).toHaveBeenCalledExactlyOnceWith("/sample");
  expect(api.listWorktrees).toHaveBeenCalledTimes(2);
  expect(api.listSubmodules).toHaveBeenCalledOnce();
  expect(actions.endActivity).toHaveBeenCalledOnce();
});
