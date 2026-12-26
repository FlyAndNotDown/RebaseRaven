// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { chooseChoice } from "@/test/choose-choice";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field, input } from "@/test/dialog";
import type { SubmoduleInfo, SubmoduleRemovalPreview } from "@/types/git";
import { AddSubmoduleDialog, SubmoduleDialogs, type SubmoduleDialogAction } from "./submodule-dialogs";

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

async function renderAdd(open = true) {
  await act(async () => root.render(<TooltipProvider>
    <AddSubmoduleDialog open={open} onOpenChange={onClose} />
  </TooltipProvider>));
}

async function toggleCheckbox() {
  await act(async () => dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
}

function branchField() {
  return dialog().querySelector<HTMLInputElement>('input[placeholder="Remote default"]')!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  vi.clearAllMocks();
  changeSubmodule.mockResolvedValue(true);
  updateSubmodules.mockResolvedValue(true);
  vi.spyOn(gitApi, "previewSubmoduleRemoval").mockResolvedValue(preview);
  vi.spyOn(gitApi, "submoduleSettings").mockResolvedValue({ module: moduleInfo, fingerprint: "settings" });
  vi.spyOn(gitApi, "submoduleCatalog").mockResolvedValue({
    modules: [{ name: moduleInfo.name, path: moduleInfo.path }, { name: "libs/reserved", path: null }],
    fingerprint: "catalog",
  });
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
  await toggleCheckbox();
  await toggleCheckbox();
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
  await toggleCheckbox();
  expect(gitApi.previewSubmoduleRemoval).toHaveBeenLastCalledWith("/project", moduleInfo.path, mode, true);
  await act(async () => { button(label).click(); button(label).click(); });
  expect(changeSubmodule).toHaveBeenCalledExactlyOnceWith({
    kind: "remove", path: moduleInfo.path, mode, force: true, fingerprint: "forced",
  });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => saved.resolve(true));
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps the draft only while the reloaded settings match the original review", async () => {
  vi.mocked(gitApi.submoduleSettings).mockRejectedValueOnce(new Error("Unavailable"));
  await render({ kind: "edit", module: moduleInfo });
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Unavailable");
  expect(button("Save").disabled).toBe(true);
  await click("Reload submodule state");
  expect(field("submodule-url").value).toBe(moduleInfo.url);
  expect(button("Save").disabled).toBe(true);
  await input(branchField().id, "release");
  await click("Reload submodule state");
  expect(branchField().value).toBe("release");
  const current = { ...moduleInfo, branch: "updated", url: "https://example.invalid/current.git" };
  vi.mocked(gitApi.submoduleSettings).mockResolvedValueOnce({ module: current, fingerprint: "changed" });
  await click("Reload submodule state");
  expect(field("submodule-url").value).toBe(current.url);
  expect(branchField().value).toBe("updated");
  expect(button("Save").disabled).toBe(true);
  await input(branchField().id, " . ");
  await click("Save");
  expect(changeSubmodule).toHaveBeenCalledExactlyOnceWith({
    kind: "edit", path: moduleInfo.path, url: current.url, branch: ".", fingerprint: "changed",
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it("blocks duplicate paths, duplicate names, inherited branches and invalid clone depths before adding", async () => {
  const url = "https://example.invalid/widget.git";
  await renderAdd();
  await input("add-submodule-url", url);
  await input("submodule-path", moduleInfo.path);
  expect(button("Add").disabled).toBe(true);
  await input("submodule-path", "libs/reserved");
  expect(button("Add").disabled).toBe(true);
  await input("submodule-path", "./libs//library/");
  expect(button("Add").disabled).toBe(true);
  await input("submodule-path", "libs/widget");
  expect(button("Add").disabled).toBe(false);
  await input("submodule-name", moduleInfo.name);
  expect(button("Add").disabled).toBe(true);
  await input("submodule-name", " widget ");
  await input(branchField().id, ".");
  expect(button("Add").disabled).toBe(true);
  await input(branchField().id, " stable ");
  for (const depth of ["0", "-1", "1.5", "2147483648"]) {
    await input("submodule-depth", depth);
    expect(button("Add").disabled).toBe(true);
  }
  await input("submodule-depth", "5");
  await toggleCheckbox();
  await click("Add");
  expect(changeSubmodule).toHaveBeenCalledExactlyOnceWith({
    kind: "add", fingerprint: "catalog",
    request: { url, path: "libs/widget", name: "widget", branch: "stable", depth: 5, force: true },
  });
  expect(onClose).toHaveBeenCalledExactlyOnceWith(false);
});

it("accepts the next add after the previous form moves to the background", async () => {
  const first = deferred<boolean>(), second = deferred<boolean>();
  changeSubmodule.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  async function add(name: string) {
    await renderAdd();
    await input("add-submodule-url", `https://example.invalid/${name}.git`);
    await input("submodule-path", `libs/${name}`);
    await act(async () => { button("Add").click(); button("Add").click(); });
  }
  await add("first");
  expect(changeSubmodule).toHaveBeenCalledOnce();
  await click("Run in background");
  expect(onClose).toHaveBeenCalledExactlyOnceWith(false);
  await renderAdd(false);
  await add("second");
  expect(changeSubmodule).toHaveBeenCalledTimes(2);
  expect(changeSubmodule.mock.calls[1][0].request.path).toBe("libs/second");
  await act(async () => first.resolve(true));
  expect(onClose).toHaveBeenCalledOnce();
  expect(button("Add").disabled).toBe(true);
  await act(async () => second.resolve(true));
  expect(onClose).toHaveBeenCalledTimes(2);
});

it("retries an update with the selected target, strategy and recursion options", async () => {
  updateSubmodules.mockResolvedValueOnce(false);
  await render({ kind: "update", paths: [moduleInfo.path], remote: true });
  await click("Update");
  expect(updateSubmodules).toHaveBeenCalledExactlyOnceWith([moduleInfo.path], {
    remote: true, recursive: true, fetch: true, strategy: "checkout",
  });
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("could not be completed");
  await chooseChoice(document.getElementById("submodule-source")!, "recorded");
  await chooseChoice(document.getElementById("submodule-strategy")!, "merge");
  await toggleCheckbox();
  await click("Update");
  expect(updateSubmodules).toHaveBeenLastCalledWith([moduleInfo.path], {
    remote: false, recursive: false, fetch: true, strategy: "merge",
  });
  expect(onClose).toHaveBeenCalledOnce();
});
