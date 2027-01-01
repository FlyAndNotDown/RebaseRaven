import { t, useTranslation } from "@/i18n";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, FolderOpenIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { SettingsRow, SettingsRows } from "@/components/settings-row";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { displayPath, pathsIgnoreCase } from "@/lib/format";
import { errorMessage, gitApi } from "@/lib/git";
import { isComposingKey } from "@/lib/shortcuts";
import type { SshKeyInfo, SshKeyList } from "@/types/git";
import { useDialogAction } from "./use-dialog-action";

type Algorithm = "ed25519" | "rsa";

type Draft = {
  algorithm: Algorithm;
  name: string;
  nameEdited: boolean;
  comment: string;
  passphrase: string;
  confirm: string;
};

type ImportDraft = {
  path: string;
  fileName: string;
  passphrase: string;
  inFolder: boolean;
};

function suggestedName(algorithm: Algorithm, keys: SshKeyInfo[]) {
  const base = algorithm === "rsa" ? "id_rsa" : "id_ed25519";
  const ignoreCase = pathsIgnoreCase();
  const used = new Set(keys.map(key => ignoreCase ? key.name.toLowerCase() : key.name));
  let name = base;
  for (let index = 2; used.has(name); index++) {
    name = `${base}_${index}`;
  }
  return name;
}

const reservedExtension = /\.(pub|ppk)$/i;

function keyFileNameOk(name: string) {
  const trimmed = name.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 80 &&
    !trimmed.startsWith(".") &&
    !reservedExtension.test(trimmed) &&
    !(pathsIgnoreCase() && trimmed.endsWith(".")) &&
    /^[A-Za-z0-9._-]+$/.test(trimmed)
  );
}

function algorithmLabel(key: SshKeyInfo) {
  if (key.algorithm === "ed25519") return "Ed25519";
  if (key.algorithm === "rsa") return key.bits ? `RSA ${key.bits}` : "RSA";
  if (key.algorithm === "ecdsa") return key.bits ? `ECDSA ${key.bits}` : "ECDSA";
  if (key.algorithm === "dsa") return "DSA";
  return null;
}

function joinSsh(directory: string, name: string) {
  const sep = directory.includes("\\") ? "\\" : "/";
  return `${directory.replace(/[\\/]+$/, "")}${sep}${name}`;
}

function keygenMissingCopy() {
  const windows = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
  return windows
    ? t("desktop.sshKeysSettings.generating_a_key_needs_ssh_keygen_it_ships")
    : t("desktop.sshKeysSettings.generating_a_key_needs_ssh_keygen_install_openssh");
}

async function readKeys() {
  try {
    return { list: await gitApi.listSshKeys(), loadError: "" };
  } catch (error) {
    return { list: null, loadError: errorMessage(error) };
  }
}

async function importKey(path: string, passphrase: string, inFolder: boolean) {
  const added = await gitApi.importSshKey(path, passphrase);
  return t(inFolder ? "common.createdPublicKey" : "common.addedNamed", { name: added.name });
}

