import { joinRoot } from "@/lib/file-search";
import { t, useTranslation } from "@/i18n";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  AppWindowIcon,
  ArchiveIcon,
  ArrowUpFromLineIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  CopyIcon,
  FileIcon,
  FilePenIcon,
  FilePenLineIcon,
  FileSearchIcon,
  FileXIcon,
  FilesIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderTreeIcon,
  GitMergeIcon,
  HistoryIcon,
  ListIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FileSearchBar } from "@/components/file-search-bar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { HoverTip } from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  changeRows,
  ignoreExtensionPattern,
  ignorePathPattern,
  rangeBetween,
  type ChangeRow,
  type ChangeSection,
} from "@/lib/change-tree";
import { fileKindClass, fileKindLabel } from "@/lib/file-kind";
import { fileName, parentPath } from "@/lib/format";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { formatCombo, isComposingKey } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useGitPick } from "@/state/git-context";
import { resolveCommitEditor } from "@/state/commit-editor";
import type { FileStatus, WorkspaceSnapshot } from "@/types/git";

const ROW_HEIGHT = 28;
const SECTIONS: ChangeSection[] = ["unstaged", "staged"];
const SECTION_TITLE: Record<ChangeSection, string> = { unstaged: "git.ui.changes", staged: "git.ui.staged" };

type ListRow =
  | { kind: "section"; section: ChangeSection; count: number; open: boolean }
  | { kind: "empty"; section: ChangeSection }
  | ChangeRow;

type ChangeListSelection = { section: ChangeSection; paths: ReadonlySet<string>; anchor: string | null };

const CONTINUE_LABEL: Record<string, string> = {
  merge: "git.ui.continue_merge",
  rebase: "git.ui.continue_rebase",
  "cherry-pick": "git.ui.continue_cherry_pick",
  revert: "git.ui.continue_revert",
};

function headCommitMessage(snapshot: WorkspaceSnapshot) {
  const head = snapshot.headCommit;
  if (!head) return "";
  return head.body ? `${head.summary}\n\n${head.body}` : head.summary;
}

function plural(count: number, noun: string) {
  return t(noun === "file" ? "git.dynamic.fileCount" : "git.dynamic.changedFileCount", { count });
}

function rowKey(row: ListRow) {
  if (row.kind === "file") return `${row.section}:file:${row.file.path}`;
  if (row.kind === "dir") return `${row.section}:dir:${row.path}`;
  return `${row.section}:${row.kind}`;
}

