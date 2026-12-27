// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field, input } from "@/test/dialog";
import { pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { InitializeRepositoryDialog } from "./initialize-repository-dialog";
import { TooltipProvider } from "./ui/tooltip";

const actions = vi.hoisted(() => ({
  browse: vi.fn(), openPath: vi.fn(), setOpenPanel: vi.fn(), onOpenChange: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: actions.browse }));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => actions }));
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => actions }));

let root: Root;
async function show(open = true) {
  await act(async () => root.render(
    <TooltipProvider><InitializeRepositoryDialog open={open} onOpenChange={actions.onOpenChange} /></TooltipProvider>,
  ));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  vi.spyOn(gitApi, "initializeRepository").mockResolvedValue("/sample/created");
  root = createRoot(document.createElement("div"));
  await show();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("preserves folder whitespace, trims the initial branch and opens Git's returned directory once", async () => {
  const result = deferred<string>();
  vi.mocked(gitApi.initializeRepository).mockReturnValueOnce(result.promise);
  expect(field("initialize-branch").value).toBe("main");
  expect(button("Initialize").disabled).toBe(true);
  await input("initialize-path", "/sample/name ");
  await input("initialize-branch", "  ");
  expect(button("Initialize").disabled).toBe(true);
  await input("initialize-branch", " trunk ");
  const submit = button("Initialize");
  await act(async () => { submit.click(); submit.click(); });
  expect(gitApi.initializeRepository).toHaveBeenCalledExactlyOnceWith("/sample/name ", "trunk");
  expect(button("Cancel").disabled).toBe(true);
  expect(dialog().querySelector('[role="status"]')?.textContent).toContain("Initializing");
  await pressKey(document, "Escape");
  expect(actions.onOpenChange).not.toHaveBeenCalled();
  await act(async () => result.resolve("/sample/canonical "));
  expect(actions.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(actions.openPath).toHaveBeenCalledExactlyOnceWith("/sample/canonical ", "git");
});

it("keeps the previous directory through cancellation or failure and allows retrying the picker", async () => {
  const first = deferred<null>();
  actions.browse.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce("/sample/new");
  await input("initialize-path", "/sample/old");
  await act(async () => { button("Browse").click(); button("Initialize").click(); });
  expect(gitApi.initializeRepository).not.toHaveBeenCalled();
  expect(button("Choosing").disabled).toBe(true);
  await act(async () => first.resolve(null));
  expect(field("initialize-path").value).toBe("/sample/old");
  await click("Browse");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Unavailable");
  expect(field("initialize-path").value).toBe("/sample/old");
  await click("Browse");
  expect(field("initialize-path").value).toBe("/sample/new");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
});

it("clears validation errors on edits and opens settings only for a missing executable", async () => {
  vi.mocked(gitApi.initializeRepository)
    .mockRejectedValueOnce(new Error("Invalid name"))
    .mockRejectedValueOnce({ code: "gitMissing", message: "Choose Git" });
  await input("initialize-path", "/sample/folder");
  await click("Initialize");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Invalid name");
  expect(field("initialize-path").getAttribute("aria-describedby")).toBe("initialize-error");
  await input("initialize-branch", "trunk");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await click("Initialize");
  await click("Open Settings");
  expect(actions.setOpenPanel).toHaveBeenCalledExactlyOnceWith("settings");
  expect(actions.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(actions.openPath).not.toHaveBeenCalled();
});

it("does not dismiss a new dialog or navigate when an earlier form completes late", async () => {
  const earlier = deferred<string>();
  vi.mocked(gitApi.initializeRepository).mockReturnValueOnce(earlier.promise);
  await input("initialize-path", "/sample/old");
  await click("Initialize");
  await show(false);
  await show();
  await input("initialize-path", "/sample/current");
  await act(async () => earlier.resolve("/sample/old"));
  expect(actions.openPath).not.toHaveBeenCalled();
  expect(actions.onOpenChange).not.toHaveBeenCalled();
  expect(field("initialize-path").value).toBe("/sample/current");
  await click("Initialize");
  expect(actions.openPath).toHaveBeenCalledExactlyOnceWith("/sample/created", "git");
});
