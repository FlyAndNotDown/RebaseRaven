import { useCallback } from "react";
import { useReadRequest } from "@/state/use-read-request";
import { useTranslation } from "@/i18n";
import { P4Blame } from "@/components/p4/p4-blame";
import { P4ImageDiff } from "@/components/p4/p4-image-diff";
import { isImagePath } from "@/components/image-diff";
import { Button } from "@/components/ui/button";
import { DiffSkeleton } from "@/components/skeletons";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useP4Pick } from "@/state/p4-context";

/** Browse the latest submitted content independently of the selected history revision. */
export function P4FileView({ path, authors = true }: { path: string; authors?: boolean }) {
  const { t } = useTranslation();
  const { filelog, selectSubmitted, setView } = useP4Pick(["filelog", "selectSubmitted", "setView"]);
  const load = useCallback(async (signal: AbortSignal) =>
    (await filelog(path, null, signal)).revisions[0], [filelog, path]);
  const { result, retry } = useReadRequest(load);
  function openChange(change: string) { setView("submitted"); void selectSubmitted(change); }
  if (!result) return <div className="relative min-h-0 flex-1"><DiffSkeleton fill label={t("p4.filePreview.loading")} /></div>;
  if (result.status === "error") return <div role="alert" className="p-3 text-xs text-destructive"><p>{p4DisplayError(result.error)}</p><Button variant="outline" size="xs" className="mt-2" onClick={retry}>{t("common.retry")}</Button></div>;
  const revision = result.value;
  if (!revision) return <p className="p-4 text-xs text-muted-foreground">{t("p4.noRevisions")}</p>;
  if (["delete", "move/delete", "purge"].includes(revision.action)) return <p className="p-4 text-xs text-muted-foreground">{t("p4.filePreview.deleted")}</p>;
  if (isImagePath(revision.depotPath)) return <P4ImageDiff single source={{
    kind: "compare", request: {
      path: revision.depotPath,
      base: { kind: "revision", depotPath: revision.depotPath, revision: "0" },
      head: { kind: "revision", depotPath: revision.depotPath, revision: revision.rev },
    },
  }} refreshIdentity={revision} captions={["", `${revision.depotPath}#${revision.rev}`]} />;
  return <P4Blame authors={authors} revision={revision} openChange={openChange} />;
}
