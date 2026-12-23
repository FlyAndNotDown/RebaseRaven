import { t, useTranslation } from "@/i18n";
import { useState } from "react";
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



export function P4ConnectionDialog() {
  useTranslation();
const charsets = [
  { id: "", label: t("p4.serverDefault") },
  { id: "utf8", label: "utf8" },
  { id: "utf8-bom", label: "utf8-bom" },
  { id: "utf16", label: "utf16" },
  { id: "utf16le", label: "utf16le" },
  { id: "utf16be", label: "utf16be" },
  { id: "utf32le", label: "utf32le" },
  { id: "utf32be", label: "utf32be" },
];
  const { connection, connectionOpen, setConnectionOpen, saveConnection } = useP4Pick(["connection", "connectionOpen", "setConnectionOpen", "saveConnection"]);
  const [port, setPort] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [client, setClient] = useState("");
  const [charset, setCharset] = useState("");
  const [saving, setSaving] = useState(false);
  const [seed, setSeed] = useState("");
  const nextSeed = connectionOpen && connection ? `${connection.root}\n${connection.client}` : "";
  if (nextSeed !== seed) {
    setSeed(nextSeed);
    setPort(connection?.port ?? "");
    setUser(connection?.user ?? "");
    setPassword("");
    setClient(connection?.client ?? "");
    setCharset(connection?.charset ?? "");
    setSaving(false);
  }
  const charsetLabel = charsets.find((item) => item.id === charset)?.label ?? charset;

  async function submit() {
    if (!port.trim() || !user.trim() || !client.trim() || saving) return;
    setSaving(true);
    try {
      await saveConnection({
        port: port.trim(),
        user: user.trim(),
        password,
        client: client.trim(),
        charset,
      });
      setConnectionOpen(false);
    } catch {
      // The context reports the failure; keep the entered connection for retry.
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={connectionOpen} onOpenChange={(open) => !saving && setConnectionOpen(open)}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const input = document.getElementById("edit-p4-port");
          if (!(input instanceof HTMLInputElement)) return;
          input.focus();
          const placeCaret = () => {
            if (document.activeElement !== input) return;
            if (input.selectionStart === 0 && input.selectionEnd === input.value.length) {
              const end = input.value.length;
              input.setSelectionRange(end, end);
            }
          };
          // WebView2 selects the whole field when a dialog focuses it.
          placeCaret();
          requestAnimationFrame(placeCaret);
          window.setTimeout(placeCaret, 0);
          window.setTimeout(placeCaret, 50);
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("p4.editConnection")}</DialogTitle>
          <DialogDescription className="flex items-baseline gap-1.5">
            {connection?.stream
              ? <><span className="shrink-0">{t("p4.stream")}</span><PathLabel path={connection.stream} className="text-xs" /></>
              : t("p4.serverUserAndClientForThisWorkspace")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="edit-p4-port">{t("p4.server")}</Label>
            <Input id="edit-p4-port" className="font-mono" value={port} onChange={(event) => setPort(event.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="edit-p4-user">{t("p4.user")}</Label>
              <Input id="edit-p4-user" className="font-mono" value={user} onChange={(event) => setUser(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="edit-p4-password">{t("p4.password")}</Label>
              <Input
                id="edit-p4-password"
                type="password"
                value={password}
                placeholder={t("p4.optional")}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="edit-p4-client">{t("p4.client")}</Label>
            <Input id="edit-p4-client" className="font-mono" value={client} onChange={(event) => setClient(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label>{t("p4.charset")}</Label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" className="justify-between font-normal">
                  {charsetLabel}
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
                {charsets.map((item) => (
                  <DropdownMenuItem key={item.id || "default"} onClick={() => setCharset(item.id)}>
                    <span className="min-w-4">{charset === item.id ? <CheckIcon className="size-3.5" /> : null}</span>
                    {item.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => setConnectionOpen(false)}>{t("p4.cancel")}</Button>
          <Button type="button" disabled={saving || !port.trim() || !user.trim() || !client.trim()} onClick={() => void submit()}>
            {saving ? <Loader2Icon className="animate-spin" /> : null}{t("p4.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
