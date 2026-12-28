import { RotateCwIcon } from "lucide-react";
import { HistorySkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";

export function HistoryFooter({ loading, hasMore, onRetry }: {
  loading: boolean;
  hasMore: boolean;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  if (!loading && !hasMore && !onRetry) return null;
  return (
    <div className="flex h-8 items-center justify-center text-muted-foreground">
      {loading ? <HistorySkeleton rows={1} /> : onRetry ? (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
          <RotateCwIcon aria-hidden />{t("common.retry")}
        </Button>
      ) : null}
    </div>
  );
}
