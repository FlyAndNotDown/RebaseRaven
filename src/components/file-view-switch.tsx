import { ContactRoundIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useTranslation } from "@/i18n";

export type FileView = "browse" | "history";

export function AuthorToggle({ visible, onChange }: { visible: boolean; onChange: (visible: boolean) => void }) {
  const { t } = useTranslation();
  const label = t("git-files.blameToggle");
  return <HoverTip label={label}>
    <Button type="button" size="icon-xs" variant={visible ? "secondary" : "ghost"}
      aria-label={label} aria-pressed={visible} onClick={() => onChange(!visible)}>
      <ContactRoundIcon />
    </Button>
  </HoverTip>;
}

export function FileViewSwitch({ value, onChange }: { value: FileView; onChange: (view: FileView) => void }) {
  const { t } = useTranslation();
  return (
    <SegmentedControl
      label={t("git-files.fileView")}
      value={value}
      onChange={onChange}
      options={[
        { value: "browse", label: t("git-files.file") },
        { value: "history", label: t("git-files.history") },
      ]}
    />
  );
}
