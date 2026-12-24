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
import { Textarea } from "@/components/ui/textarea";
import { t, useTranslation } from "@/i18n";

export type RevertRequest = { paths: string[]; wipe: string[]; changeId?: string };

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
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  changeId: string;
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
          <Button type="button" variant="destructive" onClick={onConfirm}>{t("p4.delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RevertDialog({
  request,
  busy,
  onOpenChange,
  onConfirm,
}: {
  request: RevertRequest | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<boolean>;
}) {
  useTranslation();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const restored = request?.paths.length ?? 0;
  const wiped = request?.wipe.length ?? 0;
  const count = restored + wiped;
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !running.current && onOpenChange(open)}>
      <DialogContent className="sm:max-w-md" showCloseButton={!working}>
        <DialogHeader>
          <DialogTitle>{request?.changeId
            ? t("p4.changeDialog.revertTitle", { id: request.changeId === "default" ? t("p4.defaultChange") : request.changeId })
            : t("p4.revertTitle", { count })}</DialogTitle>
          <DialogDescription>
            {request?.changeId
              ? t("p4.changeDialog.revertDescription", { count })
              : wiped === 0
              ? t("p4.thisDiscardsTheOpenedChangesAndRestoresTheHaveRevisionAShelfOnTheServerIsLeftInPlace")
              : restored === 0
                ? t("p4.thisRemovesTheAddedFilesFromTheChangelistAndDeletesThemFromDisk")
                : t("p4.addedFilesAreDeletedFromDiskOtherOpenedFilesGoBackToTheRevisionYouHave")}
          </DialogDescription>
        </DialogHeader>
        {failed ? <p role="alert" className="text-sm text-destructive">{t("p4.changeDialog.revertFailed")}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={working} onClick={() => onOpenChange(false)}>{t("p4.cancel")}</Button>
          <Button type="button" variant="destructive" disabled={busy || working || count === 0} onClick={async () => {
            if (busy || running.current || count === 0) return;
            running.current = true;
            setWorking(true);
            setFailed(false);
            try {
              if (!await onConfirm()) setFailed(true);
            } finally {
              running.current = false;
              setWorking(false);
            }
          }}>{working ? <Loader2Icon className="animate-spin" /> : null}{t(working ? "p4.reverting" : "p4.revert")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
