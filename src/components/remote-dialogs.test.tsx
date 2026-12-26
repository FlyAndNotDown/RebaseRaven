// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field, input } from "@/test/dialog";
import { AddRemoteDialog } from "./add-remote-dialog";
import { EditRemoteDialog } from "./branch-management-dialogs";

const repoPath = "/sample/project";
const remote = { name: "origin", url: "https://git.example.invalid/team/project.git", pushUrl: null };
const url = "https://git.example.invalid/team/next.git";
const onOpenChange = vi.fn();
const save = vi.fn<(name: string, url: string) => Promise<boolean>>();
let root: Root;

async function show(mode: "edit" | "add", open = true, existingNames: string[] = []) {
  const props = { repoPath, onOpenChange };
  await act(async () => root.render(mode === "add"
    ? <AddRemoteDialog {...props} open={open} existingNames={existingNames} onAdd={save} />
    : open ? <EditRemoteDialog {...props} remote={remote} onSave={save} /> : null,
  ));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLanguagePreference("en");
  vi.spyOn(gitApi, "probeRemoteUrl").mockResolvedValue({ heads: 1 });
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe.each(["add", "edit"] as const)("%s remote", mode => {
  const id = `${mode}-remote-url`;
  const submit = mode === "add" ? "Add" : "Save";

  it("probes the trimmed URL, clears a stale error on edits and allows retry", async () => {
    vi.mocked(gitApi.probeRemoteUrl).mockRejectedValueOnce(new Error("Unreachable"));
    await show(mode);
    expect(button(submit).disabled).toBe(true);
    await input(id, "  " + url + "  ");
    await click("Test connection");
    expect(gitApi.probeRemoteUrl).toHaveBeenCalledExactlyOnceWith(repoPath, url, expect.any(AbortSignal));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Unreachable");
    await input(id, url);
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    await click("Test connection");
    expect(dialog().querySelector('[role="status"]')?.textContent).toBe("Reachable · 1 head");
    await input(id, url + "/new");
    expect(dialog().querySelector('[role="status"]')).toBeNull();
    expect(button(submit).disabled).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("cancels a single pending probe on close and isolates the next dialog", async () => {
    const pending = deferred<{ heads: number }>();
    vi.mocked(gitApi.probeRemoteUrl).mockReturnValueOnce(pending.promise);
    await show(mode);
    await input(id, url);
    await act(async () => {
      const test = button("Test connection");
      test.click();
      test.click();
      field(id).form!.requestSubmit();
    });
    expect(gitApi.probeRemoteUrl).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(button(submit).disabled).toBe(true);
    expect(field(id).disabled).toBe(true);
    const signal = vi.mocked(gitApi.probeRemoteUrl).mock.calls[0][2];
    await click("Cancel");
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    await show(mode, false);
    expect(signal.aborted).toBe(true);
    await show(mode);
    await input(id, url);
    await click("Test connection");
    await act(async () => pending.reject(new Error("Obsolete failure")));
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    expect(dialog().querySelector('[role="status"]')?.textContent).toBe("Reachable · 1 head");
  });

  it("accepts a single save and prevents probing before the next render", async () => {
    const pending = deferred<boolean>();
    save.mockReturnValueOnce(pending.promise);
    await show(mode);
    await input(id, " " + url + " ");
    await act(async () => {
      const form = field(id).form!;
      form.requestSubmit();
      form.requestSubmit();
      button("Test connection").click();
      if (mode === "edit") button("Cancel").click();
    });
    expect(save).toHaveBeenCalledExactlyOnceWith("origin", url);
    expect(gitApi.probeRemoteUrl).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(button(mode === "edit" ? "Saving…" : submit).disabled).toBe(true);
    await act(async () => pending.resolve(true));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("does not let a completed write dismiss a reopened dialog", async () => {
    const pending = deferred<boolean>();
    save.mockReturnValueOnce(pending.promise);
    await show(mode);
    await input(id, url);
    await click(submit);
    if (mode === "add") {
      await click("Cancel");
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
      onOpenChange.mockClear();
    }
    await show(mode, false);
    await show(mode);
    await input(id, url + "/next");
    await act(async () => pending.resolve(true));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(field(id).value).toBe(url + "/next");
    expect(button(submit).disabled).toBe(false);
  });
});

it("requires a distinct remote name and resets the draft on reopen", async () => {
  await show("add", true, ["ORIGIN"]);
  expect(field("add-remote-name").value).toBe("");
  await input("add-remote-name", " origin ");
  await input("add-remote-url", url);
  expect(button("Add").disabled).toBe(true);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("already exists");
  await show("add", false);
  await show("add");
  expect(field("add-remote-name").value).toBe("origin");
  expect(field("add-remote-url").value).toBe("");
});
