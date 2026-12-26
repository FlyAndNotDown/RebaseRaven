// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { setLanguagePreference } from "@/i18n";
import { gitApi } from "@/lib/git";
import { deferred } from "@/test/deferred";
import { button, click, dialog, field, input } from "@/test/dialog";
import type { SshKeyInfo, SshKeyList, SshKeyPreview } from "@/types/git";
import { SshKeysSettings } from "./ssh-keys-settings";
import { Dialog, DialogContent } from "./ui/dialog";
import { TooltipProvider } from "./ui/tooltip";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const key: SshKeyInfo = {
  name: "id_ed25519", algorithm: "ed25519", bits: 256, comment: "Example",
  encrypted: false, defaultIdentity: true, fingerprint: "Sample fingerprint", publicKey: "",
};
const list: SshKeyList = {
  directory: "/sample/ssh", directoryExists: true, keygenAvailable: true, keys: [key],
};
const preview: SshKeyPreview = {
  fileName: "sample", inSshFolder: false, encrypted: true, hasPublic: false,
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(open).mockResolvedValue("/example/sample");
  vi.spyOn(gitApi, "listSshKeys").mockResolvedValue(list);
  vi.spyOn(gitApi, "previewSshKey").mockResolvedValue(preview);
  vi.spyOn(gitApi, "importSshKey").mockResolvedValue({ ...key, publicKey: "example" });
  vi.spyOn(gitApi, "generateSshKey").mockResolvedValue({ ...key, name: "id_ed25519_2" });
  vi.spyOn(gitApi, "deleteSshKey").mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function show() {
  await act(async () => root.render(
    <TooltipProvider>
      <Dialog open>
        <DialogContent><SshKeysSettings email=" sample@example.invalid " /></DialogContent>
      </Dialog>
    </TooltipProvider>,
  ));
}

it("keeps public key creation exclusive until the refreshed list arrives", async () => {
  const creating = deferred<SshKeyInfo>();
  const refreshing = deferred<SshKeyList>();
  vi.mocked(gitApi.importSshKey).mockReturnValue(creating.promise);
  await show();
  vi.mocked(gitApi.listSshKeys).mockReturnValue(refreshing.promise);
  const create = button("Create public key");
  await act(async () => { create.click(); create.click(); });
  expect(gitApi.importSshKey).toHaveBeenCalledExactlyOnceWith("/sample/ssh/id_ed25519", "");
  expect(button("Remove").disabled).toBe(true);
  const updated = { ...key, publicKey: "example" };
  await act(async () => creating.resolve(updated));
  expect(button("Add existing key").disabled).toBe(true);
  await act(async () => refreshing.resolve({ ...list, keys: [updated] }));
  expect(button("Copy public key").disabled).toBe(false);
  expect(button("Remove").disabled).toBe(false);
  expect(gitApi.listSshKeys).toHaveBeenCalledTimes(2);
});

it("stops before preview when the picker returns after settings closed", async () => {
  const selection = deferred<string>();
  vi.mocked(open).mockReturnValueOnce(selection.promise);
  await show();
  await click("Add existing key");
  await act(async () => root.render(null));
  await act(async () => selection.resolve("/example/sample"));
  expect(gitApi.previewSshKey).not.toHaveBeenCalled();
  expect(gitApi.importSshKey).not.toHaveBeenCalled();
});

it("does not start an import from a preview delivered after closing", async () => {
  const read = deferred<SshKeyPreview>();
  vi.mocked(gitApi.previewSshKey).mockReturnValueOnce(read.promise);
  await show();
  await click("Add existing key");
  await act(async () => root.render(null));
  await act(async () => read.resolve({ ...preview, encrypted: false }));
  expect(gitApi.importSshKey).not.toHaveBeenCalled();
  expect(gitApi.listSshKeys).toHaveBeenCalledOnce();
});

it("never submits an import on a composing Enter key", async () => {
  await show();
  await click("Add existing key");
  expect(button("Add key").disabled).toBe(true);
  await input("ssh-import-passphrase", "example input");
  const enter = (extra: KeyboardEventInit) => act(async () => {
    field("ssh-import-passphrase").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...extra }));
  });
  await enter({ isComposing: true });
  await enter({ keyCode: 229 });
  expect(gitApi.importSshKey).not.toHaveBeenCalled();
  await enter({});
  expect(gitApi.importSshKey).toHaveBeenCalledExactlyOnceWith("/example/sample", "example input");
  expect(dialog().querySelector("#ssh-import-passphrase")).toBeNull();
});

it("offers a retry instead of acting on a stale list if reload fails after deletion", async () => {
  await show();
  await click("Remove");
  await click("Cancel");
  expect(gitApi.deleteSshKey).not.toHaveBeenCalled();
  vi.mocked(gitApi.listSshKeys).mockRejectedValueOnce(new Error("Cannot reload")).mockResolvedValue({ ...list, keys: [] });
  await click("Remove");
  await click("Remove");
  expect(gitApi.deleteSshKey).toHaveBeenCalledExactlyOnceWith(key.name);
  expect(dialog().textContent).not.toContain(key.fingerprint);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Cannot reload");
  await click("Retry");
  expect(dialog().textContent).toContain("No SSH keys in this folder.");
  expect(toast.success).toHaveBeenCalledOnce();
});

