import { InfoIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { HoverTip } from "@/components/ui/tooltip";
import { useTranslation } from "@/i18n";
import { desktopPlatform } from "@/lib/desktop-platform";
import { canRemember } from "@/state/p4-credentials";
import type { P4Account } from "@/types/p4";

export function P4RememberLogin({account, checked, disabled, onChange}: {
  account: P4Account;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const eligible = canRemember(account);
  const hint = eligible ? t(`p4.credentials.${desktopPlatform()}`) : t("p4.credentials.requiresSsl");
  return (
    <div className="flex items-center gap-1.5">
      <Label className="text-xs font-normal">
        <Checkbox checked={eligible && checked} disabled={disabled || !eligible}
          onCheckedChange={value => onChange(value === true)} />
        {t("p4.credentials.remember")}
      </Label>
      <HoverTip label={hint} side="top" className="max-w-xs">
        <button type="button" aria-label={hint} className="grid size-5 place-items-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <InfoIcon className="size-3.5" />
        </button>
      </HoverTip>
    </div>
  );
}
