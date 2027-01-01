import { useTranslation } from "@/i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useP4Pick } from "@/state/p4-context";
import { PathLabel } from "@/components/path-label";
import { useDialogSave } from "@/components/use-dialog-save";
import { P4_CHARSETS } from "@/lib/prefs";
import type { P4Auth, P4Connection } from "@/types/p4";
import { P4RememberLogin } from "./p4-remember-login";

const charsets = ["", ...P4_CHARSETS];
type ConnectionEdit = P4Auth & { client: string };

export function P4ConnectionDialog({ connection }: { connection: P4Connection }) {
  const { connectionOpen, setConnectionOpen, saveConnection, busy } =
    useP4Pick(["connectionOpen", "setConnectionOpen", "saveConnection", "busy"]);
  const { busy: saving, save, dismiss } = useDialogSave(() => setConnectionOpen(false), connectionOpen ? connection : null);
  const cancelCaret = useRef<(() => void) | null>(null);

  useLayoutEffect(() => () => {
    cancelCaret.current?.();
    cancelCaret.current = null;
  }, [connectionOpen]);

  function submit(edit: ConnectionEdit, remember: boolean) {
    if (busy) return;
    save(async () => {
      await saveConnection(edit, remember);
      return true;
    });
  }

  return (
    <Dialog open={connectionOpen} onOpenChange={open => { if (!open) dismiss(); }}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelCaret.current?.();
          const input = document.getElementById("edit-p4-port");
          if (!(input instanceof HTMLInputElement)) return;
          input.focus();
          const placeCaret = () => {
            if (input.ownerDocument.activeElement !== input) return;
            if (input.selectionStart === 0 && input.selectionEnd === input.value.length) {
              const end = input.value.length;
              input.setSelectionRange(end, end);
            }
          };
          // WebView2 selects the whole field when a dialog focuses it.
          placeCaret();
          const frame = requestAnimationFrame(placeCaret);
          const immediate = window.setTimeout(placeCaret, 0);
          const delayed = window.setTimeout(placeCaret, 50);
          cancelCaret.current = () => {
            cancelAnimationFrame(frame);
            window.clearTimeout(immediate);
            window.clearTimeout(delayed);
          };
        }}
      >
        {connectionOpen && (
          <ConnectionForm connection={connection} saving={saving} busy={busy} submit={submit} dismiss={dismiss} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConnectionForm({ connection, saving, busy, submit, dismiss }: {
  connection: P4Connection;
  saving: boolean;
  busy: boolean;
  submit: (edit: ConnectionEdit, remember: boolean) => void;
  dismiss: () => void;
}) {
  const { t } = useTranslation();
  const [port, setPort] = useState(connection.port);
  const [user, setUser] = useState(connection.user);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [client, setClient] = useState(connection.client);
  const [charset, setCharset] = useState(connection.charset);
  const edit = { port: port.trim(), user: user.trim(), password, client: client.trim(), charset };
  function resetLogin() {
    setPassword("");
    setRemember(false);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("p4.editConnection")}</DialogTitle>
        <DialogDescription className="flex items-baseline gap-1.5">
          {connection.stream
            ? <><span className="shrink-0">{t("p4.stream")}</span><PathLabel path={connection.stream} className="text-xs" /></>
            : t("p4.serverUserAndClientForThisWorkspace")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="grid gap-2">
          <Label htmlFor="edit-p4-port">{t("p4.server")}</Label>
          <Input id="edit-p4-port" className="font-mono" value={port} onChange={(event) => { resetLogin(); setPort(event.target.value); }} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="edit-p4-user">{t("p4.user")}</Label>
            <Input id="edit-p4-user" className="font-mono" value={user} onChange={(event) => { resetLogin(); setUser(event.target.value); }} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="edit-p4-password">{t("p4.password")}</Label>
            <Input
              id="edit-p4-password"
              type="password"
              autoComplete="off"
              value={password}
              placeholder={t("p4.optional")}
              onChange={(event) => {
                setPassword(event.target.value);
                if (!event.target.value) setRemember(false);
              }}
            />
          </div>
        </div>
        <P4RememberLogin account={edit} checked={remember} onChange={setRemember} disabled={saving || busy || !password} />
        <div className="grid gap-2">
          <Label htmlFor="edit-p4-client">{t("p4.client")}</Label>
          <Input id="edit-p4-client" className="font-mono" value={client} onChange={(event) => setClient(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label>{t("p4.charset")}</Label>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" className="justify-between font-normal">
                {charset || t("p4.serverDefault")}
                <ChevronDownIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
              {charsets.map((id) => (
                <DropdownMenuItem key={id || "default"} onClick={() => setCharset(id)}>
                  <span className="min-w-4">{charset === id ? <CheckIcon className="size-3.5" /> : null}</span>
                  {id || t("p4.serverDefault")}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={dismiss}>{t("p4.cancel")}</Button>
        <Button type="button" disabled={busy || saving || !edit.port || !edit.user || !edit.client} onClick={() => submit(edit, remember)}>
          {saving ? <Loader2Icon className="animate-spin" /> : null}{t("p4.save")}</Button>
      </DialogFooter>
    </>
  );
}
