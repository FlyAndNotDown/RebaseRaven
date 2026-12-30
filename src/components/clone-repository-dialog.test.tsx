// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { setLanguagePreference } from "@/i18n";
import { activityApi } from "@/lib/activity";
import { gitApi } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { ActivityProvider } from "@/state/activity-context";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field, input } from "@/test/dialog";
import type { P4CheckedConnection } from "@/types/p4";
import { TooltipProvider } from "./ui/tooltip";
import { CloneRepositoryDialog } from "./clone-repository-dialog";

const { browse, openPath } = vi.hoisted(() => ({ browse: vi.fn(), openPath: vi.fn() }));
const workspace = vi.hoisted(() => ({
  prefs: { p4Port: "example.invalid:1666", p4User: "example", p4Charset: "utf8" },
  updatePrefs: vi.fn(),
  beginActivity: vi.fn(),
  endActivity: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: browse }));
vi.mock("@/state/git-context", () => ({
  useGitPick: () => workspace,
}));
vi.mock("@/state/workspace-navigation", () => ({ useWorkspaceNavigation: () => ({ openPath }) }));
vi.mock("@/state/native-events", () => ({ subscribeNativeEvent: () => () => {} }));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

let root: Root;
const onOpenChange = vi.fn();
const release = vi.fn();
const source = "https://git.example.invalid/team/project.git";

