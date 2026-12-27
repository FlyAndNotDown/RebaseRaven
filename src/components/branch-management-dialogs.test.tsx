// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field, input } from "@/test/dialog";
import { chooseChoice } from "@/test/choose-choice";
import { fillText } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import type { BranchInfo, RemotePushSettings } from "@/types/git";
import {
  BranchUpstreamDialog,
  RemotePushUrlsDialog,
  RenameBranchDialog,
  RenameRemoteDialog,
} from "./branch-management-dialogs";
import { TooltipProvider } from "./ui/tooltip";

const close = vi.fn();
const saveUrls = vi.fn<(name: string, urls: string[], fingerprint: string) => Promise<boolean>>();
const settings: RemotePushSettings = {
  urls: ["https://example.invalid/push.git"],
  fallbackUrls: ["https://example.invalid/fetch.git"],
  inherited: false,
  fingerprint: "first",
};
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  vi.spyOn(gitApi, "remotePushSettings").mockResolvedValue(settings);
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function showUrls(name = "origin") {
  await act(async () => root.render(
    <TooltipProvider>
      <RemotePushUrlsDialog repoPath="/project" name={name} onSave={saveUrls} onOpenChange={close} />
    </TooltipProvider>,
  ));
}

const list = () => dialog().querySelector("textarea")!;

it("does not submit an old draft while the next remote's settings are loading", async () => {
  await showUrls();
  await fillText(list(), "https://example.invalid/edit.git");
  const read = deferred<RemotePushSettings>();
  vi.mocked(gitApi.remotePushSettings).mockReturnValueOnce(read.promise);
  await showUrls("fork");
  expect(button("Save").disabled).toBe(true);
  expect(list()).toBeNull();
  await act(async () => dialog().querySelector("form")!.requestSubmit());
  expect(saveUrls).not.toHaveBeenCalled();
  await act(async () => read.resolve({ ...settings, urls: [], fingerprint: "second" }));
  expect(list().value).toBe("");
  expect(dialog().textContent).toContain(settings.fallbackUrls[0]);
});

it("allows a failed read with no diagnostic message to be retried", async () => {
  vi.mocked(gitApi.remotePushSettings).mockRejectedValueOnce(new Error(""));
  await showUrls();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBeTruthy();
  await click("Reload configuration");
  expect(list().value).toBe(settings.urls[0]);
  expect(button("Save").disabled).toBe(true);
});

it("saves the ordered list only once and discards the old fingerprint on reload", async () => {
  const pending = deferred<boolean>();
  saveUrls.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(true);
  const mirror = "https://example.invalid/mirror.git";
  vi.mocked(gitApi.remotePushSettings).mockResolvedValueOnce(settings)
    .mockResolvedValueOnce({ ...settings, urls: [mirror], fingerprint: "second" });
  await showUrls();
  await fillText(list(), settings.urls[0] + "\n\n");
  expect(button("Save").disabled).toBe(true);
  await fillText(list(), [mirror, "", settings.urls[0], mirror].join("\n"));
  await act(async () => {
    list().form!.requestSubmit();
    list().form!.requestSubmit();
    button("Cancel").click();
  });
  expect(saveUrls).toHaveBeenCalledExactlyOnceWith("origin", [mirror, settings.urls[0], mirror], "first");
  expect(list().disabled).toBe(true);
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => pending.resolve(false));
  expect(close).not.toHaveBeenCalled();
  expect(dialog().querySelector('[role="alert"]')).toBeTruthy();
  await click("Reload configuration");
  expect(list().value).toBe(mirror);
  expect(button("Save").disabled).toBe(true);
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await fillText(list(), "");
  expect(dialog().textContent).toContain(settings.fallbackUrls[0]);
  await click("Save");
  expect(saveUrls).toHaveBeenLastCalledWith("origin", [], "second");
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});

it("keeps inherited URLs read-only even if the form is submitted directly", async () => {
  vi.mocked(gitApi.remotePushSettings).mockResolvedValueOnce({ ...settings, inherited: true, urls: [""] });
  await showUrls();
  expect(list().readOnly).toBe(true);
  expect(button("Save").disabled).toBe(true);
  await act(async () => list().form!.requestSubmit());
  expect(saveUrls).not.toHaveBeenCalled();
});

it("can clear an explicit empty push setting and return to the fetch URLs", async () => {
  vi.mocked(gitApi.remotePushSettings).mockResolvedValueOnce({ ...settings, urls: [""] });
  saveUrls.mockResolvedValueOnce(true);
  await showUrls();
  expect(list().value).toBe("");
  expect(dialog().textContent).toContain(settings.fallbackUrls[0]);
  await click("Save");
  expect(saveUrls).toHaveBeenCalledExactlyOnceWith("origin", [], "first");
});

const branch: BranchInfo = {
  name: "topic", fullRef: "refs/heads/topic", isHead: false, isRemote: false, upstream: "origin/missing",
};

it.each(["branch", "remote"])("blocks duplicate %s names, then retries with the trimmed new name", async kind => {
  const onRename = vi.fn().mockRejectedValueOnce(new Error("Failed")).mockResolvedValueOnce(true);
  const props = { existingNames: ["topic", "main"], onOpenChange: close, onRename };
  await act(async () => root.render(kind === "branch"
    ? <RenameBranchDialog {...props} branch={branch} />
    : <RenameRemoteDialog {...props} name="topic" />,
  ));
  const id = "rename-git-item-name";
  const submit = kind === "branch" ? "Rename branch" : "Rename";
  expect(button(submit).disabled).toBe(true);
  await input(id, " main ");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("main");
  await act(async () => field(id).form!.requestSubmit());
  expect(onRename).not.toHaveBeenCalled();
  await input(id, " release ");
  await click(submit);
  expect(onRename).toHaveBeenCalledExactlyOnceWith("topic", "release");
  expect(close).not.toHaveBeenCalled();
  expect(dialog().querySelector('[role="alert"]')).toBeTruthy();
  await input(id, "stable");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await click(submit);
  expect(onRename).toHaveBeenLastCalledWith("topic", "stable");
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});

it("lists a missing upstream without saving it and allows explicitly clearing it", async () => {
  const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const name = "team/core/review";
  const remote = { ...branch, name, fullRef: "refs/remotes/" + name, isRemote: true, upstream: null };
  await act(async () => root.render(
    <BranchUpstreamDialog branch={branch} remoteBranches={[remote]} onSave={onSave} onOpenChange={close} />,
  ));
  const choice = dialog().querySelector<HTMLElement>("#branch-upstream")!;
  expect(choice.textContent).toContain("origin/missing (not fetched)");
  expect(button("Save").disabled).toBe(true);
  await chooseChoice(choice, name);
  await click("Save");
  expect(onSave).toHaveBeenCalledExactlyOnceWith("topic", name);
  expect(dialog().querySelector('[role="alert"]')).toBeTruthy();
  await chooseChoice(choice, "");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await click("Save");
  expect(onSave).toHaveBeenLastCalledWith("topic", null);
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
});
