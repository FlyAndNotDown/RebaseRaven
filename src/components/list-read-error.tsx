import { CircleAlertIcon, RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

export function ListReadError({ title, message, retry, compact }: {
  title: string;
  message: string;
  retry: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 overflow-auto px-3 text-center",
      compact ? "max-h-[50%] shrink-0 border-t py-2" : "h-full flex-1 py-4")}>
      <div role="alert" className="flex min-h-0 max-w-full flex-col items-center gap-1.5 overflow-auto">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <CircleAlertIcon className="size-4 shrink-0 text-destructive" />{title}
        </div>
        <p className="max-w-full text-xs break-words text-muted-foreground">{message}</p>
      </div>
      <Button variant="outline" size="sm" onClick={retry}><RotateCwIcon />{t("common.retry")}</Button>
    </div>
  );
}
