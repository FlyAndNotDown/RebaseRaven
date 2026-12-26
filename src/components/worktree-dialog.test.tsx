// @vitest-environment jsdom
import { open } from "@tauri-apps/plugin-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { tabFromPath, type AppTab } from "@/state/session";
import { deferred } from "@/test/deferred";
import { button, click, dialog, input } from "@/test/dialog";
import type { WorktreeInfo, WorktreePreview } from "@/types/git";
import { WorktreeDialog, type WorktreeDialogAction } from "./worktree-dialog";

const tree: WorktreeInfo = {
  path: "/work/feature", head: "abc", branch: "topic", bare: false, detached: false,
  locked: false, lockReason: null, pruneReason: null, missing: false, fingerprint: "list",
  prunable: false, current: false, main: false,
};
const preview = { tree, destination: tree.path + "-moved", fingerprint: "first" };
const changeWorktree = vi.fn(), onDone = vi.fn(), onClose = vi.fn(), openPath = vi.fn();
const success = vi.hoisted(() => vi.fn<(message: string, options?: { action: { label: string; onClick: () => void } }) => void>());
let tabs: AppTab[];
let root: Root;
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ changeWorktree, tabs }) }));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => ({ openPath }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success } }));

async function render(action: WorktreeDialogAction = { kind: "move", tree }) {
  await act(async () => root.render(<TooltipProvider>
    <WorktreeDialog repoPath="/project" action={action} onDone={onDone} onClose={onClose} />
  </TooltipProvider>));
}

function field() {
  return dialog().querySelector("input")!;
}

