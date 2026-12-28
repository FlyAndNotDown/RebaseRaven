import { SyntaxLine } from "@/components/syntax-text";
import { useFileSyntax } from "@/lib/use-file-syntax";
import { useCallback, useMemo, useState } from "react";
import { useReadRequest } from "@/state/use-read-request";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { BlameToggle, CreditButton, p4Credit } from "@/components/line-blame";
import { DiffSkeleton } from "@/components/skeletons";
import { AuthorName, ExactTime } from "@/components/revision-meta";
import { ChangeBadge } from "@/components/p4/change-badge";
import { errorMessage } from "@/lib/git";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { textColumns } from "@/lib/diff-text";
import { useP4Pick } from "@/state/p4-context";
import type { P4Revision } from "@/types/p4";

export function P4Blame({ revision, openChange }: { revision: P4Revision; openChange: (change: string) => void }) {
  const { t } = useTranslation();
  const { annotate, describeSubmitted } = useP4Pick(["annotate", "describeSubmitted"]);
  const [enabled, setEnabled] = useState(false);
  const read = useCallback(async (id: string, signal: AbortSignal) =>
    (await describeSubmitted(id, signal)).description, [describeSubmitted]);
  const { depotPath, rev } = revision;
  const load = useCallback((signal: AbortSignal) => annotate(depotPath, rev, signal, true), [annotate, depotPath, rev]);
  const { result, retry } = useReadRequest(load);
  const lines = result?.status === "ready" ? result.value : null;
  const loadHistory = useCallback((signal: AbortSignal) => annotate(depotPath, rev, signal), [annotate, depotPath, rev]);
  const history = useReadRequest(enabled && lines?.length ? loadHistory : null);
  const credits = history.result?.status === "ready" ? history.result.value : null;
  const texts = useMemo(() => lines?.map((line) => line.content) ?? null, [lines]);
  const syntax = useFileSyntax(revision.depotPath, texts);
  const widest = useMemo(() => lines?.reduce((width, line) => Math.max(width, textColumns(line.content)), 0) ?? 0, [lines]);
  const { viewportRef, start, end, before, after } = useWindowedRows(lines?.length ?? 0, 24);
  return <div className="relative flex min-h-0 flex-1 flex-col">
    <div className="flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground"><span className="font-mono" title={`${revision.depotPath}#${revision.rev}`}>#{revision.rev}</span><ChangeBadge id={revision.change} /><AuthorName vcs="perforce" name={revision.user} /><ExactTime time={revision.time} className="ml-auto" />
      {lines?.length ? <BlameToggle enabled={enabled} toggle={() => setEnabled(!enabled)} loading={history.loading} /> : null}
    </div>
    {history.result?.status === "error" && <div role="alert" className="p-2 text-xs text-destructive">
      {p4DisplayError(history.result.error)} <Button size="xs" variant="outline" onClick={history.retry}>{t("common.retry")}</Button>
    </div>}
    {result?.status === "error" ? (
      errorMessage(result.error) === "Select a live text revision for line history." ? (
        <p className="p-4 text-xs text-muted-foreground">{t("p4.filePreview.unavailable")}</p>
      ) : (
        <div className="p-3">
          <p role="alert" className="mb-2 text-xs text-destructive">{p4DisplayError(result.error)}</p>
          <Button variant="outline" size="xs" onClick={retry}>{t("common.retry")}</Button>
        </div>
      )
    ) : !lines ? (
      <div className="relative min-h-0 flex-1"><DiffSkeleton fill label={t("p4.filePreview.loading")} /></div>
    ) : !lines.length ? (
      <p className="p-4 text-xs text-muted-foreground">{t("p4.filePreview.empty")}</p>
    ) : <div ref={viewportRef} className="min-h-0 flex-1 overflow-auto">
      <div style={{ minWidth: `calc(${enabled ? 20 : 4}rem + ${widest}ch)` }}>
        <div aria-hidden style={{ height: before }} />
        {lines.slice(start, end).map((line, offset) => {
          const credit = credits?.[start + offset];
          return <div key={line.line} className="flex h-6 items-center hover:bg-muted/40">
            {enabled && <div className="sticky left-0 flex h-full w-64 shrink-0 items-center bg-background">
              {credit && <CreditButton credit={p4Credit(credit)} read={read} open={() => openChange(credit.change)}
                label={t("p4.history.openChange") + ` #${credit.change}`} />}
            </div>}
            <span className="w-12 shrink-0 px-2 text-right font-mono text-[11px] text-muted-foreground tabular-nums">{line.line}</span><code className="whitespace-pre px-2 font-mono text-xs [tab-size:4]"><SyntaxLine text={line.content || " "} ranges={syntax?.at(start + offset)} /></code>
          </div>;
        })}
        <div aria-hidden style={{ height: after }} />
      </div>
    </div>}
  </div>;
}