async function show(open = true) {
  await act(async () => root.render(
    <ActivityProvider initialOwner="welcome">
      <TooltipProvider>
        <CloneRepositoryDialog open={open} onOpenChange={onOpenChange} />
      </TooltipProvider>
    </ActivityProvider>,
  ));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  browse.mockResolvedValue("/sample/work");
  vi.spyOn(activityApi, "reserve").mockResolvedValue({ close: release });
  vi.spyOn(activityApi, "cancel").mockResolvedValue(true);
  vi.spyOn(gitApi, "cloneRepository").mockResolvedValue("/sample/work/project");
  root = createRoot(document.createElement("div"));
  await show();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("Git clone", () => {
  it("holds clone submission until the replacement folder is chosen", async () => {
    await input("clone-url", source);
    await click("Browse");
    const choice = deferred<string>();
    browse.mockReturnValueOnce(choice.promise);
    await act(async () => {
      button("Browse").click();
      button("Clone").click();
    });
    expect(gitApi.cloneRepository).not.toHaveBeenCalled();
    expect(button("Clone").disabled).toBe(true);
    await act(async () => choice.resolve("/sample/selected"));
    await click("Clone");
    expect(gitApi.cloneRepository).toHaveBeenCalledExactlyOnceWith(source, "/sample/selected/project", expect.any(String));
  });

  it("reports picker failures, allows retry and ignores a picker closed with its form", async () => {
    browse.mockRejectedValueOnce(new Error("Folder picker unavailable"));
    await click("Browse");
    expect(toast.error).toHaveBeenCalledWith("Folder picker unavailable");
    const choice = deferred<string>();
    browse.mockReturnValueOnce(choice.promise);
    await click("Browse");
    await click("Browse");
    expect(browse).toHaveBeenCalledTimes(2);
    await show(false);
    await show();
    await click("Browse");
    await act(async () => choice.reject(new Error("Closed")));
    expect(toast.error).toHaveBeenCalledOnce();
    expect(field("clone-parent").value).toBe("/sample/work");
  });

  it.each([
    ["git@example.invalid:project.git", "project"],
    ["ssh://git@example.invalid:2222/team/Example.GIT/", "Example"],
    ["D:\\sources\\project.git", "project"],
    [source + "?ref=main#summary", "project"],
    ["/sample/notes#archive.git", "notes#archive"],
  ])("suggests a folder for %s until the name is edited", async (url, expected) => {
    await input("clone-url", url);
    expect(field("clone-folder").value).toBe(expected);
    await input("clone-folder", "my copy");
    await input("clone-url", source);
    expect(field("clone-folder").value).toBe("my copy");
  });

  it("requires a valid folder, preserves a cancelled selection and resets on reopen", async () => {
    await input("clone-url", source);
    expect(button("Clone").disabled).toBe(true);
    await click("Browse");
    browse.mockResolvedValueOnce(null);
    await click("Browse");
    expect(field("clone-parent").value).toBe("/sample/work");
    for (const name of [" ", ".", "..", "../sibling", "drive:part", "a\\b"]) {
      await input("clone-folder", name);
      expect(button("Clone").disabled).toBe(true);
    }
    expect(dialog().textContent).toContain("Folder name cannot include");
    await click("Cancel");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await show(false);
    await show();
    for (const id of ["clone-url", "clone-parent", "clone-folder"]) expect(field(id).value).toBe("");
  });

  it.each([
    ["/sample/work\\", "/sample/work\\/project"],
    ["D:\\sample\\", "D:\\sample\\project"],
  ])("previews and submits the same destination under %s exactly once", async (parent, dest) => {
    browse.mockResolvedValueOnce(parent);
    const pending = deferred<string>();
    const opening = deferred<void>();
    vi.mocked(gitApi.cloneRepository).mockReturnValueOnce(pending.promise);
    openPath.mockReturnValueOnce(opening.promise);
    await input("clone-url", " " + source + " ");
    await click("Browse");
    expect(dialog().textContent).toContain(dest);
    const submit = button("Clone");
    await act(async () => { submit.click(); submit.click(); });
    expect(gitApi.cloneRepository).toHaveBeenCalledExactlyOnceWith(source, dest, expect.any(String));
    expect(button("Perforce").disabled).toBe(true);
    expect(field("clone-url").disabled).toBe(true);
    expect(dialog().querySelector('[role="progressbar"]')).not.toBeNull();
    await act(async () => pending.resolve("/resolved/project"));
    expect(release).toHaveBeenCalledOnce();
    expect(openPath).toHaveBeenCalledExactlyOnceWith("/resolved/project", "git");
    expect(button("Cancel clone").disabled).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => opening.resolve());
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps authentication details out of progress while passing the original address to Git", async () => {
    const url = "https://example@host.invalid/team/demo.git?ref=draft#local";
    const pending = deferred<string>();
    vi.mocked(gitApi.cloneRepository).mockReturnValueOnce(pending.promise);
    await input("clone-url", url);
    await input("clone-folder", "demo");
    await click("Browse");
    await click("Clone");
    expect(gitApi.cloneRepository).toHaveBeenCalledWith(url, "/sample/work/demo", expect.any(String));
    const detail = dialog().textContent;
    await act(async () => pending.resolve("/sample/work/demo"));
    expect(detail).toContain("https://host.invalid/team/demo.git");
    expect(detail).not.toMatch(/example@|draft|#local/);
  });

  it("allows retrying a rejected cancellation and suppresses duplicate requests", async () => {
    const pending = deferred<string>();
    const request = deferred<boolean>();
    vi.mocked(gitApi.cloneRepository).mockReturnValueOnce(pending.promise);
    vi.mocked(activityApi.cancel).mockReturnValueOnce(request.promise).mockRejectedValueOnce(new Error("Busy"));
    await input("clone-url", source);
    await click("Browse");
    await click("Clone");
    const id = vi.mocked(activityApi.reserve).mock.calls[0][0];
    const cancel = button("Cancel clone");
    await act(async () => { cancel.click(); cancel.click(); });
    expect(activityApi.cancel).toHaveBeenCalledExactlyOnceWith(id);
    expect(button("Cancelling…").disabled).toBe(true);
    await act(async () => request.resolve(false));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("not available");
    await click("Cancel clone");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Could not cancel");
    await click("Cancel clone");
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    await act(async () => pending.reject({ code: "cancelled" }));
    expect(toast.info).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(openPath).not.toHaveBeenCalled();
    expect(field("clone-url").value).toBe(source);
    expect(button("Clone").disabled).toBe(false);
    await click("Clone");
    expect(openPath).toHaveBeenCalledExactlyOnceWith("/sample/work/project", "git");
  });

  it("ignores a late cancellation result after a failed clone has been retried", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const cancel = deferred<boolean>();
    vi.mocked(gitApi.cloneRepository).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.mocked(activityApi.cancel).mockReturnValueOnce(cancel.promise);
    await input("clone-url", source);
    await click("Browse");
    await click("Clone");
    await click("Cancel clone");
    await act(async () => first.reject(new Error("Unavailable")));
    expect(toast.error).toHaveBeenCalledWith("Unavailable");
    expect(dialog().textContent).toContain("Clone did not complete");
    await click("Clone");
    await act(async () => cancel.reject(new Error("Already finished")));
    expect(button("Cancel clone").disabled).toBe(false);
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    expect(dialog().textContent).not.toContain("Clone did not complete");
    await act(async () => second.resolve("/sample/work/project"));
    expect(release).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("Perforce workspaces", () => {
  const connection = {
    server: "sample",
    clients: [{ name: "project", root: "/sample/project", stream: "", description: "" }],
  };
  const auth = { port: "example.invalid:1666", user: "example", charset: "utf8", password: "" };

  beforeEach(async () => {
    workspace.updatePrefs.mockResolvedValue(undefined);
    workspace.beginActivity.mockReturnValue("opening");
    vi.spyOn(p4Api, "checkConnection").mockResolvedValue(connection);
    vi.spyOn(p4Api, "prepareClient").mockResolvedValue("/sample/project");
    vi.spyOn(p4Api, "listStreams").mockResolvedValue([{ path: "//sample/main", kind: "mainline" }]);
    await click("Perforce");
  });

  async function chooseClient(name: string) {
    await click("Check connection");
    const trigger = button("Select a client");
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(item => item.textContent?.startsWith(name));
    expect(option).toBeDefined();
    await act(async () => option!.click());
  }

  it("only saves the current connection and clears the client when credentials change", async () => {
    const first = deferred<P4CheckedConnection>();
    vi.mocked(p4Api.checkConnection).mockReturnValueOnce(first.promise);
    await click("Check connection");
    expect(field("p4-user").disabled).toBe(true);
    await click("Git");
    await click("Perforce");
    await input("p4-user", " next ");
    await chooseClient("project");
    expect(button("Open").disabled).toBe(false);
    await act(async () => first.resolve(connection));
    expect(workspace.updatePrefs).toHaveBeenCalledExactlyOnceWith({ ...workspace.prefs, p4User: "next" });
    await input("p4-password", "sample");
    expect(button("Open").disabled).toBe(true);
    expect(button("Check the connection first").disabled).toBe(true);
  });

  it("saves only on request and reuses the new ticket for client discovery", async () => {
    const port = "ssl:server.example.com:1666";
    const remember = vi.spyOn(p4Api, "rememberLogin").mockResolvedValue(true);
    await input("p4-port", port);
    await input("p4-password", "sample");
    const box = dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    await act(async () => box.click());
    await input("p4-user", "another");
    expect(field("p4-password").value).toBe("");
    expect(box.getAttribute("aria-checked")).toBe("false");
    await input("p4-password", "new value");
    await act(async () => box.click());
    await chooseClient("project");
    const next = { ...auth, port, user: "another" };
    expect(remember).toHaveBeenCalledExactlyOnceWith({ ...next, password: "new value" });
    expect(p4Api.checkConnection).toHaveBeenCalledExactlyOnceWith(next);
    expect(field("p4-password").value).toBe("");
    await click("Open");
    expect(p4Api.prepareClient).toHaveBeenCalledExactlyOnceWith(next, "project");
  });

  it("allows retrying a failed login and still opens when preferences cannot be saved", async () => {
    vi.mocked(p4Api.checkConnection).mockRejectedValueOnce({ code: "p4LoginRequired" });
    workspace.updatePrefs.mockRejectedValueOnce(new Error("Read only"));
    await click("Check connection");
    expect(toast.error).toHaveBeenCalledWith("Enter the password for this user and try again.");
    expect(button("Open").disabled).toBe(true);
    await input("p4-password", " sample ");
    await chooseClient("project");
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Read only"));
    expect(workspace.updatePrefs).toHaveBeenCalledExactlyOnceWith(workspace.prefs);
    await click("Open");
    expect(p4Api.checkConnection).toHaveBeenLastCalledWith({ ...auth, password: " sample " });
    expect(field("p4-password").value).toBe("");
    expect(p4Api.prepareClient).toHaveBeenCalledExactlyOnceWith(auth, "project");
    expect(openPath).toHaveBeenCalledExactlyOnceWith("/sample/project", "perforce");
    expect(workspace.endActivity).toHaveBeenCalledExactlyOnceWith("opening");
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("waits for the folder picker before creating a client and keeps the draft on cancellation", async () => {
    const choice = deferred<null>();
    browse.mockReturnValueOnce(choice.promise);
    const create = vi.spyOn(p4Api, "createWorkspace").mockRejectedValue(new Error("Unavailable"));
    await chooseClient("Create");
    await input("new-p4-root", "/sample/project");
    await input("new-p4-client", "workspace");
    await act(async () => dialog().querySelector('[title="//sample/main"]')!.closest("button")!.click());
    expect(button("Create").disabled).toBe(false);
    await act(async () => { button("Browse").click(); button("Create").click(); });
    expect(create).not.toHaveBeenCalled();
    expect(button("Create").disabled).toBe(true);
    await act(async () => choice.resolve(null));
    expect(field("new-p4-root").value).toBe("/sample/project");
    expect(button("Create").disabled).toBe(false);
  });

  it("rejects names that the workspace command cannot accept", async () => {
    await chooseClient("Create");
    await input("new-p4-root", "/sample/project");
    await act(async () => dialog().querySelector('[title="//sample/main"]')!.closest("button")!.click());
    for (const name of ["client", "client.name-2", "a".repeat(128)]) {
      await input("new-p4-client", name);
      expect(button("Create").disabled).toBe(false);
    }
    for (const name of [".hidden", "two words", "bad#name", "a".repeat(129)]) {
      await input("new-p4-client", name);
      expect(button("Create").disabled).toBe(true);
    }
  });

  it("creates a mapped workspace from a depot folder containing spaces after a listing retry", async () => {
    const depotPath = "//sample/shared files";
    vi.spyOn(p4Api, "listDepotDirs")
      .mockResolvedValueOnce([{ path: "//sample", dir: true }])
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce([{ path: depotPath, dir: true }])
      .mockResolvedValueOnce([]);
    const create = vi.spyOn(p4Api, "createWorkspace").mockResolvedValue({
      server: "sample", port: auth.port, user: auth.user, charset: auth.charset,
      root: "/sample/work", client: "workspace", stream: null,
    });
    await chooseClient("Create");
    await input("new-p4-client", "workspace");
    await click("Browse");
    await act(async () => dialog().querySelectorAll<HTMLInputElement>('[type="radio"]')[1].click());
    await click("Choose depot path");
    expect(button("Use this path").disabled).toBe(true);
    await click("//sample");
    expect(button("Use this path").disabled).toBe(true);
    await click("Retry");
    await click(depotPath);
    await click("Use this path");
    expect(button("Create").disabled).toBe(false);
    await click("Create");
    expect(create).toHaveBeenCalledExactlyOnceWith({
      ...auth, client: "workspace", root: "/sample/work", stream: "", depotPath,
    }, "opening");
    expect(openPath).toHaveBeenCalledExactlyOnceWith("/sample/work", "perforce");
    expect(workspace.endActivity).toHaveBeenCalledExactlyOnceWith("opening");
  });
});
