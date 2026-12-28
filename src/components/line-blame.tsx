import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { HistoryIcon, LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useReadRequest } from "@/state/use-read-request";
import { useTranslation } from "@/i18n";
import { errorMessage, gitApi } from "@/lib/git";
import { p4Api } from "@/lib/p4";
import { formatBlameWhen } from "@/lib/format";
import type { DiffToolSource } from "@/lib/diff-tools";
import type { FileDiff, DiffLine } from "@/types/diff";
import type { P4BlameLine } from "@/types/p4";

export type MessageReader = (id: string, signal: AbortSignal) => Promise<string>;
type Credit = { id: string; author: string; when: string; short: string };
type Source = Exclude<DiffToolSource, { kind: "text" }>;
type Credits = Map<number, Credit>;

export function p4Credit(line: P4BlameLine): Credit {
  const when = Number(line.time) ? formatBlameWhen(Number(line.time)) : line.time;
  return { id: line.change, short: "#" + line.change, author: line.user, when };
}

export function BlameToggle({ enabled, toggle, loading }: { enabled: boolean; toggle: () => void; loading?: boolean }) {
  const { t } = useTranslation();
  return <Button type="button" size="xs" variant={enabled ? "secondary" : "ghost"} aria-pressed={enabled} onClick={toggle}>
    {loading ? <LoaderCircleIcon className="animate-spin" /> : <HistoryIcon />}{t("git-files.toggleBlame")}
  </Button>;
}

// HoverTip mounts its content only after the hover delay.
export function BlameMessage({ id, read }: { id: string; read: MessageReader }) {
  const load = useCallback((signal: AbortSignal) => read(id, signal), [id, read]);
  const { result } = useReadRequest(load);
  return <span className="block whitespace-pre-wrap wrap-anywhere">{!result ? "…" : result.status === "ready" ? result.value : errorMessage(result.error)}</span>;
}

export function CreditButton({ credit, read, open, label }: { credit: Credit; read: MessageReader; open: () => void; label?: string }) {
  const meta = credit.author + " · " + credit.when + " · " + credit.id;
  return <HoverTip label={<span>{meta}<BlameMessage id={credit.id} read={read} /></span>}>
    <button type="button" aria-label={label ?? meta} onClick={open}
      className="flex h-5 w-full min-w-0 items-center gap-1.5 border-r px-2 text-left font-sans text-[11px] text-muted-foreground select-none hover:bg-accent hover:text-foreground">
      <span className="shrink-0 font-mono text-primary">{credit.short}</span>
      <span className="min-w-0 flex-1 truncate">{credit.author}</span>
      <span className="max-w-[42%] truncate group-[.compact]/credit:hidden">{credit.when}</span>
    </button>
  </HoverTip>;
}

async function side(source: Source, before: boolean, signal: AbortSignal): Promise<Credits> {
  const credits: Credits = new Map();
  if (source.kind === "git") {
    const hunks = await gitApi.diffBlame(source.repoPath, source.source, before, signal);
    for (const hunk of hunks) {
      const credit = { id: hunk.commitId, author: hunk.author, short: hunk.commitId.slice(0, 7), when: formatBlameWhen(hunk.time) };
      for (let i = 1; i <= hunk.count; i++) credits.set(hunk.start + i, credit);
    }
  } else {
    const lines = await p4Api.diffBlame(source.connection, source.source, before, signal);
    for (const line of lines) credits.set(line.line, p4Credit(line));
  }
  return credits;
}

export async function readDiffCredits(source: Source, diff: FileDiff, signal: AbortSignal) {
  const pending = ["workdir", "opened", "shelf"].includes(source.source.kind)
    || (source.kind === "perforce" && source.source.kind === "compare" && source.source.request.head.kind === "workspace");
  const needOld = diff.lines.some(line => line.oldLineno != null);
  const needNew = !pending && diff.lines.some(line => line.newLineno != null);
  const [old, next] = await Promise.all([
    needOld ? side(source, true, signal) : null,
    needNew ? side(source, false, signal) : null,
  ]);
  return (line: DiffLine, left: boolean) => {
    if (line.kind === "meta" || line.kind === "hunk") return undefined;
    if (pending && line.kind === "add") return null;
    const before = pending || left || line.kind === "delete";
    const number = before ? line.oldLineno : line.newLineno;
    if (number == null) return undefined;
    return (before ? old : next)?.get(number) ?? (source.source.kind === "workdir" ? null : undefined);
  };
}

type BlameState = { toggle: ReactNode; cell: ((line: DiffLine, left?: boolean) => ReactNode) | null };
const Context = createContext<BlameState | null>(null);
export function useDiffBlame() { return useContext(Context); }

export function DiffBlame({ source, diff, children }: { source: DiffToolSource | null; diff: FileDiff | null; children: ReactNode }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [selected, select] = useState<{ credit: Credit; diff: FileDiff } | null>(null);
  // Toolbar sources are inline objects. Keep the request stable across unrelated renders.
  const key = source && source.kind !== "text" && !["stash", "stream", "resolve"].includes(source.source.kind)
    ? JSON.stringify(source) : null;
  const target: Source | null = useMemo(() => key ? JSON.parse(key) : null, [key]);
  const load = useMemo(() => enabled && target && diff && !diff.binary
    ? (signal: AbortSignal) => readDiffCredits(target, diff, signal) : null, [enabled, target, diff]);
  const { result, loading, retry } = useReadRequest(load);
  const read = useCallback<MessageReader>(async (id, signal) => {
    if (!target) return "";
    return target.kind === "git" ? gitApi.getCommitMessage(target.repoPath, id)
      : (await p4Api.describe(target.connection, id, signal)).change.description;
  }, [target]);
  const active = selected?.diff === diff && enabled ? selected?.credit : null;
  const toggle = <>
    {result?.status === "error" && <HoverTip label={errorMessage(result.error)}><Button type="button" size="xs" variant="outline" onClick={retry}>{t("common.retry")}</Button></HoverTip>}
    <BlameToggle enabled={enabled} loading={loading} toggle={() => { select(null); setEnabled(!enabled); }} />
  </>;
  function cell(line: DiffLine, left = false) {
    const credit = result?.status === "ready" ? result.value(line, left) : undefined;
    if (!credit || !diff) return <span className="truncate border-r px-2 text-muted-foreground italic select-none">{credit === null ? t("git-files.notCommitted") : ""}</span>;
    return <CreditButton credit={credit} read={read} open={() => select({ credit, diff })} />;
  }
  return <Context.Provider value={target ? { toggle, cell: load && result?.status !== "error" ? cell : null } : null}>
    {children}
    {active && <Dialog open onOpenChange={() => select(null)}><DialogContent>
      <DialogTitle>{active.author} · {active.short}</DialogTitle>
      <DialogDescription>{active.when} · {active.id}</DialogDescription>
      <div className="max-h-[60vh] overflow-auto text-sm"><BlameMessage id={active.id} read={read} /></div>
    </DialogContent></Dialog>}
  </Context.Provider>;
}
