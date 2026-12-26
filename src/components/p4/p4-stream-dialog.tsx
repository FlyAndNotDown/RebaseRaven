import { useP4Streams } from "./use-p4-streams";
import { useOperationPreview } from "./use-operation-preview";
import { useState } from "react";
import { ArrowDownIcon, GitMergeIcon, LoaderCircleIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { P4ChangeSelect, useP4ChangeTarget } from "@/components/p4/p4-change-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { P4StreamSelect } from "@/components/p4/p4-stream-select";
import { PathLabel } from "@/components/path-label";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { P4IntegrationFiles } from "@/components/p4/p4-integration-files";
import { useP4Pick } from "@/state/p4-context";
import type { P4StreamRequest } from "@/types/p4";

export function P4StreamDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const p4 = useP4Pick(["connection", "busy", "previewStream", "applyStream"]);
  const { streams, loadError, retry } = useP4Streams();
  const [selectedMode, setMode] = useState<P4StreamRequest["mode"] | null>(null);
  const [child, setChild] = useState("");
  const { changeId, setChangeId, availableChange } = useP4ChangeTarget();
  const target = p4.connection?.stream ?? "";
  const current = streams?.find((stream) => stream.path === target);
  const mode = selectedMode ?? (!streams || current?.parent?.startsWith("//") ? "merge" : "copy");
  const children = streams?.filter((stream) => stream.parent === target) ?? [];
  const source = mode === "merge" ? current?.parent?.startsWith("//") ? current.parent : "" : child || children[0]?.path || "";
  const request: P4StreamRequest = { mode, source, changeId };
  const { preview, error: actionError, busy, blocked, approved, edit, inspect, apply, close } = useOperationPreview({
    key: JSON.stringify([p4.connection, request]), disabled: p4.busy, valid: !!source && availableChange, close: onClose,
    preview: () => p4.previewStream(request),
    apply: value => p4.applyStream(request, value),
  });
  const error = loadError ?? actionError;

  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="flex max-h-[88vh] flex-col sm:max-w-2xl" showCloseButton={busy !== "apply"}>
      <DialogHeader><DialogTitle>{t("p4.streams.title")}</DialogTitle><DialogDescription className="truncate font-mono text-xs">{p4.connection?.client}</DialogDescription></DialogHeader>
      <SegmentedControl label={t("p4.streams.operation")} value={mode} disabled={blocked || !streams} onChange={(value) => edit(() => setMode(value))} options={[{ value: "merge", label: t("p4.streams.merge") }, { value: "copy", label: t("p4.streams.copy") }]} />
      <div className="grid grid-cols-1 gap-2 rounded-lg border p-3">
        <Label className="text-xs text-muted-foreground">{t("p4.streams.source")}</Label>
        {mode === "copy" && children.length ? <P4StreamSelect streams={children} value={source} onChange={(value) => edit(() => setChild(value))} disabled={blocked} label={t("p4.streams.source")} />
          : source ? <PathLabel path={source} className="text-xs" /> : <p className="text-xs">{t(streams ? "p4.streams.noSource" : "p4.streams.loading")}</p>}
        <ArrowDownIcon className="size-4 text-muted-foreground" />
        <Label className="text-xs text-muted-foreground">{t("p4.streams.target")}</Label><PathLabel path={target} className="text-xs" />
      </div>
      <div className="flex items-center justify-between gap-3"><Label>{t("p4-operations.pendingChange")}</Label><P4ChangeSelect value={changeId} onChange={(value) => edit(() => setChangeId(value))} disabled={blocked} /></div>
      {!availableChange ? <p role="alert" className="text-xs text-destructive">{t("p4-operations.changeUnavailable")}</p> : null}
      <P4IntegrationFiles root={p4.connection?.root ?? ""} files={preview?.files ?? []} previewed={Boolean(preview)} loading={busy === "preview"} />
      <p className="text-xs text-muted-foreground">{t(mode === "merge" ? "p4.streams.mergeHint" : "p4.streams.copyHint")}</p>
      {error ? <p role="alert" className="whitespace-pre-wrap text-xs text-destructive">{error}</p> : null}
      <DialogFooter>
        {!streams && error ? <Button variant="ghost" className="mr-auto" onClick={retry}>{t("common.retry")}</Button> : null}
        <Button variant="outline" disabled={busy === "apply"} onClick={close}>{t("common.cancel")}</Button>
        <Button variant="outline" disabled={blocked || !source || !availableChange} onClick={() => void inspect()}>{busy === "preview" ? <LoaderCircleIcon className="animate-spin" /> : null}{t("p4-operations.preview")}</Button>
        <Button disabled={blocked || !approved || !availableChange} onClick={() => void apply()}>{busy === "apply" ? <LoaderCircleIcon className="animate-spin" /> : <GitMergeIcon />}{t(mode === "merge" ? "p4.streams.merge" : "p4.streams.copy")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
