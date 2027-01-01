import { useEffect, useState } from "react";
import { KeyRoundIcon, Loader2Icon } from "lucide-react";
import { SettingsRow } from "@/components/settings-row";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { p4Api } from "@/lib/p4";
import type { P4Account } from "@/types/p4";

export function P4SavedLogins() {
  const { t } = useTranslation();
  const [accounts, setAccounts] = useState<P4Account[] | null>(null);
  const [removing, setRemoving] = useState<P4Account | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void p4Api.savedLogins().then(
      rows => { if (active) setAccounts(rows); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, []);

  async function forget(account: P4Account) {
    setRemoving(account);
    setError(false);
    try {
      await p4Api.forgetLogin(account);
      setAccounts(rows => rows?.filter(row => row !== account) ?? null);
    } catch {
      setError(true);
    } finally {
      setRemoving(null);
    }
  }

  if (!accounts?.length && !error) return null;
  return (
    <SettingsRow label={t("p4.credentials.saved")} hint={t("p4.credentials.forgetHint")}>
      {!!accounts?.length && (
        <div className="min-w-0 divide-y rounded-md border">
          {accounts.map(account => {
            const name = `${account.user} @ ${account.port}`;
            return (
              <div key={JSON.stringify([account.port, account.user])} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                <KeyRoundIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={name}>{name}</span>
                <Button variant="ghost" size="sm" disabled={!!removing}
                  aria-label={t("p4.credentials.forgetNamed", {name})} onClick={() => void forget(account)}>
                  {removing === account && <Loader2Icon className="animate-spin" />}
                  {t("p4.credentials.forget")}
                </Button>
              </div>
            );
          })}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{t("p4.credentials.manageFailed")}</p>}
    </SettingsRow>
  );
}
