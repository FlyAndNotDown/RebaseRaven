import { useEffect, useMemo, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { WindowedActionList } from "@/components/windowed-action-list";
import { ChangeBadge } from "@/components/p4/change-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { p4Api, changeSummary } from "@/lib/p4";
import { errorMessage } from "@/lib/git";
import { appendUnique, nextChangeCursor } from "@/lib/p4-pages";
import type { P4Connection } from "@/types/p4";
import { useP4Pick } from "@/state/p4-context";

type Item = { value: string; detail: string };
type Page = { items: Item[]; cursor: number | null };
type Kind = "changelist" | "label" | "workspace";

async function loadPage(connection: P4Connection, kind: Kind, query: string, before: number | null, signal: AbortSignal): Promise<Page> {
  if (kind === "changelist") {
    const result = await p4Api.submitted(connection, null, {
      user: "", client: "", query, before, limit: 50, scanLimit: 500,
    }, signal);
    return {
      items: result.changes.map(change => ({ value: change.id, detail: changeSummary(change.description) })),
      cursor: nextChangeCursor(result, before),
    };
  }
  if (kind === "label") {
    const result = await p4Api.listSpecs(connection, "label", query, "");
    return {
      items: result.items.map(item => ({ value: item.name, detail: changeSummary(item.description) })),
      cursor: null,
    };
  }
  const clients = await p4Api.listClients(connection, connection.user);
  return {
    items: clients.map(value => ({ value, detail: "" })),
    cursor: null,
  };
}

function RevisionResults({ kind, connection, query, localFilter, onPick }: {
  kind: Kind;
  connection: P4Connection;
  query: string;
  localFilter: string;
  onPick: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState<Page>({ items: [], cursor: null });
  const items = useMemo(() => {
    const needle = localFilter.toLowerCase();
    return needle ? page.items.filter(item => item.value.toLowerCase().includes(needle)) : page.items;
  }, [localFilter, page.items]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!busy) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const next = await loadPage(connection, kind, query, page.cursor, controller.signal);
        if (!controller.signal.aborted) setPage(current => ({
          items: appendUnique(current.items, next.items, item => item.value),
          cursor: next.cursor,
        }));
      } catch (caught) {
        if (!controller.signal.aborted) setError(errorMessage(caught));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 200);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [busy, connection, kind, page.cursor, query]);

  function requestPage() {
    setError(null);
    setBusy(true);
  }

  return <>
    <WindowedActionList
      key={localFilter}
      items={items}
      rowHeight={32}
      fallbackHeight={480}
      className="min-h-24 overflow-auto rounded-lg border"
      renderItem={item => (
        <button
          type="button"
          key={item.value}
          className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
          onClick={() => onPick(item.value)}
        >
          {kind === "changelist" ? <ChangeBadge id={item.value} /> : <span className="shrink-0 font-mono text-xs">{item.value}</span>}
          <span className="truncate text-xs text-muted-foreground">{item.detail}</span>
        </button>
      )}
    >
      {busy ? (
        <div role="status" className="flex justify-center p-4"><LoaderCircleIcon className="size-4 animate-spin" /></div>
      ) : error ? (
        <div className="grid gap-2 p-3">
          <p role="alert" className="text-xs text-destructive">{error}</p>
          <Button size="sm" variant="outline" onClick={requestPage}>{t("common.retry")}</Button>
        </div>
      ) : !items.length ? (
        <p className="p-4 text-center text-sm text-muted-foreground">{t("p4.noRevisionMatches")}</p>
      ) : null}
    </WindowedActionList>
    {page.cursor !== null && <Button variant="ghost" disabled={busy} onClick={requestPage}>{t("common.loadMore")}</Button>}
  </>;
}

export function P4RevisionPicker({ kind, onSelect, onClose }: {
  kind: Kind;
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { connection } = useP4Pick(["connection"]);
  const [query, setQuery] = useState("");
  // The client list is scoped to the connected owner, independent of the filter.
  const serverQuery = kind === "workspace" ? "" : query;
  const searchLabel = t("p4.revisionBrowseSearch");
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="flex max-h-[75vh] flex-col sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{t("p4.selectRevisionValue", { kind: t(`p4.${kind}`) })}</DialogTitle>
        <DialogDescription className="sr-only">{searchLabel}</DialogDescription>
      </DialogHeader>
      <Input autoFocus value={query} placeholder={searchLabel} aria-label={searchLabel} onChange={event => setQuery(event.target.value)} />
      {connection && <RevisionResults
        key={JSON.stringify([connection, kind, serverQuery])}
        kind={kind}
        connection={connection}
        query={serverQuery}
        localFilter={kind === "workspace" ? query : ""}
        onPick={value => { onSelect(value); onClose(); }}
      />}
    </DialogContent>
  </Dialog>;
}
