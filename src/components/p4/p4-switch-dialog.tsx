import { useDialogAction } from "./use-operation-preview";
import { useP4Streams } from "./use-p4-streams";
import { useState } from "react";
import { ArrowDownIcon, LoaderCircleIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { P4StreamSelect } from "@/components/p4/p4-stream-select";
import { PathLabel } from "@/components/path-label";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useP4Pick } from "@/state/p4-context";

export function P4SwitchDialog({ initialTarget, onClose }: { initialTarget: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { connection, busy: workspaceBusy, applySwitch } = useP4Pick(["connection", "busy", "applySwitch"]);
  const { streams, loadError, retry } = useP4Streams();
  const [target, setTarget] = useState(initialTarget);
  const [applyError, setError] = useState<string | null>(null);
  const error = loadError ?? applyError;
  const { busy: action, blocked, run } = useDialogAction<"switch">(JSON.stringify(connection), workspaceBusy);
  const busy = action !== null;
  function apply() {
    if (blocked || !target || target === connection?.stream) return;
    setError(null);
    return run("switch", () => applySwitch({ target }), () => {}, caught => setError(p4DisplayError(caught)));
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="sm:max-w-lg" showCloseButton={!busy}>
      <DialogHeader><DialogTitle>{t("p4.switchStream.title")}</DialogTitle><DialogDescription className="font-mono text-xs">{connection?.client}</DialogDescription></DialogHeader>
      <div className="grid grid-cols-1 gap-2 rounded-lg border p-3">
        <Label className="text-xs text-muted-foreground">{t("p4.switchStream.current")}</Label>
        <PathLabel path={connection?.stream ?? ""} className="text-xs" />
        <ArrowDownIcon className="my-1 size-4 text-muted-foreground" />
        <Label className="text-xs text-muted-foreground">{t("p4.switchStream.target")}</Label>
        <P4StreamSelect streams={streams?.filter(stream => stream.path !== connection?.stream) ?? null} value={target} onChange={value => { setTarget(value); setError(null); }} disabled={blocked} label={t("p4.switchStream.target")} />
      </div>
      {error ? <p role="alert" className="whitespace-pre-wrap text-xs text-destructive">{error}</p> : null}
      <DialogFooter>
        {!streams && error ? <Button variant="ghost" className="mr-auto" onClick={retry}>{t("common.retry")}</Button> : null}
        <Button variant="outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
        <Button disabled={blocked || !target || target === connection?.stream} onClick={() => void apply()}>{busy ? <LoaderCircleIcon className="animate-spin" /> : null}{t("p4.switchStream.apply")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function P4SwitchUpdateDialog({ stream, disabled, onClose, onUpdate }: {
  stream: string; disabled: boolean; onClose: () => void; onUpdate: () => void;
}) {
  const { t } = useTranslation();
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle>{t("p4.switchStream.updateTitle")}</DialogTitle><DialogDescription>{t("p4.switchStream.updateHint")}</DialogDescription></DialogHeader>
      <PathLabel path={stream} className="text-xs" />
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>{t("p4.switchStream.notNow")}</Button>
        <Button disabled={disabled} onClick={onUpdate}>{t("p4.getLatest")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
