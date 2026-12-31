import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon, CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { useTranslation } from "@/i18n";
import { SHORTCUTS, formatCombo, isComposingKey, isEditableTarget, matchesCombo } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { usePaletteCommands, type Command, type PalettePage } from "./use-palette-commands";
import { usePaletteResults } from "./use-palette-results";

/** Global shortcuts and palette rows use the same actions, even when the palette is closed. */
export function CommandCenter() {
  const catalog = usePaletteCommands();
  const { commands, openPanel, setOpenPanel } = catalog;

  const commandsRef = useRef(commands);
  const panelRef = useRef(openPanel);
  useLayoutEffect(() => {
    commandsRef.current = commands;
    panelRef.current = openPanel;
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const otherDialog = panelRef.current !== "palette" && document.querySelector('[role="dialog"]') !== null;
      if (SHORTCUTS.palette.some((combo) => matchesCombo(event, combo))) {
        if (otherDialog) return;
        event.preventDefault();
        setOpenPanel(panelRef.current === "palette" ? null : "palette");
        return;
      }
      if (otherDialog || panelRef.current === "palette" || isEditableTarget(event.target)) return;
      for (const command of commandsRef.current) {
        if (!command.shortcut) continue;
        if (!SHORTCUTS[command.shortcut].some((combo) => matchesCombo(event, combo))) continue;
        event.preventDefault();
        command.run();
        return;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setOpenPanel]);

  return (
    <Dialog open={openPanel === "palette"} onOpenChange={open => setOpenPanel(open ? "palette" : null)}>
      {openPanel === "palette" && <PaletteBody key={catalog.activeTabId} catalog={catalog} />}
    </Dialog>
  );
}

type Screen = {
  page?: PalettePage;
  query: string;
  active: number;
  previous?: Screen;
};

const pageLabels = {
  all: "desktop.commandPalette.all",
  branches: "desktop.commandPalette.switchBranch",
  commits: "desktop.commandPalette.findCommit",
  repositories: "desktop.commandPalette.switchRepository",
};
const placeholders = {
  all: "desktop.commandPalette.searchCommands",
  branches: "desktop.commandPalette.searchBranches",
  commits: "desktop.commandPalette.searchCommits",
  repositories: "desktop.commandPalette.searchRepositories",
};

// A single group heading replaces the repeated category at the end of every row.
function byGroup(items: Command[]) {
  const groups = new Map<string, Command[]>();
  for (const item of items) {
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }
  return Array.from(groups.values()).flat();
}

function PaletteBody({ catalog }: { catalog: ReturnType<typeof usePaletteCommands> }) {
  const { t } = useTranslation();
  const [screen, setScreen] = useState<Screen>({ query: "", active: 0 });
  const { page, query, active, previous } = screen;
  const { results, empty, current, loading } = usePaletteResults(catalog, page, query);
  const items = useMemo(() => query.trim() ? results : byGroup(results), [query, results]);
  const showGroups = !query.trim() || page === "branches" || page === "repositories";
  const index = Math.min(active, Math.max(0, items.length - 1));
  const selected = items[index];
  const opener = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = () => catalog.setOpenPanel(null);

  useLayoutEffect(() => {
    if (index === 0) {
      if (list.current) list.current.scrollTop = 0;
    } else {
      activeRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [index, page, query, selected?.id]);

  function back() {
    if (!previous) return close();
    setScreen(previous);
    input.current?.focus();
  }

  function choose(command: Command) {
    if (command.page) {
      setScreen({ page: command.page, query: "", active: 0, previous: screen });
      input.current?.focus();
    } else {
      close();
      command.run();
    }
  }

  function search(value: string, composing: boolean) {
    // Accept pasted or typed combinations such as "git switch feature/sidebar".
    if (!composing && (!page || page === "all")) {
      const text = value.trimStart();
      for (const command of catalog.commands) {
        if (!command.page) continue;
        const prefixes = [command.label, command.id.replace(/-/g, " ")];
        if (command.page === "branches") prefixes.push("checkout", "git checkout", "git switch", "switch to");
        if (command.page === "commits") prefixes.push("commit", "git log");
        const prefix = prefixes.find(name => text.toLowerCase().startsWith(name.toLowerCase() + " "));
        if (prefix) {
          setScreen({ page: command.page, query: text.slice(prefix.length).trimStart(), active: 0,
            previous: { ...screen, query: prefix, active: 0 } });
          return;
        }
      }
    }
    setScreen({ ...screen, query: value, active: 0 });
  }

  return (
    <DialogContent showCloseButton={false} aria-describedby={undefined}
      onOpenAutoFocus={event => {
        event.preventDefault();
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        input.current?.focus();
      }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        // A command may already have moved focus into another dialog.
        if (document.activeElement === document.body) opener.current?.focus({ preventScroll: true });
      }}
      onEscapeKeyDown={event => {
        if (isComposingKey(event)) event.preventDefault();
        else if (previous) { event.preventDefault(); back(); }
      }}
      className="top-[14%] translate-y-0 gap-0 overflow-hidden p-0 shadow-xl sm:max-w-[34rem]">
      <DialogTitle className="sr-only">{t("desktop.commandPalette.command_palette")}</DialogTitle>
      <div className="flex max-h-[min(30rem,74vh)] flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b px-4">
          {page ? (
            <Button variant="secondary" size="xs" className="-ml-1 max-w-[50%]" onClick={back}
              aria-label={t("desktop.commandPalette.back")}>
              <ChevronLeftIcon /><span className="truncate">{t(pageLabels[page])}</span>
            </Button>
          ) : <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          <input
            ref={input}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            placeholder={t(placeholders[page ?? "all"])}
            role="combobox"
            aria-label={t(page ? pageLabels[page] : "desktop.commandPalette.command")}
            aria-controls={listId}
            aria-expanded
            aria-autocomplete="list"
            aria-activedescendant={selected ? `${listId}-${index}` : undefined}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            onChange={event => search(event.target.value, (event.nativeEvent as InputEvent).isComposing)}
            onKeyDown={event => {
              if (isComposingKey(event.nativeEvent)) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setScreen({ ...screen, active: (index + step + items.length) % Math.max(1, items.length) });
              } else if (event.key === "Backspace" && !query && previous) {
                event.preventDefault();
                back();
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (selected) choose(selected);
              }
            }}
          />
          <button type="button" onClick={back} className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t(previous ? "desktop.commandPalette.back" : "common.close")}>
            <Kbd className="bg-transparent text-[11px] text-inherit ring-1 ring-border">{t("desktop.commandPalette.escape")}</Kbd>
          </button>
        </div>
        <div id={listId} ref={list} role="listbox" aria-busy={loading}
          aria-label={t("desktop.welcomeScreen.commands")} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {!items.length && <p role="status" className="px-3 py-7 text-center text-sm text-muted-foreground">{empty}</p>}
          {items.map((item, i) => {
            const first = showGroups && items[i - 1]?.group !== item.group;
            const branch = item.target === "local" || item.target === "remote";
            const Icon = item.icon;
            return (
              <Fragment key={item.id}>
                {first && item.group && (
                  <div role="presentation" className="flex h-7 items-center justify-between gap-3 px-2.5 text-xs font-medium text-muted-foreground">
                    {item.group}
                    {i === 0 && page === "branches" && current && (
                      <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-normal">
                        <span className="shrink-0">{t("desktop.commandPalette.current")}</span>
                        <RefLabel value={current} />
                      </span>
                    )}
                  </div>
                )}
                {first && !item.group && <div className="mx-2 my-1.5 border-t" role="presentation" />}
                <button
                  id={`${listId}-${i}`}
                  ref={i === index ? activeRef : undefined}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={i === index}
                  aria-label={branch ? t(item.target === "remote" ? "desktop.commandPalette.checkoutBranch" : "desktop.commandPalette.switchTo", { name: item.label }) : undefined}
                  className={cn("flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm",
                    i === index && "bg-muted")}
                  onMouseMove={() => { if (i !== index) setScreen({ ...screen, active: i }); }}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => choose(item)}
                >
                  <Icon className={cn("size-4 shrink-0", i === index ? "text-foreground" : "text-foreground/70")} aria-hidden />
                  {branch ? <RefLabel value={item.label} branch /> : <span className="truncate" title={item.target ? item.label : undefined}>{item.label}</span>}
                  {item.detail && <span title={item.detail} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{item.detail}</span>}
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground">
                    {item.hash && <RefLabel value={item.hash} hash />}
                    {item.shortcut && <Kbd className="bg-foreground/5 text-[11px] text-foreground/75">{formatCombo(SHORTCUTS[item.shortcut][0])}</Kbd>}
                    {item.page && <ChevronRightIcon className="size-3.5" aria-hidden />}
                  </span>
                </button>
              </Fragment>
            );
          })}
        </div>
        {selected && <div className="flex h-9 shrink-0 items-center justify-end gap-4 border-t px-4 text-[11px] text-muted-foreground" aria-hidden>
          <span className="flex items-center gap-1"><ArrowUpIcon className="size-3" /><ArrowDownIcon className="size-3" />{t("desktop.commandPalette.choose")}</span>
          <span className="flex items-center gap-1.5"><CornerDownLeftIcon className="size-3.5" />
            {t(selected.page ? "desktop.commandPalette.next" : selected.target === "commit" ? "common.open"
              : selected.target ? "desktop.commandPalette.switch" : "desktop.commandPalette.run")}
          </span>
        </div>}
      </div>
    </DialogContent>
  );
}

function RefLabel({ value, branch, hash }: { value: string; branch?: boolean; hash?: boolean }) {
  return <Badge variant="secondary" title={value} className={cn(
    "min-w-0 shrink rounded-sm bg-foreground/7 px-1.5 font-mono text-[11px] font-normal text-foreground/80",
    branch && "h-[22px] bg-foreground/5 text-xs font-medium text-foreground",
  )}>
    <span className="truncate">{hash ? value.slice(0, 7) : value}</span>
  </Badge>;
}
