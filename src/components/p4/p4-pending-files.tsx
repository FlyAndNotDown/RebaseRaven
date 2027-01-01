import { ChangeFilePath, changeFilePaths } from "./p4-path-labels";
import { useMemo, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { PendingDragFile } from "@/state/p4-mutations";
import type { P4File, P4RevertFile } from "@/types/p4";
import { FileStatusIcon, fileStatusLabel } from "@/components/file-status-icon";
import { FileStatusTip, fileStatusText } from "@/components/p4/file-status-tip";
import { LazyContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { HoverTip } from "@/components/ui/tooltip";
import { useTranslation } from "@/i18n";
import { p4FileStatus } from "@/lib/p4";
import { cn } from "@/lib/utils";
import { useWindowedRows } from "@/lib/use-windowed-rows";

const FILE_ROW_HEIGHT = 24;

export type PendingFile = Pick<P4File, "depotPath" | "action" | "rev" | "shelved" | "status" | "detail">;

export function openedFile(change: string, entry: PendingFile): P4RevertFile {
  return { change, path: entry.depotPath, action: entry.action, rev: entry.rev };
}

export function indexPendingRows(groups: { id: string; files: PendingFile[] }[]) {
  const ordered: string[] = [];
  const rows = new Map<string, { index: number; file: PendingDragFile; entry: PendingFile }>();
  for (const { id, files } of groups) {
    for (const entry of files) {
      const file = { change: id, path: entry.depotPath, shelved: entry.shelved };
      const key = rowKey(file);
      rows.set(key, { file, entry, index: ordered.length });
      ordered.push(key);
    }
  }

  function selected(picked: ReadonlySet<string>) {
    return [...picked].flatMap(key => rows.get(key) ?? []).sort((a, b) => a.index - b.index);
  }

  function openedSelection(picked: ReadonlySet<string>, file: PendingDragFile, entry: PendingFile) {
    if (picked.size < 2 || !picked.has(rowKey(file))) return [openedFile(file.change, entry)];
    return selected(picked).filter(row => !row.file.shelved)
      .map(row => openedFile(row.file.change, row.entry));
  }

  return { ordered, rows, selected, openedSelection };
}

export function PendingFiles({
  changeId,
  files,
  viewport,
  picked,
  selectedPath,
  selectedShelved,
  className,
  onSelect,
  onPointerDown,
  onContextMenu,
  menu,
}: {
  changeId: string;
  files: PendingFile[];
  viewport?: HTMLDivElement | null;
  picked: ReadonlySet<string>;
  selectedPath: string | null;
  selectedShelved: boolean;
  className: string;
  onSelect: (event: MouseEvent, path: string) => void;
  onPointerDown: (event: ReactPointerEvent, file: PendingDragFile) => void;
  onContextMenu?: (file: PendingDragFile) => void;
  menu?: (entry: PendingFile, file: PendingDragFile) => ReactNode;
}) {
  const { t } = useTranslation();
  const labels = useMemo(() => changeFilePaths(files), [files]);
  const windowed = useWindowedRows(files.length, FILE_ROW_HEIGHT, 12, 800, viewport);
  const virtual = viewport !== undefined;
  const visible = virtual ? files.slice(windowed.start, windowed.end) : files;
  return <div ref={virtual ? windowed.viewportRef : undefined}>
    {virtual && windowed.before > 0 ? <div aria-hidden style={{ height: windowed.before }} /> : null}
    {visible.map((file) => {
    const drag = { change: changeId, path: file.depotPath, shelved: file.shelved };
    const status = p4FileStatus(file);
    const active =
      picked.size > 0
        ? picked.has(rowKey(drag))
        : file.depotPath === selectedPath && file.shelved === selectedShelved;
    const row = (
      <button
        type="button"
        className={cn(
          "flex h-6 w-full cursor-grab items-center gap-2 rounded-md pr-2 text-left text-xs hover:bg-muted/70",
          className,
          active && "bg-muted",
        )}
        onClick={(event) => onSelect(event, file.depotPath)}
        onPointerDown={(event) => onPointerDown(event, drag)}
        onContextMenu={() => onContextMenu?.(drag)}
      >
        <FileStatusIcon status={status} />
        <ChangeFilePath path={file.depotPath} label={labels.get(file.depotPath)} />
      </button>
    );
    const text = fileStatusText(file.depotPath, file.detail, fileStatusLabel(status, t) || file.action);
    const tip = text ? <FileStatusTip text={text} /> : undefined;
    const key = `${file.depotPath}:${file.shelved ? "shelf" : "open"}`;
    if (menu) {
      return (
        <LazyContextMenu key={key} content={() => menu(file, drag)}>
          <HoverTip className="max-w-lg" label={tip}>
            <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
          </HoverTip>
        </LazyContextMenu>
      );
    }
    return (
      <HoverTip key={key} className="max-w-lg" label={tip}>
        {row}
      </HoverTip>
    );
    })}
    {virtual && windowed.after > 0 ? <div aria-hidden style={{ height: windowed.after }} /> : null}
  </div>;
}

export function rowKey(file: PendingDragFile) {
  return `${file.change}\n${file.path}\n${file.shelved ? "1" : "0"}`;
}
