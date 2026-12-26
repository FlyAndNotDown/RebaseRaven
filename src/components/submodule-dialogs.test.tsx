// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import { button, click, dialog } from "@/test/dialog";
import type { SubmoduleInfo, SubmoduleRemovalPreview } from "@/types/git";
import { SubmoduleDialogs, type SubmoduleDialogAction } from "./submodule-dialogs";

const moduleInfo: SubmoduleInfo = {
  name: "library", path: "libs/library", state: "clean", commit: "abc", branch: null,
  url: "https://example.invalid/library.git",
};
const preview = { module: moduleInfo, files: 4, bytes: 2048, dirty: false, fingerprint: "review" };
const changeSubmodule = vi.fn(), updateSubmodules = vi.fn(), onClose = vi.fn();
const snapshot = { repo: { path: "/project" } };
vi.mock("@/state/git-context", () => ({ useGitPick: () => ({ changeSubmodule, updateSubmodules, snapshot }) }));
let root: Root;

async function render(action: SubmoduleDialogAction) {
  await act(async () => root.render(<TooltipProvider>
    <SubmoduleDialogs repoPath="/project" action={action} onClose={onClose} />
  </TooltipProvider>));
}

async function toggleForce() {
  await act(async () => dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  vi.clearAllMocks();
  changeSubmodule.mockResolvedValue(true);
  updateSubmodules.mockResolvedValue(true);
  vi.spyOn(gitApi, "previewSubmoduleRemoval").mockResolvedValue(preview);
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("requires a fresh review when force removal is toggled twice", async () => {
  const forced = deferred<SubmoduleRemovalPreview>();
  const latest = deferred<SubmoduleRemovalPreview>();
  vi.mocked(gitApi.previewSubmoduleRemoval).mockResolvedValueOnce(preview)
    .mockReturnValueOnce(forced.promise).mockReturnValueOnce(latest.promise);
  await render({ kind: "remove", mode: "remove", module: moduleInfo });
  expect(button("Remove").disabled).toBe(false);
  await toggleForce();
  await toggleForce();
  expect(button("Remove").disabled).toBe(true);
  await act(async () => forced.reject(new Error("Obsolete failure")));
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await act(async () => latest.resolve({ ...preview, dirty: true }));
  expect(dialog().textContent).toContain("Local changes");
  await click("Remove");
  expect(changeSubmodule).not.toHaveBeenCalled();
});

it.each(["remove", "deinit"] as const)("passes the latest force review to %s and submits once", async mode => {
  const label = mode === "remove" ? "Remove" : "Deinitialize";
  const saved = deferred<boolean>();
  changeSubmodule.mockReturnValueOnce(saved.promise);
  vi.mocked(gitApi.previewSubmoduleRemoval).mockResolvedValueOnce({ ...preview, dirty: true })
    .mockResolvedValueOnce({ ...preview, dirty: true, fingerprint: "forced" });
  await render({ kind: "remove", mode, module: moduleInfo });
  expect(button(label).disabled).toBe(true);
  await toggleForce();
  expect(gitApi.previewSubmoduleRemoval).toHaveBeenLastCalledWith("/project", moduleInfo.path, mode, true);
  await act(async () => { button(label).click(); button(label).click(); });
  expect(changeSubmodule).toHaveBeenCalledExactlyOnceWith({
    kind: "remove", path: moduleInfo.path, mode, force: true, fingerprint: "forced",
  });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => saved.resolve(true));
  expect(onClose).toHaveBeenCalledOnce();
});