/** Filtered file matches in display order, assuming everything is expanded. */
function computeChangeMatches(
  files: Record<ChangeSection, FileStatus[]>,
  tree: boolean,
  query: string,
  caseSensitive: boolean,
) {
  const needle = query.trim();
  const list: { section: ChangeSection; path: string }[] = [];
  if (!needle) return list;
  const lowered = needle.toLowerCase();
  const hit = (path: string) => (caseSensitive ? path.includes(needle) : path.toLowerCase().includes(lowered));
  for (const section of SECTIONS) {
    const filtered = files[section].filter((file) => hit(file.path));
    for (const row of changeRows(section, filtered, tree, new Set())) {
      if (row.kind === "file") list.push({ section, path: row.file.path });
    }
  }
  return list;
}
export function ChangesPane() {
  useTranslation();
  const {
    snapshot,
    changeSelection,
    prefs,
    selectChange,
    stage,
    unstage,
    discard,
    commit,
    commitAndPush,
    operationContinue,
    stashSave,
    ignorePaths,
    showFile,
    openRepoFile,
    revealRepoFile,
    openInEditor,
    openDifftool,
    runMergetool,
    updatePrefs,
    commitDraft,
    commitEditor,
    setCommitEditor,
    activeTabId,
  } = useGitPick([
    "snapshot",
    "commitDraft",
    "commitEditor",
    "setCommitEditor",
    "activeTabId",
    "changeSelection",
    "prefs",
    "selectChange",
    "stage",
    "unstage",
    "discard",
    "commit",
    "commitAndPush",
    "operationContinue",
    "stashSave",
    "ignorePaths",
    "showFile",
    "openRepoFile",
    "revealRepoFile",
    "openInEditor",
    "openDifftool",
    "runMergetool",
    "updatePrefs",
  ]);
  const operation = snapshot?.repo.operation ?? null;
  const editor = resolveCommitEditor({ snapshot, commitDraft, commitEditor });
  const { text: message, amend, preparedMessage } = editor;
  function setMessage(text: string) {
    setCommitEditor(activeTabId, { ...editor, text });
  }
  const [committing, setCommitting] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<string[] | null>(null);
  const [stashTarget, setStashTarget] = useState<string[] | null>(null);
  const [sectionOpen, setSectionOpen] = useState<Record<ChangeSection, boolean>>({
    unstaged: true,
    staged: true,
  });
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [selection, setSelection] = useState<ChangeListSelection>({
    section: "unstaged",
    paths: new Set(),
    anchor: null,
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCase, setSearchCase] = useState(false);
  const [matchIndex, setMatchIndex] = useState(0);
  const [searchCollapsed, setSearchCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [searchSectionsClosed, setSearchSectionsClosed] = useState<ReadonlySet<ChangeSection>>(() => new Set());
  const panelRef = useRef<HTMLDivElement>(null);
  const appliedMatch = useRef("");
  const tree = prefs.changesTree;
  const staged = snapshot?.status.staged;
  const unstaged = snapshot?.status.unstaged;
  const files = useMemo(
    () => ({ unstaged: unstaged ?? [], staged: staged ?? [] }),
    [staged, unstaged],
  );
  const searching = searchQuery.trim().length > 0;
  const filteredFiles = useMemo(() => {
    if (!searching) return files;
    const needle = searchQuery.trim();
    const lowered = needle.toLowerCase();
    const hit = (path: string) => (searchCase ? path.includes(needle) : path.toLowerCase().includes(lowered));
    return {
      unstaged: files.unstaged.filter((file) => hit(file.path)),
      staged: files.staged.filter((file) => hit(file.path)),
    };
  }, [files, searchCase, searchQuery, searching]);
  const conflicted = files.unstaged.some((file) => file.kind === "conflicted");

  const sectionRows = useMemo(
    () => ({
      unstaged: changeRows("unstaged", filteredFiles.unstaged, tree, searching ? searchCollapsed : collapsed),
      staged: changeRows("staged", filteredFiles.staged, tree, searching ? searchCollapsed : collapsed),
    }),
    [collapsed, filteredFiles, tree, searching, searchCollapsed],
  );
  const rows = useMemo(() => {
    const list: ListRow[] = [];
    for (const section of SECTIONS) {
      if (searching && filteredFiles[section].length === 0) continue;
      const open = searching ? !searchSectionsClosed.has(section) : sectionOpen[section];
      list.push({ kind: "section", section, count: filteredFiles[section].length, open });
      if (!open) continue;
      if (filteredFiles[section].length === 0) list.push({ kind: "empty", section });
      for (const row of sectionRows[section]) list.push(row);
    }
    return list;
  }, [filteredFiles, sectionOpen, sectionRows, searching, searchSectionsClosed]);
  // Visible files of each section in display order, for range selection and arrow keys.
  const order = useMemo(() => {
    const visible = (section: ChangeSection) => {
      const open = searching ? !searchSectionsClosed.has(section) : sectionOpen[section];
      return open
        ? sectionRows[section].flatMap((row) => (row.kind === "file" ? [row.file.path] : []))
        : [];
    };
    return { unstaged: visible("unstaged"), staged: visible("staged") };
  }, [sectionOpen, sectionRows, searching, searchSectionsClosed]);
  const matches = useMemo(
    // Count every filtered file, even inside collapsed sections or folders;
    // navigation reveals them, matching the pending-changelist search.
    () => (searching ? computeChangeMatches(files, tree, searchQuery, searchCase) : []),
    [searching, searchQuery, searchCase, files, tree],
  );
  const matchCount = matches.length;
  const activeMatch = matchCount > 0 ? matches[Math.min(matchIndex, matchCount - 1)] : undefined;
  const byPath = useMemo(
    () => ({
      unstaged: new Map(files.unstaged.map((file) => [file.path, file])),
      staged: new Map(files.staged.map((file) => [file.path, file])),
    }),
    [files],
  );
  const windowed = useWindowedRows(rows.length, ROW_HEIGHT);

  const activeSection: ChangeSection | null = changeSelection
    ? changeSelection.staged
      ? "staged"
      : "unstaged"
    : null;
  const isActive = (section: ChangeSection, path: string) =>
    activeSection === section && changeSelection?.path === path;
  const isSelected = (section: ChangeSection, path: string) =>
    (selection.section === section && selection.paths.has(path)) || isActive(section, path);
  const selectedIn = (section: ChangeSection) =>
    selection.section === section
      ? [...selection.paths].filter((path) => byPath[section].has(path))
      : [];
  /** The files a row action applies to: the selection when the row is part of it. */
  const targetsFor = (section: ChangeSection, path: string) => {
    const selected = selectedIn(section);
    return selected.length > 1 && selected.includes(path) ? selected : [path];
  };

  function computeMatches(query: string, caseSensitive: boolean) {
    return computeChangeMatches(files, tree, query, caseSensitive);
  }

  /** Expand the section and folders holding a match being navigated to. */
  function revealSearchMatch(query: string, caseSensitive: boolean, match: { section: ChangeSection; path: string } | undefined) {
    if (!match) return;
    setSearchSectionsClosed((current) => {
      if (!current.has(match.section)) return current;
      const next = new Set(current);
      next.delete(match.section);
      return next;
    });
    const needle = query.trim();
    const lowered = needle.toLowerCase();
    const hit = (path: string) => (caseSensitive ? path.includes(needle) : path.toLowerCase().includes(lowered));
    const expanded = changeRows(match.section, files[match.section].filter((file) => hit(file.path)), tree, new Set());
    const keys = expanded.flatMap((row) =>
      row.kind === "dir" && row.paths.includes(match.path) ? [`${match.section}:${row.path}`] : [],
    );
    if (keys.length) {
      setSearchCollapsed((current) => {
        if (!keys.some((key) => current.has(key))) return current;
        const next = new Set(current);
        for (const key of keys) next.delete(key);
        return next;
      });
    }
    setSelection({ section: match.section, paths: new Set([match.path]), anchor: match.path });
    void selectChange(match.path, match.section === "staged");
  }

  useEffect(() => {
    if (!searching || !activeMatch) return;
    const key = `${activeMatch.section}:${activeMatch.path}`;
    if (appliedMatch.current === key) return;
    const index = rows.findIndex(
      (row) => row.kind === "file" && row.section === activeMatch.section && row.file.path === activeMatch.path,
    );
    if (index < 0) return;
    appliedMatch.current = key;
    const viewport = windowed.viewport;
    if (!viewport) return;
    const top = index * ROW_HEIGHT;
    if (top < viewport.scrollTop) viewport.scrollTo({ top });
    else if (top + ROW_HEIGHT > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTo({ top: top + ROW_HEIGHT - viewport.clientHeight });
    }
  }, [activeMatch, rows, searching, windowed.viewport]);

  useEffect(() => {
    const keydown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.altKey) return;
      const find = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f";
      const step = searchOpen && event.key === "F3" && !event.ctrlKey && !event.metaKey;
      const dismiss = searchOpen && event.key === "Escape" && !event.ctrlKey && !event.metaKey;
      if (!find && !step && !dismiss) return;
      const node = panelRef.current;
      if (!node || node.getClientRects().length === 0) return;
      if (!(event.target instanceof Element) || !node.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (dismiss) closeSearch();
      else if (find) setSearchOpen(true);
      else stepSearch(event.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });

  function openSearch() {
    setSearchOpen(true);
  }

  function closeSearch() {
    appliedMatch.current = "";
    setSearchOpen(false);
    setSearchQuery("");
    setMatchIndex(0);
    setSearchCollapsed(new Set());
    setSearchSectionsClosed(new Set());
  }

  function stepSearch(delta: number) {
    if (!matchCount) return;
    const next = (Math.min(matchIndex, matchCount - 1) + delta + matchCount) % matchCount;
    setMatchIndex(next);
    revealSearchMatch(searchQuery, searchCase, matches[next]);
  }

  function changeSearchQuery(value: string) {
    setSearchQuery(value);
    setMatchIndex(0);
    revealSearchMatch(value, searchCase, computeMatches(value, searchCase)[0]);
  }

  const canAmend = Boolean(snapshot?.headCommit) && !operation;
  const canCommit = (operation
    ? !committing && !conflicted
    : !committing && message.trim().length > 0 && (amend ? canAmend : files.staged.length > 0));
  const canCommitAndPush = !operation && canCommit && Boolean(snapshot?.repo.currentBranch && snapshot.remotes.length);
  const canOpenCommitMenu = !operation && !committing;
  const primaryLabel = operation
    ? t(CONTINUE_LABEL[operation.kind] ?? "git.ui.continue")
    : amend
      ? t("git.ui.amend")
      : t("git.ui.commit");

  function focusFile(section: ChangeSection, path: string) {
    void selectChange(path, section === "staged");
    const index = rows.findIndex(
      (row) => row.kind === "file" && row.section === section && row.file.path === path,
    );
    const viewport = windowed.viewport;
    if (index < 0 || !viewport) return;
    const top = index * ROW_HEIGHT;
    if (top < viewport.scrollTop) viewport.scrollTo({ top });
    else if (top + ROW_HEIGHT > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTo({ top: top + ROW_HEIGHT - viewport.clientHeight });
    }
  }

  function selectOnly(section: ChangeSection, path: string) {
    setSelection({ section, paths: new Set([path]), anchor: path });
    focusFile(section, path);
  }

  function clickFile(event: MouseEvent, section: ChangeSection, path: string) {
    const sameSection = selection.section === section;
    if (event.shiftKey) {
      const anchor = sameSection ? selection.anchor : null;
      setSelection({
        section,
        paths: new Set(rangeBetween(order[section], anchor, path)),
        anchor: anchor ?? path,
      });
      focusFile(section, path);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && sameSection) {
      const next = new Set(selection.paths);
      if (activeSection === section && changeSelection) next.add(changeSelection.path);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      setSelection({ section, paths: next, anchor: path });
      if (next.has(path)) focusFile(section, path);
      return;
    }
    selectOnly(section, path);
  }

  function primaryAction(section: ChangeSection, paths: string[]) {
    if (paths.length === 0) return;
    if (section === "staged") void unstage(paths);
    else void stage(paths);
  }

  function toggleFolder(section: ChangeSection, path: string) {
    const key = `${section}:${path}`;
    if (searching) {
      setSearchCollapsed((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function onListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const combined = SECTIONS.flatMap((section) =>
      order[section].map((path) => ({ section, path })),
    );
    if (combined.length === 0) return;
    const current = changeSelection
      ? combined.findIndex(
          (item) => item.section === activeSection && item.path === changeSelection.path,
        )
      : -1;
    const section = current >= 0 ? combined[current].section : combined[0].section;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next =
        combined[Math.min(combined.length - 1, Math.max(0, current < 0 ? 0 : current + step))];
      if (event.shiftKey && next.section === selection.section) {
        const anchor = selection.anchor ?? changeSelection?.path ?? next.path;
        setSelection({
          section: next.section,
          paths: new Set(rangeBetween(order[next.section], anchor, next.path)),
          anchor,
        });
        focusFile(next.section, next.path);
      } else {
        selectOnly(next.section, next.path);
      }
      return;
    }
    if (current < 0) return;
    const targets = targetsFor(section, combined[current].path);
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      primaryAction(section, targets);
    } else if ((event.key === "Delete" || event.key === "Backspace") && section === "unstaged") {
      event.preventDefault();
      setDiscardTarget(targets);
    } else if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setSelection({ section, paths: new Set(order[section]), anchor: order[section][0] ?? null });
    }
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("git.ui.copied"));
    } catch {
      toast.error(t("git.ui.could_not_copy_to_the_clipboard"));
    }
  }

  async function runCommit(next: string, nextAmend: boolean, push = false) {
    setCommitting(true);
    try {
      return await (push ? commitAndPush(next, nextAmend) : commit(next, nextAmend));
    } finally {
      setCommitting(false);
    }
  }

  async function runContinue(next: string) {
    setCommitting(true);
    try {
      const edited = next.trim() && next.trim() !== preparedMessage.trim() ? next : undefined;
      await operationContinue(edited);
    } finally {
      setCommitting(false);
    }
  }

  function submitCommit() {
    if (!canCommit) return;
    if (operation) void runContinue(message);
    else void runCommit(message, amend);
  }

  function submitCommitAndPush() {
    if (!canCommitAndPush) return;
    void runCommit(message, amend, true);
  }

  function toggleAmend(next: boolean) {
    setCommitEditor(activeTabId, { ...editor, amend: next,
      text: next && snapshot && !message.trim() ? headCommitMessage(snapshot) : message,
    });
  }

  function fileMenu(section: ChangeSection, file: FileStatus) {
    const targets = targetsFor(section, file.path);
    const many = targets.length > 1;
    const untracked = targets.every((path) => byPath[section].get(path)?.kind === "untracked");
    const tracked = file.kind !== "untracked" && file.kind !== "added";
    const extension = ignoreExtensionPattern(file.path);
    const folder = parentPath(file.path);
    return (
      <ContextMenuContent className="min-w-52">
        <ContextMenuItem onClick={() => primaryAction(section, targets)}>
          {section === "staged" ? <MinusIcon /> : <PlusIcon />}
          {section === "staged" ? t("git.ui.unstage") : t("git.ui.stage")}
          {many ? ` ${plural(targets.length, "file")}` : ""}
        </ContextMenuItem>
        {section === "unstaged" ? (
          <>
            <ContextMenuItem onClick={() => setStashTarget(targets)}>
              <ArchiveIcon />{t(many ? "git.dynamic.stashFiles" : "git.dynamic.stashChanges", { count: targets.length })}
            </ContextMenuItem>
            <ContextMenuItem variant="destructive" onClick={() => setDiscardTarget(targets)}>
              <Trash2Icon />{t(many ? "git.dynamic.discardMenuFiles" : "git.dynamic.discardChanges", { count: targets.length })}
            </ContextMenuItem>
          </>
        ) : null}
        {section === "unstaged" && untracked ? (
          <>
            <ContextMenuSeparator />
            {many ? (
              <ContextMenuItem onClick={() => void ignorePaths(targets.map((path) => ignorePathPattern(path)))}>
                <FileXIcon />{t("git.dynamic.ignoreFiles", { count: targets.length })}
              </ContextMenuItem>
            ) : (
              <ContextMenuSub>
                <ContextMenuSubTrigger>
                  <FileXIcon />{t("git.ui.add_to_gitignore")}</ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  <ContextMenuItem onClick={() => void ignorePaths([ignorePathPattern(file.path)])}>
                    <FileIcon />{t("git.ui.this_file")}</ContextMenuItem>
                  {extension ? (
                    <ContextMenuItem onClick={() => void ignorePaths([extension])}>
                      <FilesIcon />{t("git.dynamic.allExtension", { extension })}</ContextMenuItem>
                  ) : null}
                  {folder ? (
                    <ContextMenuItem onClick={() => void ignorePaths([ignorePathPattern(folder, true)])}>
                      <FolderIcon />{t("git.ui.folder")}{" "}{folder}/
                    </ContextMenuItem>
                  ) : null}
                </ContextMenuSubContent>
              </ContextMenuSub>
            )}
          </>
        ) : null}
        {many ? null : (
          <>
            <ContextMenuSeparator />
            {file.kind !== "deleted" ? (
              <>
                <ContextMenuItem onClick={() => void openInEditor(file.path)}>
                  <FilePenIcon />{t("git.ui.open_in_editor")}</ContextMenuItem>
                <ContextMenuItem onClick={() => void openRepoFile(file.path)}>
                  <AppWindowIcon />{t("git.ui.open_with_default_app")}</ContextMenuItem>
              </>
            ) : null}
            {file.kind !== "untracked" && file.kind !== "conflicted" ? (
              <ContextMenuItem
                onClick={() =>
                  void openDifftool({ kind: "workdir", path: file.path, staged: section === "staged" })
                }
              >
                <Columns2Icon />{t("git.ui.open_in_diff_tool")}</ContextMenuItem>
            ) : null}
            {file.kind === "conflicted" ? (
              <ContextMenuItem onClick={() => void runMergetool(file.path)}>
                <GitMergeIcon />{t("git.ui.open_in_merge_tool")}</ContextMenuItem>
            ) : null}
            <ContextMenuItem onClick={() => void revealRepoFile(file.kind === "deleted" ? folder : file.path)}>
              <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}</ContextMenuItem>
            {tracked ? (
              <>
                <ContextMenuItem onClick={() => showFile(file.path, "history")}>
                  <HistoryIcon />{t("git.ui.file_history")}</ContextMenuItem>
                {file.kind !== "deleted" ? (
                  <ContextMenuItem onClick={() => showFile(file.path, "browse")}>
                    <FileSearchIcon />{t("git.ui.blame")}</ContextMenuItem>
                ) : null}
              </>
            ) : null}
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => void copyText(file.path)}>
              <CopyIcon />{t("git.ui.copy_relative_path")}</ContextMenuItem>
            {snapshot ? (
              <ContextMenuItem
                onClick={() => void copyText(joinRoot(snapshot.repo.path, file.path))}
              >
                <CopyIcon />{t("git.ui.copy_full_path")}</ContextMenuItem>
            ) : null}
          </>
        )}
      </ContextMenuContent>
    );
  }

  function folderMenu(row: Extract<ChangeRow, { kind: "dir" }>) {
    const allUntracked = row.paths.every((path) => byPath[row.section].get(path)?.kind === "untracked");
    return (
      <ContextMenuContent className="min-w-52">
        <ContextMenuItem onClick={() => primaryAction(row.section, row.paths)}>
          {row.section === "staged" ? <MinusIcon /> : <PlusIcon />}
          {row.section === "staged" ? t("git.ui.unstage_folder") : t("git.ui.stage_folder")}
        </ContextMenuItem>
        {row.section === "unstaged" ? (
          <>
            <ContextMenuItem onClick={() => setStashTarget(row.paths)}>
              <ArchiveIcon />{t("git.ui.stash_folder")}</ContextMenuItem>
            <ContextMenuItem variant="destructive" onClick={() => setDiscardTarget(row.paths)}>
              <Trash2Icon />{t("git.ui.discard_folder")}</ContextMenuItem>
            {allUntracked ? (
              <ContextMenuItem onClick={() => void ignorePaths([ignorePathPattern(row.path, true)])}>
                <FileXIcon />{t("git.ui.add_folder_to_gitignore")}</ContextMenuItem>
            ) : null}
          </>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void revealRepoFile(row.path)}>
          <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}</ContextMenuItem>
        <ContextMenuItem onClick={() => void copyText(row.path)}>
          <CopyIcon />{t("git.ui.copy_relative_path")}</ContextMenuItem>
      </ContextMenuContent>
    );
  }

  function renderRow(row: ListRow) {
    if (row.kind === "section") {
      const count = row.count;
      const label = row.section === "staged" ? t("git.ui.unstage_all") : t("git.ui.stage_all");
      const sectionFiles = searching ? filteredFiles[row.section] : files[row.section];
      return (
        <div className="flex h-7 items-center gap-1 px-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-muted/70"
            onClick={() =>
              searching
                ? setSearchSectionsClosed((current) => {
                    const next = new Set(current);
                    if (next.has(row.section)) next.delete(row.section);
                    else next.add(row.section);
                    return next;
                  })
                : setSectionOpen((current) => ({ ...current, [row.section]: !current[row.section] }))
            }
            aria-expanded={row.open}
          >
            <ChevronDownIcon
              className={cn("size-3.5 text-muted-foreground transition-transform", !row.open && "-rotate-90")}
            />
            <span className="text-xs font-medium">{t(SECTION_TITLE[row.section])}</span>
            <span className="tabular-nums text-xs text-muted-foreground">{count}</span>
          </button>
          {count > 0 ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => primaryAction(row.section, sectionFiles.map((file) => file.path))}
            >
              {label}
            </Button>
          ) : null}
        </div>
      );
    }
    if (row.kind === "empty") {
      return (
        <p className="flex h-7 items-center px-4 text-xs text-muted-foreground">
          {row.section === "staged" ? t("git.ui.no_staged_files") : t("git.ui.working_tree_is_clean")}
        </p>
      );
    }
    if (row.kind === "dir") {
      return (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className="group mx-2 flex h-7 items-center gap-1 rounded-md pr-1 text-sm hover:bg-muted/70"
              style={{ paddingLeft: 6 + row.depth * 14 }}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1 text-left"
                onClick={() => toggleFolder(row.section, row.path)}
                aria-expanded={row.open}
              >
                <ChevronRightIcon
                  className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", row.open && "rotate-90")}
                />
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{row.label}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{row.paths.length}</span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => primaryAction(row.section, row.paths)}
                aria-label={t(row.section === "staged" ? "git.dynamic.unstageFolder" : "git.dynamic.stageFolder", { path: row.path })}
              >
                {row.section === "staged" ? <MinusIcon /> : <PlusIcon />}
              </Button>
            </div>
          </ContextMenuTrigger>
          {folderMenu(row)}
        </ContextMenu>
      );
    }
    const { file, section } = row;
    const directory = parentPath(file.path);
    const selected = isSelected(section, file.path);
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "group mx-2 flex h-7 items-center gap-1 rounded-md pr-1 text-sm hover:bg-muted/70",
              selected && "bg-muted",
            )}
            style={{ paddingLeft: 6 + row.depth * 14 + (tree ? 18 : 0) }}
            onDoubleClick={(event) => {
              event.preventDefault();
              if (file.kind !== "deleted") void openInEditor(file.path);
            }}
            onContextMenu={() => {
              if (!selected) selectOnly(section, file.path);
            }}
          >
            <HoverTip label={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
            <button
              type="button"
              tabIndex={-1}
              className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
              onClick={(event) => clickFile(event, section, file.path)}
            >
              <span className={cn("w-3 shrink-0 font-mono text-[11px] font-medium", fileKindClass(file.kind))}>
                {fileKindLabel(file.kind)}
              </span>
              <span className="shrink-0 truncate">{fileName(file.path)}</span>
              {!tree && directory ? (
                <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{directory}</span>
              ) : null}
            </button>
            </HoverTip>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              tabIndex={-1}
              className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
              onClick={() => primaryAction(section, targetsFor(section, file.path))}
              aria-label={section === "staged" ? t("git.ui.unstage") : t("git.ui.stage")}
            >
              {section === "staged" ? <MinusIcon /> : <PlusIcon />}
            </Button>
          </div>
        </ContextMenuTrigger>
        {fileMenu(section, file)}
      </ContextMenu>
    );
  }

  const totalSelected = selectedIn(selection.section).length;
  const stashUntracked = (stashTarget ?? []).some(
    (path) => byPath.unstaged.get(path)?.kind === "untracked",
  );

  return (
    <div ref={panelRef} data-pane-search="" className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-3">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {totalSelected > 1
            ? t("git.dynamic.selectedCount", { count: totalSelected })
            : plural(new Set([...files.unstaged, ...files.staged].map((file) => file.path)).size, "changed file")}
        </span>
        <SegmentedControl
          label={t("git.ui.changed_files_layout")}
          dense
          value={tree ? "tree" : "list"}
          onChange={(value) => {
            const next = value === "tree";
            if (next !== tree) void updatePrefs({ ...prefs, changesTree: next });
          }}
          options={[
            { value: "list", label: <ListIcon />, tip: t("git.ui.show_as_list") },
            { value: "tree", label: <FolderTreeIcon />, tip: t("git.ui.group_by_folder") },
          ]}
        />
      </div>
      <div className="flex h-9 shrink-0 items-center justify-end gap-1 border-b px-2">
        <HoverTip label={`${t("git-files.fileSearch.find")} (${formatCombo({ key: "f", mod: true })})`}>
          <Button
            type="button"
            size="icon-xs"
            variant={searchOpen ? "secondary" : "ghost"}
            aria-label={t("git-files.fileSearch.find")}
            aria-pressed={searchOpen}
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
          >
            <SearchIcon />
          </Button>
        </HoverTip>
      </div>
      {searchOpen ? (
        <FileSearchBar
          ns="git-files.fileSearch"
          query={searchQuery}
          onQueryChange={changeSearchQuery}
          matchCase={searchCase}
          onToggleCase={() => { setSearchCase((value) => !value); setMatchIndex(0); }}
          position={matchCount > 0 ? Math.min(matchIndex, matchCount - 1) : -1}
          total={matchCount}
          onStep={stepSearch}
          onClose={closeSearch}
        />
      ) : null}
      <ScrollArea className="min-h-0 flex-1" viewportRef={windowed.viewportRef}>
        <div
          role="listbox"
          aria-multiselectable
          aria-label={t("git.ui.changed_files")}
          tabIndex={0}
          className="py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          onKeyDown={onListKeyDown}
        >
          {searching && matchCount === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground" role="status">{t("git-files.fileSearch.noMatches")}</div>
          ) : null}
          <div style={{ height: windowed.before }} />
          {rows.slice(windowed.start, windowed.end).map((row) => (
            <div key={rowKey(row)}>{renderRow(row)}</div>
          ))}
          <div style={{ height: windowed.after }} />
        </div>
      </ScrollArea>

      <form
        className="shrink-0 border-t p-3"
        onSubmit={(event) => {
          event.preventDefault();
          submitCommit();
        }}
      >
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder={t("git.ui.commit_message")}
          className="min-h-20 resize-none"
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              submitCommit();
            }
          }}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!files.unstaged.length}
            onClick={() => setDiscardTarget(files.unstaged.map((file) => file.path))}
          >
            <Undo2Icon data-icon="inline-start" />{t("git.ui.discard_all")}</Button>
          <div className="inline-flex overflow-hidden rounded-lg">
            <HoverTip label={operation && conflicted ? t("git.ui.resolve_every_conflict_first") : undefined}>
              <span className="inline-flex">
                <Button type="submit" disabled={!canCommit} className="rounded-none">
                  {primaryLabel}
                </Button>
              </span>
            </HoverTip>
            {operation ? null : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    disabled={!canOpenCommitMenu}
                    aria-label={t("git.ui.commit_options")}
                    className="rounded-none border-l border-primary-foreground/20 px-1.5"
                  >
                    <ChevronDownIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-max">
                  <DropdownMenuItem
                    className="whitespace-nowrap"
                    disabled={!canCommitAndPush}
                    onClick={submitCommitAndPush}
                  ><ArrowUpFromLineIcon />{t(amend ? "git.ui.amend_and_push" : "git.ui.commit_and_push")}</DropdownMenuItem>
                  <DropdownMenuCheckboxItem
                    checked={amend}
                    disabled={!canAmend}
                    className="whitespace-nowrap"
                    onCheckedChange={(checked) => toggleAmend(checked === true)}
                  ><FilePenLineIcon />{t("git.ui.amend_last_commit")}</DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </form>

      <Dialog open={!!discardTarget} onOpenChange={(open) => !open && setDiscardTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {discardTarget && discardTarget.length === 1
                ? t("git.dynamic.discardFile", { name: fileName(discardTarget[0]) })
                : t("git.dynamic.discardFiles", { count: discardTarget?.length ?? 0 })}
            </DialogTitle>
            <DialogDescription>{t("git.ui.this_restores_the_selected_files_to_head_and_deletes_untracked_files_this_cannot_be_undone")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiscardTarget(null)}>{t("git.ui.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (discardTarget) void discard(discardTarget);
                setDiscardTarget(null);
              }}
            >{t("git.ui.discard")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!stashTarget} onOpenChange={(open) => !open && setStashTarget(null)}>
        <DialogContent className="sm:max-w-md">
          {stashTarget ? (
            <StashPathsForm
              count={stashTarget.length}
              includesUntracked={stashUntracked}
              onCancel={() => setStashTarget(null)}
              onStash={async (stashMessage) => {
                const ok = await stashSave(stashMessage, stashUntracked, stashTarget);
                if (ok) setStashTarget(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StashPathsForm({
  count,
  includesUntracked,
  onCancel,
  onStash,
}: {
  count: number;
  includesUntracked: boolean;
  onCancel: () => void;
  onStash: (message: string) => Promise<void>;
}) {
  useTranslation();
  const [stashMessage, setStashMessage] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        void onStash(stashMessage.trim()).finally(() => setSaving(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("git.dynamic.stashFilesTitle", { count })}</DialogTitle>
        <DialogDescription>{t("git.ui.saves_the_changes_to_these_files_in_a_new_stash_and_restores_them_to_head")}{includesUntracked ? t("git.dynamic.untrackedIncluded") : ""}
        </DialogDescription>
      </DialogHeader>
      <Input
        className="mt-3"
        autoFocus
        placeholder={t("git.ui.stash_message_optional")}
        value={stashMessage}
        onChange={(event) => setStashMessage(event.target.value)}
      />
      <DialogFooter className="mt-4">
        <Button type="button" variant="outline" onClick={onCancel}>{t("git.ui.cancel")}</Button>
        <Button type="submit" disabled={saving}>{t("git.ui.stash")}</Button>
      </DialogFooter>
    </form>
  );
}
