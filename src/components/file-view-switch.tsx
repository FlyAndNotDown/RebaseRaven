import { SegmentedControl } from "@/components/ui/segmented-control";
import { useTranslation } from "@/i18n";

export type FileView = "browse" | "history";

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
