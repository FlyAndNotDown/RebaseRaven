import { t, useTranslation } from "@/i18n";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { VcsIcon } from "@/components/vcs-icon";
import { disambiguateRepoLabels } from "@/lib/format";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { cn } from "@/lib/utils";
import type { AppTab, RepoTab } from "@/state/session";

type StripTab = Pick<RepoTab, "id" | "path" | "vcs"> & { label: string };

function repositoryTabs(allTabs: AppTab[]): StripTab[] {
  const repos = allTabs.filter(tab => tab.kind === "repo");
  const labels = disambiguateRepoLabels(repos);
  return repos.map(({ id, path, vcs, name }) => ({
    id, path, vcs, label: vcs === "perforce" ? name : labels.get(id) ?? name,
  }));
}

function visibleTabCount(nodes: HTMLCollection, width: number, activeIndex: number) {
  const gap = 4;
  const moreWidth = 56;
  const plusWidth = 32;
  const dragReserve = 32;
  // Left padding and the gaps before the welcome button and the window drag area.
  const available = width - plusWidth - dragReserve - 3 * gap;
  const widthAt = (index: number) => nodes[index].getBoundingClientRect().width;
  const prefixWidths = [0];
  for (let index = 0; index < nodes.length; index += 1) {
    const used = prefixWidths[index] + (index > 0 ? gap : 0) + widthAt(index);
    const overflowSpace = index < nodes.length - 1 ? gap + moreWidth : 0;
    if (index > 0 && used + overflowSpace > available) break;
    prefixWidths.push(used);
  }
  let count = prefixWidths.length - 1;
  if (activeIndex >= count && count > 1) {
    // An overflow selection replaces the last visible tab and may be wider.
    const beforeActive = available - widthAt(activeIndex) - moreWidth - 2 * gap;
    while (count > 1 && prefixWidths[count - 1] > beforeActive) count -= 1;
  }
  return count;
}

export const TabStrip = memo(function TabStrip({
  tabs: allTabs,
  activeTabId,
  setActiveTab,
  closeTab,
  reorderTabs,
  onOpenWelcome,
}: {
  tabs: AppTab[];
  activeTabId: string;
  setActiveTab: (id: string) => void;
  closeTab: (id: string) => void;
  reorderTabs: (fromId: string, toId: string, place: "before" | "after") => void;
  onOpenWelcome: () => void;
}) {
  useTranslation();
  const tabs = useMemo(() => repositoryTabs(allTabs), [allTabs]);
  const activeIndex = tabs.findIndex(tab => tab.id === activeTabId);
  const measurements = useMemo(() => tabs.map(({ id, label }) => (
    // Match the button padding, icon, gap and close control without mounting hidden buttons.
    <span key={id} className="max-w-52 shrink-0 truncate px-7 text-sm">{label}</span>
  )), [tabs]);
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; startX: number; active: boolean } | null>(null);
  const reorderTabsRef = useRef(reorderTabs);
  const [visibleCount, setVisibleCount] = useState(1);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  useLayoutEffect(() => {
    reorderTabsRef.current = reorderTabs;
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const update = () => setVisibleCount(
      visibleTabCount(measure.children, container.getBoundingClientRect().width, activeIndex),
    );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [tabs, activeIndex]);

  useEffect(() => {
    function dropTargetAt(clientX: number): { id: string; place: "before" | "after" } | null {
      const nodes = stripRef.current
        ? Array.from(stripRef.current.querySelectorAll<HTMLElement>("[data-tab-id]"))
        : [];
      if (nodes.length === 0) return null;
      for (const node of nodes) {
        const id = node.dataset.tabId;
        if (!id) continue;
        const rect = node.getBoundingClientRect();
        if (clientX < rect.left + rect.width / 2) {
          return { id, place: "before" };
        }
      }
      const lastId = nodes[nodes.length - 1]?.dataset.tabId;
      return lastId ? { id: lastId, place: "after" } : null;
    }

    function onPointerMove(event: globalThis.PointerEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.active && Math.abs(event.clientX - drag.startX) < 6) return;
      if (!drag.active) {
        drag.active = true;
        setDraggingId(drag.id);
      }
      const target = dropTargetAt(event.clientX);
      if (target && target.id !== drag.id) {
        reorderTabsRef.current(drag.id, target.id, target.place);
      }
    }

    function endDrag() {
      if (!dragRef.current) {
        setDraggingId((current) => (current == null ? current : null));
        return;
      }
      dragRef.current = null;
      setDraggingId(null);
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    };
  }, []);

  const visible = tabs.slice(0, visibleCount);
  if (activeIndex >= visibleCount && visibleCount > 0) {
    visible[visibleCount - 1] = tabs[activeIndex];
  }
  const hiddenCount = tabs.length - visible.length;

  function handleTabPointerDown(tabId: string, event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    dragRef.current = { id: tabId, startX: event.clientX, active: false };
    setActiveTab(tabId);
  }

  return (
    <div ref={containerRef} className="relative flex h-full min-w-0 flex-1">
      <div
        ref={measureRef}
        className="pointer-events-none invisible absolute flex items-center gap-1"
        aria-hidden
      >
        {measurements}
      </div>
      <div
        ref={stripRef}
        className={cn("flex h-full w-full min-w-0 items-center gap-1 pl-1", draggingId && "select-none")}
      >
        {visible.map((tab) => (
          <TabButton
            key={tab.id}
            tab={tab}
            active={tab.id === activeTabId}
            dragging={tab.id === draggingId}
            onSelect={() => setActiveTab(tab.id)}
            onClose={() => closeTab(tab.id)}
            onPointerDown={(event) => handleTabPointerDown(tab.id, event)}
          />
        ))}
        {hiddenCount > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="shrink-0 px-1.5">
                {hiddenCount}
                <ChevronDownIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-52">
              <HiddenTabs tabs={tabs} visible={visible} setActiveTab={setActiveTab} closeTab={closeTab} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 shrink-0 text-muted-foreground"
              aria-label={t("desktop.appHeader.welcome")}
              onClick={onOpenWelcome}
            >
              <PlusIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("desktop.appHeader.welcome")}</TooltipContent>
        </Tooltip>
        <div
          className="h-full min-h-9 min-w-8 flex-1"
          data-tauri-drag-region
          onDoubleClick={() => void getCurrentWindow().toggleMaximize()}
        />
      </div>
    </div>
  );
});

