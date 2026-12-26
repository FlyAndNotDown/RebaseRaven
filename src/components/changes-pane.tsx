import { createExclusiveAction } from "@/lib/async-scope";
import { joinRoot } from "@/lib/file-search";
import { isComposingKey } from "@/lib/shortcuts";
import { t, useTranslation } from "@/i18n";
import { useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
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
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
  LazyContextMenu,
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
  buildChangeTree,
  changeRows,
  filePathsUnder,
  ignoreExtensionPattern,
  ignorePathPattern,
  rangeBetween,
  type ChangeRow,
  type ChangeSection,
} from "@/lib/change-tree";
import { fileKindClass, fileKindLabel } from "@/lib/file-kind";
import { fileName, parentPath } from "@/lib/format";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { cn } from "@/lib/utils";
import { filesStillMatch, reviewFiles, stagingPaths } from "@/state/change-selection";
import { useHeadScope, type HeadScope } from "@/state/use-head-scope";
import { useGitPick } from "@/state/git-context";
import { resolveCommitEditor } from "@/state/commit-editor";
import type { FileStatus, ReviewedChanges, WorkspaceSnapshot } from "@/types/git";
import { useDialogSave } from "./use-dialog-save";

const ROW_HEIGHT = 28;
const SECTIONS: ChangeSection[] = ["unstaged", "staged"];
const SECTION_TITLE: Record<ChangeSection, string> = { unstaged: "git.ui.changes", staged: "git.ui.staged" };

type ListRow =
  | { kind: "section"; section: ChangeSection; count: number; open: boolean }
  | { kind: "empty"; section: ChangeSection }
  | ChangeRow;

type ChangeListSelection = { section: ChangeSection; paths: ReadonlySet<string>; anchor: string | null };

