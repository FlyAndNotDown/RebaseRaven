import { filePlacement, type PendingDragFile } from "@/state/p4-mutations";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { indexPendingRows, rowKey, type PendingFile } from "@/components/p4/p4-pending-files";
import type { useP4 } from "@/state/p4-context";
import type { useP4PendingExpansion } from "@/state/use-p4-pending-expansion";

export function usePendingSelection(
  p4: Pick<ReturnType<typeof useP4>, "busy" | "pending" | "pendingShelves" | "placeFiles">,
  expansion: ReturnType<typeof useP4PendingExpansion>,
  chooseFile: (id: string, path: string, shelved: boolean) => void,
) {
  const { openChanges, shelvedOpen, setExpanded, setShelvedOpen } = expansion;
  const [selection, setPicked] = useState<Set<string>>(() => new Set());
  const [dragKind, setDragKind] = useState<"open" | "shelf" | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const didDrag = useRef(false);
  const pointerDrag = useRef<(() => void) | null>(null);
  const { pending, pendingShelves } = p4;
  const index = useMemo(() => {
    const groups: { id: string; files: PendingFile[] }[] = [];
    for (const change of pending) {
      if (!openChanges.has(change.id)) continue;
      groups.push(change);
      const shelf = pendingShelves[change.id];
      if (shelvedOpen.has(change.id) && shelf?.status === "ready") {
        groups.push({ id: change.id, files: shelf.detail.files });
      }
    }
    return indexPendingRows(groups);
  }, [pending, pendingShelves, openChanges, shelvedOpen]);

  const picked = useMemo(() => {
    const visible = [...selection].filter(key => index.rows.has(key));
    return visible.length === selection.size ? selection : new Set(visible);
  }, [selection, index]);
  if (picked !== selection) setPicked(picked);
  const currentIndex = useRef(index);
  useLayoutEffect(() => {
    currentIndex.current = index;
    if (anchor.current && !index.rows.has(anchor.current)) anchor.current = null;
  }, [index]);

  function pickFile(event: MouseEvent, file: PendingDragFile) {
    if (didDrag.current) return;
    const key = rowKey(file);
    if (event.shiftKey && anchor.current) {
      const { ordered, rows } = index;
      const start = rows.get(anchor.current)?.index ?? -1;
      const end = rows.get(key)?.index ?? -1;
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        setPicked(new Set(ordered.slice(from, to + 1)));
        chooseFile(file.change, file.path, file.shelved);
        return;
      }
    }
    if (event.metaKey || event.ctrlKey) {
      setPicked(current => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    } else {
      setPicked(new Set([key]));
    }
    anchor.current = key;
    chooseFile(file.change, file.path, file.shelved);
  }

  useEffect(() => {
    return () => {
      pointerDrag.current?.();
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, []);

  function beginPointer(event: ReactPointerEvent, file: PendingDragFile) {
    if (event.button !== 0 || p4.busy) return;
    pointerDrag.current?.();
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let files: PendingDragFile[] | null = null;
    let lastZone: string | null = null;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!files) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dx * dx + dy * dy < 16) return;
        didDrag.current = true;
        const key = rowKey(file);
        const chosen = picked.has(key)
          ? index.selected(picked).map(row => row.file).filter(row => row.shelved === file.shelved)
          : [file];
        files = chosen.length > 0 ? chosen : [file];
        setDragKind(file.shelved ? "shelf" : "open");
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
      }
      const target = zoneAt(ev.clientX, ev.clientY);
      const zone = target && (target.shelf ? "shelf:" : "open:") + target.change;
      // Validate the selection once per zone, not once per pointer event.
      if (zone === lastZone) return;
      lastZone = zone;
      setDropTarget(target && filePlacement(files, target.change, target.shelf) ? zone : null);
    };

    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      stop();
      const target = ev.type === "pointerup" ? zoneAt(ev.clientX, ev.clientY) : null;
      setDragKind(null);
      setDropTarget(null);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.setTimeout(() => {
        didDrag.current = false;
      }, 0);
      if (!files || !target || !filePlacement(files, target.change, target.shelf)) return;
      if (files.some(row => !currentIndex.current.rows.has(rowKey(row)))) return;
      if (target.shelf) {
        setShelvedOpen((current) => new Set(current).add(target.change));
        setExpanded((current) => new Set(current ?? openChanges).add(target.change));
      }
      setPicked(new Set());
      void p4.placeFiles(files, target.change, target.shelf);
    };

    const stop = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      if (pointerDrag.current === stop) pointerDrag.current = null;
    };

    pointerDrag.current = stop;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
  }

  function selectForMenu(file: PendingDragFile) {
    const key = rowKey(file);
    if (picked.has(key)) return;
    setPicked(new Set([key]));
    anchor.current = key;
    chooseFile(file.change, file.path, file.shelved);
  }

  function selectedShelfPaths(file: PendingDragFile) {
    if (!picked.has(rowKey(file))) return [file.path];
    return index.selected(picked).map(row => row.file).filter(row => row.shelved && row.change === file.change).map(row => row.path);
  }

  return { picked, setPicked, didDrag, dragKind, dropTarget, pickFile, beginPointer, selectForMenu, selectedShelfPaths, openedSelection: index.openedSelection };
}

function zoneAt(x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  const zone = hit instanceof Element ? hit.closest("[data-drop]") : null;
  if (!(zone instanceof HTMLElement)) return null;
  const kind = zone.dataset.drop;
  const change = zone.dataset.change;
  if ((kind !== "open" && kind !== "shelf") || !change) return null;
  return { change, shelf: kind === "shelf" };
}
