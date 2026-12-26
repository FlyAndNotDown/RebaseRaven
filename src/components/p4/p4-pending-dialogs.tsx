import { useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { t, useTranslation } from "@/i18n";
import type { P4RevertFile } from "@/types/p4";

export function createRevertRequest(files: P4RevertFile[], changeId?: string) {
  const added = files.reduce((count, file) => count + Number(file.action === "add"), 0);
  return { files, added, changeId };
}

export type RevertRequest = ReturnType<typeof createRevertRequest>;

export function NewChangeDialog({
  open,
  busy,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (description: string) => Promise<boolean>;
}) {
  useTranslation();
  const [description, setDescription] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) setDescription("");
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("p4.newChangelist")}</DialogTitle>
          <DialogDescription>{t("p4.createsAnEmptyNumberedChangelistOnThisClient")}</DialogDescription>
        </DialogHeader>
        <Textarea
          value={description}
          disabled={busy}
          autoFocus
          placeholder={t("p4.description")}
          onChange={(event) => setDescription(event.target.value)}
        />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("p4.cancel")}</Button>
          <Button
            type="button"
            disabled={busy || !description.trim()}
            onClick={async () => {
              if (!await onCreate(description.trim())) return;
              setDescription("");
              onOpenChange(false);
            }}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : null}
            {busy ? t("p4.creating") : t("p4.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteShelfDialog({
  open,
  changeId,
  busy,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  changeId: string;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("p4.deleteShelfTitle", { id: changeId })}</DialogTitle>
          <DialogDescription>{t("p4.thisRemovesTheShelvedFilesForThisChangelistFromTheServerOpenedFilesStayInTheWorkspace")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("p4.cancel")}</Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={onConfirm}>{t("p4.delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RevertDialog({
  request,
  busy,
  onClose,
  onConfirm,
}: {
  request: RevertRequest;
  busy: boolean;
  onClose: () => void;
  onConfirm: (files: P4RevertFile[], deleteAdded: boolean) => Promise<boolean>;
}) {
  useTranslation();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [deleteAdded, setDeleteAdded] = useState(false);
  const running = useRef(false);
  const { files, added, changeId } = request;
  const count = files.length;

  async function confirm() {
    if (busy || running.current || count === 0) return;
    running.current = true;
    setWorking(true);
    setFailed(false);
    try {
      const ok = await onConfirm(files, deleteAdded);
      if (!ok) setFailed(true);
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !running.current && onClose()}>
      <DialogContent className="sm:max-w-md" showCloseButton={!working}>
        <DialogHeader>
          <DialogTitle>{changeId
            ? t("p4.changeDialog.revertTitle", { id: changeId === "default" ? t("p4.defaultChange") : changeId })
            : t("p4.revertTitle", { count })}</DialogTitle>
          <DialogDescription>
            {count === added
              ? t("p4.changeDialog.revertAdds", { count })
              : t("p4.changeDialog.revertDescription", { count })}
          </DialogDescription>
        </DialogHeader>
        {added > 0 ? (
          <Label className="w-fit leading-5">
            <Checkbox
              checked={deleteAdded}
              disabled={busy || working}
              onCheckedChange={(checked) => setDeleteAdded(checked === true)}
            />
            {t("p4.changeDialog.deleteAdded")}
          </Label>
        ) : null}
        {failed ? <p role="alert" className="text-sm text-destructive">{t("p4.changeDialog.revertFailed")}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={working} onClick={onClose}>{t("p4.cancel")}</Button>
          <Button type="button" variant="destructive" disabled={busy || working || count === 0} onClick={confirm}>
            {working ? <Loader2Icon className="animate-spin" /> : null}
            {t(working ? "p4.reverting" : "p4.revert")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