async function check() {
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  vi.useFakeTimers();
  vi.clearAllMocks();
  tabs = [];
  changeWorktree.mockResolvedValue(true);
  vi.spyOn(gitApi, "previewWorktreeChange").mockResolvedValue(preview);
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("waits for a new preview when returning to a previous destination", async () => {
  const latest = deferred<WorktreePreview>();
  vi.mocked(gitApi.previewWorktreeChange).mockResolvedValueOnce(preview).mockReturnValueOnce(latest.promise);
  await render();
  await check();
  expect(button("Move").disabled).toBe(false);
  await input(field().id, "");
  await input(field().id, preview.destination);
  expect(button("Move").disabled).toBe(true);
  await check();
  await click("Move");
  expect(changeWorktree).not.toHaveBeenCalled();
  const approved = { ...preview, fingerprint: "current" };
  await act(async () => latest.resolve(approved));
  await click("Move");
  expect(changeWorktree).toHaveBeenCalledExactlyOnceWith({
    kind: "move", path: tree.path, destination: preview.destination, reason: "",
  }, approved);
  expect(onDone).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it("clears a previous error for the same folder after a successful inspection", async () => {
  vi.mocked(gitApi.previewWorktreeChange).mockRejectedValueOnce(new Error("Folder missing"));
  await render();
  await check();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Folder missing");
  await input(field().id, "/work/other");
  await input(field().id, preview.destination);
  await check();
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  expect(button("Move").disabled).toBe(false);
});

it.each([
  ["D:\\work\\topic", "E:\\destination\\", "E:\\destination\\topic"],
  ["C:/project/topic", "\\\\share\\work", "\\\\share\\work\\topic"],
  ["/work/folder\\name", "/destination\\", "/destination\\/folder\\name"],
])("uses only the final component of %s when moving under a selected parent", async (path, chosen, expected) => {
  vi.mocked(open).mockResolvedValueOnce(chosen);
  await render({ kind: "move", tree: { ...tree, path } });
  await click("Choose folder");
  expect(field().value).toBe(expected);
  await check();
  expect(gitApi.previewWorktreeChange).toHaveBeenCalledExactlyOnceWith("/project", {
    kind: "move", path, destination: expected, reason: "",
  });
});

it("refuses to reconnect two open Git tabs but allows a Perforce tab at the destination", async () => {
  tabs = [tabFromPath(tree.path), tabFromPath(preview.destination)];
  await render();
  await check();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Close one tab");
  expect(button("Move").disabled).toBe(true);
  tabs = [tabFromPath(tree.path), tabFromPath(preview.destination, "client", "perforce")];
  await render();
  await click("Move");
  expect(changeWorktree).toHaveBeenCalledOnce();
  const options = success.mock.calls[0][1];
  expect(options?.action).toMatchObject({ label: "Open" });
  expect(openPath).not.toHaveBeenCalled();
  options?.action.onClick();
  expect(openPath).toHaveBeenCalledExactlyOnceWith(preview.destination, "git");
});

it("retries a failed folder picker and reconnects the chosen folder directly", async () => {
  vi.mocked(open).mockRejectedValueOnce(new Error("Picker unavailable")).mockResolvedValueOnce("/work/repaired");
  const repaired = { ...preview, destination: "/work/repaired" };
  vi.mocked(gitApi.previewWorktreeChange).mockResolvedValueOnce(repaired);
  await render({ kind: "repair", tree });
  await check();
  expect(gitApi.previewWorktreeChange).not.toHaveBeenCalled();
  expect(button("Reconnect").disabled).toBe(true);
  await click("Choose folder");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Picker unavailable");
  await click("Choose folder");
  expect(field().value).toBe(repaired.destination);
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await check();
  await click("Reconnect");
  expect(changeWorktree).toHaveBeenCalledExactlyOnceWith({
    kind: "repair", path: tree.path, destination: repaired.destination, reason: "",
  }, repaired);
});

it("debounces lock changes, ignores outdated errors and reloads after a failed save", async () => {
  const stale = deferred<WorktreePreview>();
  const reviewed = { ...preview, destination: "", fingerprint: "lock" };
  const reloaded = { ...reviewed, fingerprint: "reloaded" };
  vi.mocked(gitApi.previewWorktreeChange).mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(reviewed).mockResolvedValueOnce(reloaded);
  changeWorktree.mockResolvedValueOnce(false);
  await render({ kind: "lock", tree });
  await check();
  await input(field().id, "Keep");
  await input(field().id, "Keep until Friday");
  await check();
  await act(async () => stale.reject(new Error("Obsolete lock")));
  const request = { kind: "lock", path: tree.path, destination: "", reason: "Keep until Friday" };
  expect(gitApi.previewWorktreeChange).toHaveBeenCalledTimes(2);
  expect(gitApi.previewWorktreeChange).toHaveBeenLastCalledWith("/project", request);
  await act(async () => { button("Lock").click(); button("Lock").click(); });
  expect(changeWorktree).toHaveBeenCalledExactlyOnceWith(request, reviewed);
  expect(onClose).not.toHaveBeenCalled();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Reload");
  await click("Reload worktrees");
  expect(button("Lock").disabled).toBe(true);
  await check();
  await click("Lock");
  expect(changeWorktree).toHaveBeenLastCalledWith(request, reloaded);
  expect(onClose).toHaveBeenCalledOnce();
});

it.each(["External lock", null])("uses the inspected lock reason %s even if the list is stale", async lockReason => {
  const listed = { ...tree, locked: true, lockReason: "Old lock" };
  const current = { ...preview, tree: { ...listed, lockReason }, destination: "" };
  vi.mocked(gitApi.previewWorktreeChange).mockResolvedValueOnce(current);
  await render({ kind: "unlock", tree: listed });
  expect(dialog().textContent).toContain("Old lock");
  await check();
  expect(dialog().textContent).not.toContain("Old lock");
  if (lockReason) expect(dialog().textContent).toContain(lockReason);
  await click("Unlock");
  expect(changeWorktree).toHaveBeenCalledExactlyOnceWith({
    kind: "unlock", path: tree.path, destination: "", reason: "",
  }, current);
});

it("repairs all worktree connections without selecting a path or closing a replacement dialog", async () => {
  const all = { tree: null, destination: "", fingerprint: "all" };
  const saved = deferred<boolean>();
  vi.mocked(gitApi.previewWorktreeChange).mockResolvedValueOnce(all);
  changeWorktree.mockReturnValueOnce(saved.promise);
  await render({ kind: "repairAll" });
  await check();
  await click("Repair connections");
  expect(changeWorktree).toHaveBeenCalledExactlyOnceWith({
    kind: "repairAll", path: "", destination: "", reason: "",
  }, all);
  await act(async () => root.render(null));
  await act(async () => saved.resolve(true));
  expect(onClose).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