function HiddenTabs({
  tabs,
  visible,
  setActiveTab,
  closeTab,
}: {
  tabs: StripTab[];
  visible: StripTab[];
  setActiveTab: (id: string) => void;
  closeTab: (id: string) => void;
}) {
  const shown = new Set(visible);
  return tabs.filter(tab => !shown.has(tab)).map(({ id, label, vcs }) => (
    <DropdownMenuItem key={id} className="gap-2" onClick={() => setActiveTab(id)}>
      <VcsIcon vcs={vcs} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <button
        type="button"
        className="flex size-4 items-center justify-center rounded-sm hover:bg-muted"
        aria-label={t("common.closeNamed", { name: label })}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          closeTab(id);
        }}
      >
        <XIcon className="size-3" />
      </button>
    </DropdownMenuItem>
  ));
}

function TabButton({
  tab,
  active,
  dragging,
  onSelect,
  onClose,
  onPointerDown,
}: {
  tab: StripTab;
  active: boolean;
  dragging: boolean;
  onSelect: () => void;
  onClose: () => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  function handleAuxClick(event: MouseEvent<HTMLButtonElement>) {
    if (event.button === 1) {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          data-tab-id={tab.id}
          onPointerDown={onPointerDown}
          className={cn(
            "group flex h-8 max-w-52 shrink-0 items-center rounded-md pr-1 text-sm cursor-grab touch-none",
            dragging && "cursor-grabbing opacity-60",
            active
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          <button
            type="button"
            onClick={onSelect}
            onAuxClick={handleAuxClick}
            className="flex min-w-0 flex-1 items-center gap-1.5 px-2"
          >
            <VcsIcon vcs={tab.vcs} className="size-3.5 shrink-0" />
            <span className="truncate">{tab.label}</span>
          </button>
          <button
            type="button"
            className={cn(
              "flex size-4 items-center justify-center rounded-sm hover:bg-background/80",
              active
                ? "opacity-100"
                : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100",
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onClose}
            aria-label={t("common.closeNamed", { name: tab.label })}
          >
            <XIcon className="size-3" />
          </button>
        </div>
      </TooltipTrigger>
      <TooltipContent>{tab.path}</TooltipContent>
    </Tooltip>
  );
}
