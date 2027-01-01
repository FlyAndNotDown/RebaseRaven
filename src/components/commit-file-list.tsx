import { ScrollArea } from "@/components/ui/scroll-area";
import { HoverTip } from "@/components/ui/tooltip";
import { t, useTranslation } from "@/i18n";
import { FileStatusIcon, gitFileLabel } from "@/components/file-status-icon";
import { useFileWindow } from "@/lib/use-file-window";
import { cn } from "@/lib/utils";
import type { CommitFile } from "@/types/git";

export function CommitFileList({ files, selectedPath, onSelect, className }: {
  files: CommitFile[];
  selectedPath?: string | null;
  onSelect: (path: string) => void;
  className?: string;
}) {
  useTranslation();
  const { viewportRef, visible, offset, padding } = useFileWindow(files, 24);
  return (
    <ScrollArea className={cn("min-h-0 min-w-0 flex-1", className)} viewportRef={viewportRef}>
      <ul className="mx-1 my-1" style={padding}>
        {visible.map((file, index) => (
          <li key={file.path} aria-posinset={offset + index + 1} aria-setsize={files.length}>
            <HoverTip label={gitFileLabel(file, t)}>
              <button
                type="button"
                className={cn(
                  "flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-muted/70",
                  selectedPath === file.path && "bg-muted",
                )}
                onClick={() => onSelect(file.path)}
              >
                <FileStatusIcon status={file.kind} />
                <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                {file.binary ? <span className="shrink-0 text-muted-foreground">{t("git-files.binary")}</span> : null}
              </button>
            </HoverTip>
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}