it("handles picker failure, cancellation and a key that already has a public file", async () => {
  vi.mocked(open).mockRejectedValueOnce(new Error("Picker failed")).mockResolvedValueOnce(null);
  vi.mocked(gitApi.previewSshKey).mockResolvedValueOnce({ ...preview, hasPublic: true, inSshFolder: true });
  await show();
  await click("Add existing key");
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Picker failed");
  expect(button("Add existing key").disabled).toBe(false);
  await click("Add existing key");
  expect(gitApi.previewSshKey).not.toHaveBeenCalled();
  await click("Add existing key");
  expect(gitApi.previewSshKey).toHaveBeenCalledExactlyOnceWith("/example/sample");
  expect(gitApi.importSshKey).not.toHaveBeenCalled();
  expect(gitApi.listSshKeys).toHaveBeenCalledTimes(2);
  expect(toast.success).toHaveBeenCalledOnce();
});

it("keeps the selected encrypted key available for retry on a failed public key creation", async () => {
  vi.mocked(gitApi.listSshKeys).mockResolvedValue({
    ...list, directory: "C:\\sample\\ssh\\", keys: [{ ...key, name: "work", encrypted: true }],
  });
  vi.mocked(gitApi.importSshKey).mockRejectedValueOnce(new Error("Import failed"));
  await show();
  await click("Create public key");
  await input("ssh-import-passphrase", "example");
  await click("Create public key");
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("Import failed");
  expect(button("Create public key").disabled).toBe(false);
  await input("ssh-import-passphrase", "replacement");
  await click("Create public key");
  expect(gitApi.importSshKey).toHaveBeenLastCalledWith("C:\\sample\\ssh\\work", "replacement");
  expect(gitApi.listSshKeys).toHaveBeenCalledTimes(2);
  expect(dialog().querySelector("#ssh-import-passphrase")).toBeNull();
});

it("copies only the public text, reports clipboard errors and opens the listed directory", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Unavailable"));
  vi.stubGlobal("navigator", { clipboard: { writeText }, userAgent: "browser" });
  const folder = vi.spyOn(gitApi, "openInFileManager").mockResolvedValue(undefined);
  vi.mocked(gitApi.listSshKeys).mockResolvedValue({
    ...list, keygenAvailable: false, keys: [{ ...key, algorithm: "rsa", bits: 4096, publicKey: "example public text" }],
  });
  await show();
  expect(button("Generate key").disabled).toBe(true);
  expect(dialog().textContent).toContain("RSA 4096");
  await click("Open folder");
  expect(folder).toHaveBeenCalledExactlyOnceWith(list.directory);
  await click("Copy public key");
  expect(writeText).toHaveBeenCalledExactlyOnceWith("example public text");
  expect(toast.success).toHaveBeenCalledOnce();
  await click("Copy public key");
  expect(toast.error).toHaveBeenCalledOnce();
});

it("suggests an unused name, validates matching inputs and sends the exact passphrase", async () => {
  await show();
  await click("Generate key");
  expect(field("ssh-key-name").value).toBe("id_ed25519_2");
  expect(field("ssh-key-comment").value).toBe("sample@example.invalid");
  for (const name of ["", "../example", ".hidden", "work.PUB", "work.PpK", "a".repeat(81)]) {
    await input("ssh-key-name", name);
    expect(button("Create key").disabled).toBe(true);
  }
  await input("ssh-key-name", "  sample  ");
  await input("ssh-key-passphrase", " sample input ");
  await input("ssh-key-passphrase-confirm", "different input");
  expect(button("Create key").disabled).toBe(true);
  expect(dialog().textContent).toContain("Passphrases do not match.");
  await input("ssh-key-passphrase-confirm", " sample input ");
  await click("Create key");
  expect(gitApi.generateSshKey).toHaveBeenCalledExactlyOnceWith("sample", "ed25519", "sample@example.invalid", " sample input ");
  expect(gitApi.listSshKeys).toHaveBeenCalledTimes(2);
  expect(dialog().querySelector("#ssh-key-name")).toBeNull();
});

it("suggests the first unused suffix even when earlier suggestions are all taken", async () => {
  const keys = Array.from({ length: 99 }, (_, index) => ({
    ...key, name: index ? `id_ed25519_${index + 1}` : "id_ed25519",
  }));
  vi.mocked(gitApi.listSshKeys).mockResolvedValue({ ...list, keys });
  await show();
  await click("Generate key");
  expect(field("ssh-key-name").value).toBe("id_ed25519_100");
});

it("uses platform case rules and keeps an edited name when changing the algorithm", async () => {
  vi.stubGlobal("navigator", { userAgent: "Windows" });
  vi.mocked(gitApi.listSshKeys).mockResolvedValue({
    ...list, keys: [{ ...key, name: "ID_ED25519" }, { ...key, name: "id_rsa" }],
  });
  await show();
  await click("Generate key");
  expect(field("ssh-key-name").value).toBe("id_ed25519_2");
  async function select(algorithm: string) {
    await act(async () => {
      dialog().querySelector("#ssh-key-type")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const options = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    await act(async () => options.find(item => item.textContent?.trim() === algorithm)!.click());
  }
  await select("RSA 4096");
  expect(field("ssh-key-name").value).toBe("id_rsa_2");
  await input("ssh-key-name", "example.");
  expect(button("Create key").disabled).toBe(true);
  await input("ssh-key-name", "example.ppk.backup");
  await select("Ed25519");
  expect(field("ssh-key-name").value).toBe("example.ppk.backup");
  expect(button("Create key").disabled).toBe(false);
});
