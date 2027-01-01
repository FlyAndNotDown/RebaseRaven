import type { ReactNode } from "react";
import { InfoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { HoverTip } from "@/components/ui/tooltip";
import { useTranslation } from "@/i18n";

export function SettingsRows({ children }: { children: ReactNode }) {
  return <div className="@container/settings mt-4 min-w-0 divide-y">{children}</div>;
}

export function SettingsRow({ label, htmlFor, labelId, hint, hintLabel, children }: {
  label: string;
  htmlFor?: string;
  labelId?: string;
  hint?: string;
  hintLabel?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid min-h-[60px] min-w-0 grid-cols-[minmax(0,1fr)] items-center gap-x-4 gap-y-2 py-[13px] @[25rem]/settings:grid-cols-[9rem_minmax(0,1fr)]">
      <div className="flex min-w-0 items-center gap-1 text-sm font-medium @[25rem]/settings:min-h-8 @[25rem]/settings:self-start">
        {htmlFor ? <Label id={labelId} htmlFor={htmlFor} className="leading-5">{label}</Label> : <span id={labelId}>{label}</span>}
        {hint && <HoverTip label={hint}>
          <Button type="button" size="icon-xs" variant="ghost" className="text-muted-foreground"
            aria-label={hintLabel ?? t("common.aboutNamed", { name: label })}><InfoIcon /></Button>
        </HoverTip>}
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">{children}</div>
    </div>
  );
}
