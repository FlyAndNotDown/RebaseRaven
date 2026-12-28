import { useEffect, useState } from "react";
import { P4Diff } from "@/components/p4/p4-diff";
import { useTranslation } from "@/i18n";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { LatestPreview } from "@/state/latest-preview";
import { useP4Pick } from "@/state/p4-context";
import { pendingDiffRequest } from "@/state/p4-requests";
import { useWorkspaceSelect } from "@/state/workspace-context";
import type { P4Connection, P4OpenedDiff } from "@/types/p4";

type Result = { connection: P4Connection; key: string; diff?: P4OpenedDiff; error?: string };

/** Previews the reviewed workspace or shelved file without changing submit selection. */
export function P4SubmitPreview({ path, changeId, shelved }: { path: string; changeId: string; shelved: boolean }) {
  const { t } = useTranslation();
  const { connection } = useP4Pick(["connection"]);
  const whitespace = useWorkspaceSelect(state => state.prefs.diffIgnoreWhitespace);
  const [preview] = useState(() => new LatestPreview());
  const [result, setResult] = useState<Result>();
  const key = JSON.stringify([changeId, path, shelved, whitespace]);

  useEffect(() => {
    if (!connection) return;
    void preview.run(async signal => {
      try {
        const diff = await pendingDiffRequest(connection, changeId, path, shelved, whitespace, signal)();
        if (!signal.aborted) setResult({ connection, key, diff });
      } catch (error) {
        if (!signal.aborted) setResult({ connection, key, error: p4DisplayError(error) });
      }
    });
    return () => preview.cancel();
  }, [preview, connection, changeId, path, shelved, whitespace, key]);

  const answer = result?.connection === connection && result?.key === key ? result : undefined;
  if (answer?.error) {
    return <p role="alert" className="p-3 text-sm text-destructive">{answer.error}</p>;
  }
  return <P4Diff diff={answer?.diff ?? null} loading={Boolean(connection) && !answer}
    fileSource={shelved ? { kind: "shelf", path, changeId } : { kind: "opened", path }}
    empty={t("p4.noDifferencesInThisFile")} />;
}