export function SshKeysSettings({ email }: { email: string }) {
  useTranslation();
  const [{ list, loadError }, setKeys] = useState<{ list: SshKeyList | null; loadError: string }>({
    list: null, loadError: "",
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [importing, setImporting] = useState<ImportDraft | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const { blocked: busy, run } = useDialogAction<"change" | "reload">("ssh", false);

  useEffect(() => {
    let cancelled = false;
    void readKeys().then(next => { if (!cancelled) setKeys(next); });
    return () => {
      cancelled = true;
    };
  }, []);

  function retryLoad() {
    setKeys({ list: null, loadError: "" });
    return run("reload", readKeys, setKeys, error => toast.error(errorMessage(error)));
  }

  // Keep the operation exclusive through the list refresh. A failed refresh
  // must not leave a deleted key available for another action.
  function changeKeys(change: (isCurrent: () => boolean) => Promise<string | void>) {
    return run("change", async isCurrent => {
      const message = await change(isCurrent);
      if (!message || !isCurrent()) return;
      toast.success(message);
      setDraft(null);
      setImporting(null);
      setPendingRemove(null);
      return readKeys();
    }, next => { if (next) setKeys(next); }, error => toast.error(errorMessage(error)));
  }

  function openDraft(algorithm: Algorithm, keys: SshKeyInfo[]) {
    setImporting(null);
    setPendingRemove(null);
    setDraft({
      algorithm,
      name: suggestedName(algorithm, keys),
      nameEdited: false,
      comment: email.trim(),
      passphrase: "",
      confirm: "",
    });
  }

  function createKey() {
    if (!draft || !keyFileNameOk(draft.name) || draft.passphrase !== draft.confirm) return;
    return changeKeys(async () => {
      const created = await gitApi.generateSshKey(
        draft.name.trim(), draft.algorithm, draft.comment.trim(), draft.passphrase,
      );
      return t("common.createdNamed", { name: created.name });
    });
  }

  function addExisting() {
    return changeKeys(async isCurrent => {
      const picked = await openFile({ multiple: false, title: t("desktop.sshKeysSettings.private_ssh_key") });
      if (!isCurrent() || typeof picked !== "string") return;
      const preview = await gitApi.previewSshKey(picked);
      if (!isCurrent()) return;
      if (preview.inSshFolder && preview.hasPublic) {
        return t("desktop.sshKeysSettings.that_key_is_already_in_your_ssh_folder");
      }
      if (preview.encrypted && !preview.hasPublic) {
        setPendingRemove(null);
        setImporting({
          path: picked,
          fileName: preview.fileName,
          passphrase: "",
          inFolder: preview.inSshFolder,
        });
        return;
      }
      return importKey(picked, "", preview.inSshFolder);
    });
  }

  function createPublicKey(directory: string, key: SshKeyInfo) {
    const path = joinSsh(directory, key.name);
    if (key.encrypted) {
      setPendingRemove(null);
      setImporting({ path, fileName: key.name, passphrase: "", inFolder: true });
      return;
    }
    return changeKeys(() => importKey(path, "", true));
  }

  function confirmImport() {
    if (!importing?.passphrase) return;
    return changeKeys(() => importKey(importing.path, importing.passphrase, importing.inFolder));
  }

  function removeKey(name: string) {
    return changeKeys(async () => {
      await gitApi.deleteSshKey(name);
      return t("common.removedNamed", { name });
    });
  }

  async function copyPublicKey(key: SshKeyInfo) {
    try {
      await navigator.clipboard.writeText(key.publicKey);
      toast.success(t("desktop.sshKeysSettings.copied_the_public_key"));
    } catch {
      toast.error(t("desktop.sshKeysSettings.could_not_copy_to_the_clipboard"));
    }
  }

  async function showFolder() {
    if (!list?.directory) return;
    try {
      await gitApi.openInFileManager(list.directory);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("desktop.sshKeysSettings.ssh_keys")}</DialogTitle>
      </DialogHeader>
      <SettingsRows>
        <SettingsRow
          label={t("desktop.sshKeysSettings.directory")}
          hint={t("desktop.sshKeysSettings.keys_in_your_ssh_folder_git_uses_them")}
        >
          {list ? (
            <div className="flex items-center gap-2">
              <HoverTip label={displayPath(list.directory)}>
                <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                  {displayPath(list.directory)}
                </p>
              </HoverTip>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!list.directoryExists || busy}
                onClick={() => void showFolder()}
              >
                <FolderOpenIcon />
                {t("desktop.sshKeysSettings.open_folder")}</Button>
            </div>
          ) : loadError ? (
            <div className="flex items-start gap-2" role="alert">
              <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
              <p className="min-w-0 flex-1 break-words text-sm text-destructive">{loadError}</p>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void retryLoad()}>{t("common.retry")}</Button>
            </div>
          ) : (
            <Skeleton className="h-8 w-full" role="status" aria-label={t("desktop.sshKeysSettings.loading_ssh_keys")} />
          )}

          {list && !list.keygenAvailable ? (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground" role="status">
              <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
              {keygenMissingCopy()}
            </p>
          ) : null}
        </SettingsRow>
        <SettingsRow label={t("desktop.sshKeysSettings.add_key")}>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={!list?.keygenAvailable || busy}
              onClick={() => list && openDraft("ed25519", list.keys)}
            >
              {t("desktop.sshKeysSettings.generate_key")}</Button>
            <Button type="button" variant="outline" disabled={!list || busy} onClick={() => void addExisting()}>
              {t("desktop.sshKeysSettings.add_existing_key")}</Button>
          </div>

          <GenerateKeyDialog
            draft={draft}
            keys={list?.keys ?? []}
            busy={busy}
            onDraft={setDraft}
            onClose={() => setDraft(null)}
            onCreate={() => void createKey()}
          />

          {importing ? (
            <div className="grid gap-4 rounded-lg border p-4">
              <div className="grid gap-1">
                <h3 className="text-sm font-medium">{t("desktop.sshKeysSettings.passphrase_for")}{" "}{importing.fileName}</h3>
                <p className="text-xs text-muted-foreground">
                  {t("desktop.sshKeysSettings.ssh_keygen_uses_this_once_to_write_the")}</p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="ssh-import-passphrase">{t("desktop.sshKeysSettings.passphrase")}</Label>
                <Input
                  id="ssh-import-passphrase"
                  type="password"
                  autoComplete="current-password"
                  value={importing.passphrase}
                  disabled={busy}
                  onChange={(event) =>
                    setImporting((current) =>
                      current ? { ...current, passphrase: event.target.value } : current,
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !isComposingKey(event.nativeEvent)) {
                      event.preventDefault();
                      void confirmImport();
                    }
                  }}
                />
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  disabled={busy || importing.passphrase.length === 0}
                  onClick={() => void confirmImport()}
                >
                  {importing.inFolder ? t("desktop.sshKeysSettings.create_public_key") : t("desktop.sshKeysSettings.add_key")}
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setImporting(null)}>
                  {t("common.cancel")}</Button>
              </div>
            </div>
          ) : null}
        </SettingsRow>
        {!loadError && (
          <SettingsRow label={t("desktop.sshKeysSettings.savedKeys")}>
            {!list && !loadError ? (
              <div data-loading-placeholder="" className="divide-y rounded-lg border" role="status" aria-label={t("desktop.sshKeysSettings.loading_ssh_keys")}>
                {Array.from({ length: 2 }, (_, index) => (
                  <div key={index} className="grid gap-2 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <Skeleton className="h-3 w-1/3" />
                      <Skeleton className="h-4 w-14 rounded-full" />
                    </div>
                    <Skeleton className="h-3 w-4/5" />
                  </div>
                ))}
              </div>
            ) : null}

            {list && list.keys.length === 0 ? (
              <p className="rounded-lg border px-3 py-8 text-center text-sm text-muted-foreground">
                {list.directoryExists
                  ? t("desktop.sshKeysSettings.no_ssh_keys_in_this_folder")
                  : t("desktop.sshKeysSettings.your_ssh_folder_will_be_created_when_you")}
              </p>
            ) : null}

            {list && list.keys.length > 0 ? (
              <ul className="min-w-0 divide-y rounded-lg border">
                {list.keys.map((key) => {
                  const label = algorithmLabel(key);
                  return (
                    <li key={key.name} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 p-3">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <HoverTip label={key.name}>
                          <span className="min-w-0 truncate font-mono text-xs">{key.name}</span>
                        </HoverTip>
                        <span className="min-w-2 flex-1" />
                        {label ? <Badge variant="outline">{label}</Badge> : null}
                        {key.defaultIdentity ? (
                          <HoverTip label={t("desktop.sshKeysSettings.openssh_tries_this_file_name_on_its_own")}>
                            <Badge variant="secondary">{t("desktop.sshKeysSettings.default")}</Badge>
                          </HoverTip>
                        ) : null}
                        {key.encrypted ? <Badge variant="secondary">{t("desktop.sshKeysSettings.passphrase")}</Badge> : null}
                      </div>
                      {key.comment ? (
                        <p className="text-xs break-all text-muted-foreground">{key.comment}</p>
                      ) : null}
                      {key.fingerprint ? (
                        <HoverTip label={key.fingerprint}>
                          <p className="font-mono text-[11px] break-all text-muted-foreground select-text">
                            {key.fingerprint}
                          </p>
                        </HoverTip>
                      ) : null}
                      {pendingRemove === key.name ? (
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span className="text-xs text-muted-foreground">
                            {t("desktop.sshKeysSettings.remove_this_key_and_its_public_key_from")}</span>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => void removeKey(key.name)}
                          >
                            {t("desktop.sshKeysSettings.remove")}</Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setPendingRemove(null)}
                          >
                            {t("common.cancel")}</Button>
                        </div>
                      ) : (
                        <div className="mt-1 flex flex-wrap gap-2">
                          {key.publicKey ? (
                            <Button type="button" size="sm" variant="outline" onClick={() => void copyPublicKey(key)}>
                              {t("desktop.sshKeysSettings.copy_public_key")}</Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy || !list.keygenAvailable}
                              onClick={() => void createPublicKey(list.directory, key)}
                            >
                              {t("desktop.sshKeysSettings.create_public_key")}</Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setPendingRemove(key.name)}
                          >
                            {t("desktop.sshKeysSettings.remove")}</Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </SettingsRow>
        )}
      </SettingsRows>
    </>
  );
}

function GenerateKeyDialog({
  draft,
  keys,
  busy,
  onDraft,
  onClose,
  onCreate,
}: {
  draft: Draft | null;
  keys: SshKeyInfo[];
  busy: boolean;
  onDraft: Dispatch<SetStateAction<Draft | null>>;
  onClose: () => void;
  onCreate: () => void;
}) {
  useTranslation();
  const nameInvalid = draft !== null && draft.name.trim() !== "" && !keyFileNameOk(draft.name);
  const passphraseMismatch = draft !== null && draft.passphrase !== draft.confirm;

  function selectAlgorithm(algorithm: Algorithm) {
    onDraft((current) =>
      current
        ? {
            ...current,
            algorithm,
            name: current.nameEdited ? current.name : suggestedName(algorithm, keys),
          }
        : current,
    );
  }

  return (
    <Dialog
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        overlayClassName="bg-black/40! supports-backdrop-filter:backdrop-blur-md!"
      >
        {draft ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !keyFileNameOk(draft.name) || draft.passphrase !== draft.confirm) return;
              onCreate();
            }}
          >
            <DialogHeader>
              <DialogTitle>{t("desktop.sshKeysSettings.generate_key")}</DialogTitle>
              <DialogDescription>{t("desktop.sshKeysSettings.creates_an_openssh_key_in_your_ssh_folder")}</DialogDescription>
            </DialogHeader>
            <SettingsRows>
              <SettingsRow
                htmlFor="ssh-key-type"
                label={t("desktop.sshKeysSettings.key_type")}
                hint={draft.algorithm === "ed25519"
                  ? t("desktop.sshKeysSettings.ed25519_is_the_type_git_hosts_expect_for")
                  : t("desktop.sshKeysSettings.rsa_4096_remains_the_type_some_older_hosts")}
              >
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      id="ssh-key-type"
                      type="button"
                      variant="outline"
                      className="w-full justify-between font-normal"
                      disabled={busy}
                    >
                      <span>{draft.algorithm === "rsa" ? t("desktop.sshKeysSettings.rsa_4096") : t("desktop.sshKeysSettings.ed25519")}</span>
                      <ChevronDownIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
                    <DropdownMenuItem onClick={() => selectAlgorithm("ed25519")}>
                      <span className="min-w-4">
                        {draft.algorithm === "ed25519" ? <CheckIcon className="size-3.5" /> : null}
                      </span>
                      {t("desktop.sshKeysSettings.ed25519")}</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => selectAlgorithm("rsa")}>
                      <span className="min-w-4">
                        {draft.algorithm === "rsa" ? <CheckIcon className="size-3.5" /> : null}
                      </span>
                      {t("desktop.sshKeysSettings.rsa_4096")}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </SettingsRow>
              <SettingsRow
                htmlFor="ssh-key-name"
                label={t("desktop.sshKeysSettings.file_name")}
                hint={t("desktop.sshKeysSettings.openssh_tries_id_ed25519_id_ecdsa_and_id")}
              >
                <Input
                  id="ssh-key-name"
                  value={draft.name}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  disabled={busy}
                  onChange={(event) =>
                    onDraft((current) =>
                      current ? { ...current, name: event.target.value, nameEdited: true } : current,
                    )
                  }
                />
                {nameInvalid ? (
                  <p className="text-xs text-destructive">
                    {reservedExtension.test(draft.name.trim())
                      ? t("desktop.sshKeysSettings.reservedExtension")
                      : t("desktop.sshKeysSettings.use_letters_numbers_dots_hyphens_and_underscores")}
                  </p>
                ) : null}
              </SettingsRow>
              <SettingsRow htmlFor="ssh-key-comment" label={t("desktop.sshKeysSettings.comment")}>
                <Input
                  id="ssh-key-comment"
                  value={draft.comment}
                  placeholder="you@example.com"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                  onChange={(event) =>
                    onDraft((current) => (current ? { ...current, comment: event.target.value } : current))
                  }
                />
              </SettingsRow>
              <SettingsRow htmlFor="ssh-key-passphrase" label={t("desktop.sshKeysSettings.passphrase")}>
                <Input
                  id="ssh-key-passphrase"
                  type="password"
                  autoComplete="off"
                  value={draft.passphrase}
                  disabled={busy}
                  onChange={(event) =>
                    onDraft((current) => (current ? { ...current, passphrase: event.target.value } : current))
                  }
                />
                <p className="text-xs text-muted-foreground">
                  {t("desktop.sshKeysSettings.leave_this_empty_to_use_the_key_without")}</p>
              </SettingsRow>
              <SettingsRow htmlFor="ssh-key-passphrase-confirm" label={t("desktop.sshKeysSettings.confirm_passphrase")}>
                <Input
                  id="ssh-key-passphrase-confirm"
                  type="password"
                  autoComplete="off"
                  value={draft.confirm}
                  disabled={busy}
                  onChange={(event) =>
                    onDraft((current) => (current ? { ...current, confirm: event.target.value } : current))
                  }
                />
                {passphraseMismatch && draft.confirm.length > 0 ? (
                  <p className="text-xs text-destructive">{t("desktop.sshKeysSettings.passphrases_do_not_match")}</p>
                ) : null}
              </SettingsRow>
            </SettingsRows>
            <DialogFooter className="mt-4">
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                {t("common.cancel")}</Button>
              <Button type="submit" disabled={busy || !keyFileNameOk(draft.name) || passphraseMismatch}>
                {t("desktop.sshKeysSettings.create_key")}</Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
