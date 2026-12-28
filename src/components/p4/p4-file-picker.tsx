import { useMemo } from "react";
import { FileStatusIcon } from "@/components/p4/file-status-icon";
import { ShelfFilePath } from "@/components/p4/p4-path-labels";
import { PathLabel } from "@/components/path-label";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Label } from "@/components/ui/label";
import { useTranslation } from "@/i18n";
import { p4ActionStatus, sharedDepotDirectory } from "@/lib/p4";
import { useFileWindow } from "@/lib/use-file-window";
import type { P4File } from "@/types/p4";

export function P4FilePicker({ files, picked, disabled, onChange, previewPath, onPreview }: {
  files: P4File[];
  picked: ReadonlySet<string>;
  disabled: boolean;
  previewPath?: string;
  onPreview?: (path: string) => void;
  onChange: (paths: Set<string>) => void;
}) {
  const { t } = useTranslation();
  const { viewportRef, visible, padding } = useFileWindow(files, 32);
  const directory = useMemo(() => sharedDepotDirectory(files), [files]);
  const all = files.length > 0 && picked.size === files.length;

  function toggle(path: string, checked: boolean) {
    const next = new Set(picked);
    if (checked) next.add(path);
    else next.delete(path);
    onChange(next);
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-md border">
      <div className="flex min-h-9 items-center gap-3 border-b bg-muted/30 px-3">
        <Label className="shrink-0 text-xs tabular-nums">
          <Checkbox aria-label={t("p4.selectAllFiles")} checked={all || (picked.size ? "indeterminate" : false)} disabled={disabled}
            onCheckedChange={checked => onChange(new Set(checked ? files.map(file => file.depotPath) : []))} />
          <span aria-live="polite">{t("p4.shelves.selected", { count: picked.size, total: files.length })}</span>
        </Label>
        {directory && <PathLabel path={directory} className="ml-auto text-[11px] text-muted-foreground" />}
      </div>
      <ScrollArea type="auto" scrollbars="vertical" gutter={false} viewportRef={viewportRef} viewportClassName="max-h-[30vh]">
        <div style={padding}>
          {visible.map(file => (
            onPreview ? (
              <div key={file.depotPath} className="flex h-8 items-center gap-2 px-3 hover:bg-muted/50">
                <Checkbox aria-label={file.depotPath} checked={picked.has(file.depotPath)} disabled={disabled}
                  onCheckedChange={checked => toggle(file.depotPath, checked === true)} />
                <button type="button" title={file.depotPath} aria-current={previewPath === file.depotPath}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 text-left aria-[current=true]:bg-muted"
                  onClick={() => onPreview(file.depotPath)}>
                  <FileStatusIcon status={p4ActionStatus(file.action)} />
                  <ShelfFilePath path={file.depotPath} directory={directory} />
                </button>
              </div>
            ) : <Label key={file.depotPath} className="h-8 px-3 py-1 font-normal hover:bg-muted/50">
              <Checkbox aria-label={file.depotPath} checked={picked.has(file.depotPath)} disabled={disabled}
                onCheckedChange={checked => toggle(file.depotPath, checked === true)} />
              <FileStatusIcon status={p4ActionStatus(file.action)} />
              <ShelfFilePath path={file.depotPath} directory={directory} />
            </Label>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}
