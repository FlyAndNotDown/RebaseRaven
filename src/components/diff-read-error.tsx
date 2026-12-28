import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";

export function DiffReadError({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="absolute inset-0 overflow-auto p-3 text-xs">
      <p role="alert" className="break-words whitespace-pre-wrap text-destructive">{message.trim() ? message : t("git-files.previewFailed")}</p>
      <Button size="xs" variant="outline" className="mt-2" onClick={retry}>{t("common.retry")}</Button>
    </div>
  );
}
