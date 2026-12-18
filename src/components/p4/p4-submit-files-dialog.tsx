import { useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { SubmitFilesPreview, type SubmitFile } from "@/components/p4/submit-files-preview";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";

/** Lists the files about to be submitted, with the difference of the one being looked at. */
export function P4SubmitFilesDialog({
  files,
  busy,
  onConfirm,
  onClose,
}: {
  files: SubmitFile[];
  busy: boolean;
  onConfirm: (description: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [description, setDescription] = useState("");
  const [working, setWorking] = useState(false);
  const running = useRef(false);
  const blocked = busy || working;

  async function confirm() {
    if (blocked || running.current || !description.trim()) return;
    running.current = true;
    setWorking(true);
    try {
      if (await onConfirm(description.trim())) onClose();
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !blocked) onClose(); }}>
      <DialogContent className="flex h-[80vh] max-h-[44rem] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{t("p4.submitSelectedFiles")}</DialogTitle>
          <DialogDescription>{t("p4.submitsTheseFilesInANewChangelist")}</DialogDescription>
        </DialogHeader>
        <SubmitFilesPreview files={files} changeId="default">
          <Textarea
            value={description}
            disabled={blocked}
            autoFocus
            placeholder={t("p4.description")}
            onChange={(event) => setDescription(event.target.value)}
          />
        </SubmitFilesPreview>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={blocked} onClick={onClose}>{t("p4.cancel")}</Button>
          <Button type="button" disabled={blocked || !description.trim()} onClick={() => void confirm()}>
            {blocked ? <Loader2Icon className="animate-spin" /> : null}
            {blocked ? t("p4.submitting") : t("p4.submitChangelist")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
