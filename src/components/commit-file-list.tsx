import { FolderOpenIcon, SquarePenIcon } from "lucide-react";
import { ContextMenuContent, ContextMenuItem, ContextMenuTrigger, LazyContextMenu } from "@/components/ui/context-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { t, useTranslation } from "@/i18n";
import { fileKindClass, fileKindLabel } from "@/lib/file-kind";
import { useFileWindow } from "@/lib/use-file-window";
import { cn } from "@/lib/utils";
import type { CommitFile } from "@/types/git";

export function CommitFileList({ files, selectedPath, onSelect, onOpenEditor, onReveal, className }: {
  files: CommitFile[];
  selectedPath?: string | null;
  onSelect: (path: string) => void;
  onOpenEditor?: (path: string) => void;
  onReveal?: (path: string) => void;
  className?: string;
}) {
  useTranslation();
  const { viewportRef, visible, offset, padding } = useFileWindow(files, 24);
  return (
    <ScrollArea className={cn("min-h-0 min-w-0 flex-1", className)} viewportRef={viewportRef}>
      <ul className="mx-1 my-1" style={padding}>
        {visible.map((file, index) => (
          <li key={file.path} aria-posinset={offset + index + 1} aria-setsize={files.length}>
            <LazyContextMenu content={() => <ContextMenuContent>
              {onOpenEditor && file.kind !== "deleted" && <ContextMenuItem onSelect={() => onOpenEditor(file.path)}>
                <SquarePenIcon />{t("git.ui.open_in_editor")}
              </ContextMenuItem>}
              {onReveal && <ContextMenuItem onSelect={() => onReveal(file.path)}>
                <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}
              </ContextMenuItem>}
            </ContextMenuContent>}>
              <ContextMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                "flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-muted/70",
                selectedPath === file.path && "bg-muted",
              )}
              onClick={() => onSelect(file.path)}
              onDoubleClick={file.kind !== "deleted" && onOpenEditor ? () => onOpenEditor(file.path) : undefined}
            >
              <span className={cn("w-3 shrink-0 font-mono text-[11px] font-medium", fileKindClass(file.kind))}>
                {fileKindLabel(file.kind)}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
              {file.binary ? <span className="shrink-0 text-muted-foreground">{t("git-files.binary")}</span> : null}
            </button>
              </ContextMenuTrigger>
            </LazyContextMenu>
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}
