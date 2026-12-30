import { t, useTranslation } from "@/i18n";
import { useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import type { P4Dialogs } from "@/state/p4-dialogs";
import { P4RememberLogin } from "./p4-remember-login";

export function P4LoginDialog({ open, id, client, port, user, finish }: P4Dialogs["login"]) {
  const cancel = () => finish(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && cancel()}>
      <DialogContent className="sm:max-w-md">
        {open ? (
          <LoginForm key={id} client={client} port={port} user={user} onCancel={cancel} onSubmit={finish} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function LoginForm({
  client,
  port,
  user,
  onCancel,
  onSubmit,
}: {
  client: string;
  port: string;
  user: string;
  onCancel: () => void;
  onSubmit: (password: string, remember: boolean) => void;
}) {
  useTranslation();
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const target = [user || client, port].filter(Boolean).join(" @ ");

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!password || busy) return;
        setBusy(true);
        onSubmit(password, remember);
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("p4.perforceLogin")}</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {target
            ? t("p4.ticketExpired", { target })
            : t("p4.theServerWantsAPasswordBeforeThisWorkspaceCanBeRead")}
        </DialogDescription>
      </DialogHeader>
      <div className="mt-4 grid gap-2">
        <Label htmlFor="p4-password">{t("p4.password")}</Label>
        <Input
          id="p4-password"
          type="password"
          autoComplete="off"
          autoFocus
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <P4RememberLogin account={{ port, user }} checked={remember} onChange={setRemember} disabled={busy} />
      </div>
      <DialogFooter className="mt-4">
        <Button type="button" variant="outline" onClick={onCancel}>{t("p4.cancel")}</Button>
        <Button type="submit" disabled={!password || busy}>
          {busy ? <Loader2Icon className="animate-spin" /> : null}{t("p4.logIn")}</Button>
      </DialogFooter>
    </form>
  );
}
