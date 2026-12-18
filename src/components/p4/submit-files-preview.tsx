import { useEffect, useState, type ReactNode } from "react";
import { FileStatusIcon } from "@/components/p4/file-status-icon";
import { P4Diff } from "@/components/p4/p4-diff";
import { useTranslation } from "@/i18n";
import { depotBase, p4ActionStatus } from "@/lib/p4";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { diffOptions } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { pendingDiffRequest } from "@/state/p4-requests";
import { useWorkspaceSelect } from "@/state/workspace-context";
import { useP4Pick } from "@/state/p4-context";
import type { P4OpenedDiff } from "@/types/p4";

export type SubmitFile = { path: string; action: string };

/**
 * The files a submit will send, with the difference of the one being looked at.
 * `files` is null while the list is still being read. Shelved files are compared
 * as shelved in `changeId`; opened files against the workspace.
 */
export function SubmitFilesPreview({
  files,
  filesError,
  changeId,
  shelved = false,
  children,
}: {
  files: SubmitFile[] | null;
  filesError?: string | null;
  changeId: string;
  shelved?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { connection } = useP4Pick(["connection"]);
  const prefs = useWorkspaceSelect((state) => state.prefs);
  const options = diffOptions(prefs);
  const [picked, setPicked] = useState("");
  const [result, setResult] = useState<{ key: string; diff: P4OpenedDiff | null; error: string | null } | null>(null);
  // Follow the list when it arrives or changes, keeping the picked file while it is still there.
  const shown = files?.some((file) => file.path === picked) ? picked : files?.[0]?.path ?? "";
  const count = files?.length ?? 0;

  // The answer only counts for the file and options it was asked for.
  const key = `${changeId}
${shelved}
${shown}
${options.whitespace}
${options.fullContext}`;
  useEffect(() => {
    if (!connection || !shown) return;
    let current = true;
    pendingDiffRequest(connection, changeId, shown, shelved, options)()
      .then((diff) => { if (current) setResult({ key, diff, error: null }); })
      .catch((caught) => { if (current) setResult({ key, diff: null, error: p4DisplayError(caught) }); });
    return () => { current = false; };
  }, [connection, changeId, shown, shelved, options, key]);
  const answer = result?.key === key ? result : null;

  return (
    <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col gap-2">
        {children}
        <div className="text-xs text-muted-foreground">{t("p4.filesToSubmit", { count })}</div>
        <ul className="min-h-0 flex-1 overflow-y-auto rounded-md border p-1" aria-label={t("p4.filesToSubmit", { count })}>
          {filesError ? (
            <li role="alert" className="p-2 text-xs text-destructive">{filesError}</li>
          ) : files === null ? (
            <li role="status" className="p-2 text-xs text-muted-foreground">{t("p4.loading")}</li>
          ) : files.length === 0 ? (
            <li className="p-2 text-xs text-muted-foreground">{t("p4.noFilesToSubmit")}</li>
          ) : files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                title={file.path}
                aria-current={file.path === shown}
                className={cn("flex h-7 w-full items-center gap-2 rounded px-2 text-left text-xs hover:bg-muted/70", file.path === shown && "bg-muted")}
                onClick={() => setPicked(file.path)}
              >
                <FileStatusIcon status={p4ActionStatus(file.action)} />
                <span className="min-w-0 flex-1 truncate font-mono">{depotBase(file.path)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="relative min-h-0 overflow-hidden rounded-md border">
        {answer?.error ? (
          <p role="alert" className="p-3 text-sm text-destructive">{t("p4.couldNotLoadTheDiff")} {answer.error}</p>
        ) : shown ? (
          <P4Diff
            diff={answer?.diff ?? null}
            loading={answer === null}
            fileSource={shelved ? { kind: "shelf", path: shown, changeId } : { kind: "opened", path: shown }}
            empty={t("p4.noDifferencesInThisFile")}
          />
        ) : null}
      </div>
    </div>
  );
}
