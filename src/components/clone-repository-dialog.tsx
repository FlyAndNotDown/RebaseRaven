import { GitCloneForm } from "./git-clone-form";
import { P4CloneForm } from "./p4-clone-form";
import { t, useTranslation } from "@/i18n";
import { useState } from "react";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Dialog, DialogContent } from "@/components/ui/dialog";

export interface CloneFormProps {
  cloning: boolean;
  setCloning: (cloning: boolean) => void;
  onOpenChange: (open: boolean) => void;
}

export function CloneRepositoryDialog({
  open: isOpen,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {

  const [cloning, setCloning] = useState(false);
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (cloning) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-xl" showCloseButton={!cloning}>
        {/* The form unmounts when the dialog closes, so every open starts empty. */}
        {isOpen ? <CloneForm cloning={cloning} setCloning={setCloning} onOpenChange={onOpenChange} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CloneForm({
  cloning,
  setCloning,
  onOpenChange,
}: {
  cloning: boolean;
  setCloning: (cloning: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  useTranslation();
  const [kind, setKind] = useState<"git" | "perforce">("git");
  return (
    <div>
      <SegmentedControl
        label={t("desktop.cloneRepositoryDialog.repository_kind")}
        value={kind}
        disabled={cloning}
        className="mb-4 w-fit"
        onChange={setKind}
        options={[
          { value: "git", label: "Git" },
          { value: "perforce", label: "Perforce" },
        ]}
      />
      {kind === "git" ? (
        <GitCloneForm cloning={cloning} setCloning={setCloning} onOpenChange={onOpenChange} />
      ) : (
        <P4CloneForm cloning={cloning} setCloning={setCloning} onOpenChange={onOpenChange} />
      )}
    </div>
  );
}