type FileReview = {
  action: "discard" | "stash";
  owner: HeadScope;
  expected: ReviewedChanges;
  includesUntracked: boolean;
};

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
  if (row.kind === "dir") return `${row.section}:dir:${row.dir.path}`;
  return `${row.section}:${row.kind}`;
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
  const [submission] = useState(createExclusiveAction);
  const [committing, setCommitting] = useState(false);
  const owner = useHeadScope(activeTabId, snapshot);
  const [review, setReview] = useState<FileReview | null>(null);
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
  const tree = prefs.changesTree;
  const staged = snapshot?.status.staged;
  const unstaged = snapshot?.status.unstaged;
  const files = useMemo(
    () => ({ unstaged: unstaged ?? [], staged: staged ?? [] }),
    [staged, unstaged],
  );
  const { byPath, conflicted, changedCount } = useMemo(() => {
    const unstaged = new Map(files.unstaged.map(file => [file.path, file]));
    const staged = new Map(files.staged.map(file => [file.path, file]));
    let changedCount = unstaged.size;
    for (const path of staged.keys()) {
      if (!unstaged.has(path)) changedCount++;
    }
    return {
      byPath: { unstaged, staged },
      conflicted: files.unstaged.some(file => file.kind === "conflicted"),
      changedCount,
    };
  }, [files]);

  function confirmFiles(action: FileReview["action"], paths: string[]) {
    const files = reviewFiles(paths, byPath);
    if (!files || !snapshot) return;
    setReview({
      action, owner,
      expected: { branch: owner.branch, headId: snapshot.repo.headId, files },
      includesUntracked: files.some(file => file.unstaged.kind === "untracked"),
    });
  }

  const current = useMemo(() => review && review.owner === owner && filesStillMatch(review.expected.files, byPath)
    ? review : null, [review, owner, byPath]);
  if (review && !current) setReview(null);
  const discardTarget = current?.action === "discard" ? current.expected : null;
  const stashTarget = current?.action === "stash" ? current.expected : null;
  const stashUntracked = current?.includesUntracked ?? false;

  const sources = useMemo(() => tree ? {
    unstaged: buildChangeTree(files.unstaged),
    staged: buildChangeTree(files.staged),
  } : files, [files, tree]);
  // Derive range selection and keyboard navigation from the same visible rows.
  const { rows, order, combined } = useMemo(() => {
    const rows: ListRow[] = [];
    const order: Record<ChangeSection, string[]> = { unstaged: [], staged: [] };
    const combined: Extract<ChangeRow, { kind: "file" }>[] = [];
    for (const section of SECTIONS) {
      const open = sectionOpen[section];
      rows.push({ kind: "section", section, count: files[section].length, open });
      if (!open) continue;
      if (files[section].length === 0) rows.push({ kind: "empty", section });
      for (const row of changeRows(section, sources[section], collapsed)) {
        rows.push(row);
        if (row.kind === "file") {
          order[section].push(row.file.path);
          combined.push(row);
        }
      }
    }
    return { rows, order, combined };
  }, [collapsed, files, sectionOpen, sources]);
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
  const selectedPaths = useMemo(
    () => [...selection.paths].filter((path) => byPath[selection.section].has(path)),
    [byPath, selection],
  );
  /** A rendered path is already known to exist in its section. */
  const targetsFor = (section: ChangeSection, path: string) =>
    section === selection.section && selectedPaths.length > 1 && selection.paths.has(path)
      ? selectedPaths
      : [path];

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
    const targets = stagingPaths(paths, byPath[section]);
    if (section === "staged") void unstage(targets);
    else void stage(targets);
  }

  function toggleFolder(section: ChangeSection, path: string) {
    const key = `${section}:${path}`;
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function onListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!combined.length || event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
    // Buttons and portalled menus own their keyboard actions. Only a file row
    // shares the list shortcuts when it retains focus after a pointer click.
    const target = event.target;
    if (target !== event.currentTarget && !(target instanceof HTMLElement && target.hasAttribute("data-change-file"))) return;
    const current = changeSelection
      ? combined.findIndex(
          (item) => item.section === activeSection && item.file.path === changeSelection.path,
        )
      : -1;
    const section = current >= 0 ? combined[current].section : combined[0].section;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next =
        combined[Math.min(combined.length - 1, Math.max(0, current < 0 ? 0 : current + step))];
      if (event.shiftKey && next.section === selection.section) {
        const anchor = selection.anchor ?? changeSelection?.path ?? next.file.path;
        setSelection({
          section: next.section,
          paths: new Set(rangeBetween(order[next.section], anchor, next.file.path)),
          anchor,
        });
        focusFile(next.section, next.file.path);
      } else {
        selectOnly(next.section, next.file.path);
      }
      return;
    }
    if (current < 0) return;
    const targets = targetsFor(section, combined[current].file.path);
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      primaryAction(section, targets);
    } else if ((event.key === "Delete" || event.key === "Backspace") && section === "unstaged") {
      event.preventDefault();
      confirmFiles("discard", targets);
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

  function submitCommit(push = false) {
    if (push ? !canCommitAndPush : !canCommit) return;
    void submission.run(async () => {
      setCommitting(true);
      try {
        if (operation) {
          const edited = message.trim() && message.trim() !== preparedMessage.trim() ? message : undefined;
          await operationContinue(edited);
        } else {
          await (push ? commitAndPush : commit)(message, amend);
        }
      } finally {
        setCommitting(false);
      }
    });
  }

  function toggleAmend(next: boolean) {
    setCommitEditor(activeTabId, { ...editor, amend: next,
      text: next && snapshot && !message.trim() ? headCommitMessage(snapshot) : message,
    });
  }

  function fileMenu(section: ChangeSection, file: FileStatus) {
    const targets = targetsFor(section, file.path);
    const many = targets.length > 1;
    const action = section === "staged" ? t("git.ui.unstage") : t("git.ui.stage");
    const untracked = targets.every((path) => byPath[section].get(path)?.kind === "untracked");
    const tracked = file.kind !== "untracked" && file.kind !== "added";
    const extension = ignoreExtensionPattern(file.path);
    const folder = parentPath(file.path);
    return (
      <ContextMenuContent className={many ? "min-w-64" : "min-w-52"}>
        <ContextMenuItem onClick={() => primaryAction(section, targets)}>
          {section === "staged" ? <MinusIcon /> : <PlusIcon />}
          {many ? `${action} ${plural(targets.length, "file")}` : action}
        </ContextMenuItem>
        {section === "unstaged" ? (
          <>
            <ContextMenuItem onClick={() => confirmFiles("stash", targets)}>
              <ArchiveIcon />{t(many ? "git.dynamic.stashFiles" : "git.dynamic.stashChanges", { count: targets.length })}
            </ContextMenuItem>
            <ContextMenuItem variant="destructive" onClick={() => confirmFiles("discard", targets)}>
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
    const paths = filePathsUnder(row.dir);
    const allUntracked = paths.every((path) => byPath[row.section].get(path)?.kind === "untracked");
    return (
      <ContextMenuContent className="min-w-52">
        <ContextMenuItem onClick={() => primaryAction(row.section, paths)}>
          {row.section === "staged" ? <MinusIcon /> : <PlusIcon />}
          {row.section === "staged" ? t("git.ui.unstage_folder") : t("git.ui.stage_folder")}
        </ContextMenuItem>
        {row.section === "unstaged" ? (
          <>
            <ContextMenuItem onClick={() => confirmFiles("stash", paths)}>
              <ArchiveIcon />{t("git.ui.stash_folder")}</ContextMenuItem>
            <ContextMenuItem variant="destructive" onClick={() => confirmFiles("discard", paths)}>
              <Trash2Icon />{t("git.ui.discard_folder")}</ContextMenuItem>
            {allUntracked ? (
              <ContextMenuItem onClick={() => void ignorePaths([ignorePathPattern(row.dir.path, true)])}>
                <FileXIcon />{t("git.ui.add_folder_to_gitignore")}</ContextMenuItem>
            ) : null}
          </>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void revealRepoFile(row.dir.path)}>
          <FolderOpenIcon />{t("git.ui.reveal_in_file_manager")}</ContextMenuItem>
        <ContextMenuItem onClick={() => void copyText(row.dir.path)}>
          <CopyIcon />{t("git.ui.copy_relative_path")}</ContextMenuItem>
      </ContextMenuContent>
    );
  }

  function renderRow(row: ListRow) {
    if (row.kind === "section") {
      const count = row.count;
      const label = row.section === "staged" ? t("git.ui.unstage_all") : t("git.ui.stage_all");
      return (
        <div className="flex h-7 items-center gap-1 px-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-muted/70"
            onClick={() =>
              setSectionOpen((current) => ({ ...current, [row.section]: !current[row.section] }))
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
              onClick={() => primaryAction(row.section, files[row.section].map((file) => file.path))}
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
        <LazyContextMenu content={() => folderMenu(row)}>
          <ContextMenuTrigger asChild>
            <div
              className="group mx-2 flex h-7 items-center gap-1 rounded-md pr-1 text-sm hover:bg-muted/70"
              style={{ paddingLeft: 6 + row.depth * 14 }}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1 text-left"
                onClick={() => toggleFolder(row.section, row.dir.path)}
                aria-expanded={row.open}
              >
                <ChevronRightIcon
                  className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", row.open && "rotate-90")}
                />
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{row.dir.label}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{row.dir.count}</span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => primaryAction(row.section, filePathsUnder(row.dir))}
                aria-label={t(row.section === "staged" ? "git.dynamic.unstageFolder" : "git.dynamic.stageFolder", { path: row.dir.path })}
              >
                {row.section === "staged" ? <MinusIcon /> : <PlusIcon />}
              </Button>
            </div>
          </ContextMenuTrigger>
        </LazyContextMenu>
      );
    }
    const { file, section } = row;
    const directory = parentPath(file.path);
    const selected = isSelected(section, file.path);
    return (
      <LazyContextMenu content={() => fileMenu(section, file)}>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "group mx-2 flex h-7 items-center gap-1 rounded-md pr-1 text-sm hover:bg-muted/70",
              selected && "bg-muted",
            )}
            style={{ paddingLeft: 6 + row.depth * 14 + (tree ? 18 : 0) }}
            onContextMenu={() => {
              if (!selected) selectOnly(section, file.path);
            }}
          >
            <HoverTip label={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
            <button
              type="button"
              data-change-file=""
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
      </LazyContextMenu>
    );
  }

  const totalSelected = selectedPaths.length;

  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-3">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {totalSelected > 1
            ? t("git.dynamic.selectedCount", { count: totalSelected })
            : plural(changedCount, "changed file")}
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
      <ScrollArea className="min-h-0 flex-1" viewportRef={windowed.viewportRef}>
        <div
          role="listbox"
          aria-multiselectable
          aria-label={t("git.ui.changed_files")}
          tabIndex={0}
          className="py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          onKeyDown={onListKeyDown}
        >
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
            if (isComposingKey(event.nativeEvent)) return;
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
            onClick={() => confirmFiles("discard", files.unstaged.map((file) => file.path))}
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
                    onClick={() => submitCommit(true)}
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

      <Dialog open={!!discardTarget} onOpenChange={(open) => !open && setReview(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {discardTarget?.files.length === 1
                ? t("git.dynamic.discardFile", { name: fileName(discardTarget.files[0].unstaged.path) })
                : t("git.dynamic.discardFiles", { count: discardTarget?.files.length ?? 0 })}
            </DialogTitle>
            <DialogDescription>{t("git.ui.this_restores_the_selected_files_to_head_and_deletes_untracked_files_this_cannot_be_undone")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReview(null)}>{t("git.ui.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (discardTarget) void discard(discardTarget);
                setReview(null);
              }}
            >{t("git.ui.discard")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!stashTarget} onOpenChange={(open) => !open && setReview(null)}>
        <DialogContent className="sm:max-w-md">
          {stashTarget ? (
            <StashPathsForm
              target={stashTarget}
              includesUntracked={stashUntracked}
              onCancel={() => setReview(null)}
              onStash={message => stashSave(message, stashUntracked, stashTarget)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StashPathsForm({
  target,
  includesUntracked,
  onCancel,
  onStash,
}: {
  target: ReviewedChanges;
  includesUntracked: boolean;
  onCancel: () => void;
  onStash: (message: string) => Promise<boolean>;
}) {
  useTranslation();
  const [stashMessage, setStashMessage] = useState("");
  const { busy: saving, save } = useDialogSave(onCancel, target);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save(() => onStash(stashMessage.trim()));
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("git.dynamic.stashFilesTitle", { count: target.files.length })}</DialogTitle>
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
