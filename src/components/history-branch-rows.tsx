import { remoteFolderName, type BranchTreeRow } from "@/lib/branch-tree";
import {
  ArrowDownToLineIcon,
  ArrowLeftRightIcon,
  ChevronRightIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  GitBranchIcon,
  GitMergeIcon,
  PlusIcon,
  PencilIcon,
  LinkIcon,
  TagIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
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
import { cn } from "@/lib/utils";
import type { BranchInfo } from "@/types/git";

export function BranchRows({
  rows,
  before,
  after,
  expanded,
  forceOpen,
  watched,
  onToggleFolder,
  onToggleWatch,
  onCheckout,
  onDelete,
  onRename,
  onSetUpstream,
  onRebase,
  onMerge,
  onDeleteRemote,
  onEditRemote,
  onRenameRemote,
  onEditPushUrls,
  onFetchRemote,
  onAddRemote,
  onCreateTag,
  createTagDisabled,
  onDeleteTag,
  onPushTag,
  remotes,
  selectedRefs,
  selectedBranches,
  onSelectBranch,
  onCompareBranches,
  onShowBranches,
  onHideBranches,
  onDeleteBranches,
}: {
  rows: BranchTreeRow[];
  before: number;
  after: number;
  expanded: Set<string>;
  forceOpen: boolean;
  watched: Set<string>;
  onToggleFolder: (id: string) => void;
  onToggleWatch: (name: string) => void;
  onCheckout: (branch: BranchInfo) => void;
  onDelete: (branch: BranchInfo) => void;
  onRename?: (branch: BranchInfo) => void;
  onSetUpstream?: (branch: BranchInfo) => void;
  onRebase?: (branch: BranchInfo) => void;
  onMerge?: (branch: BranchInfo) => void;
  onDeleteRemote?: (name: string) => void;
  onEditRemote?: (name: string) => void;
  onRenameRemote?: (name:string) => void;
  onEditPushUrls?: (name:string) => void;
  onFetchRemote?: (name: string) => void;
  onAddRemote?: () => void;
  onCreateTag?: () => void;
  createTagDisabled?: boolean;
  onDeleteTag?: (name: string) => void;
  onPushTag?: (remote: string, name: string) => void;
  remotes?: string[];
  selectedRefs?: ReadonlySet<string>;
  selectedBranches?: BranchInfo[];
  onSelectBranch?: (name: string, mode: "single" | "toggle" | "range") => void;
  onCompareBranches?: (branches: BranchInfo[]) => void;
  onShowBranches?: (names: string[]) => void;
  onHideBranches?: (names: string[]) => void;
  onDeleteBranches?: (branches: BranchInfo[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div style={{ height: before }} />
      {rows.map(({ node, depth }) => {
        if (node.tag) {
          const name = node.tag;
          const fullRef = "refs/tags/" + name;
          const active = watched.has(fullRef);
          return (
            <ContextMenu key={node.id}>
              <ContextMenuTrigger asChild>
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={t("git.sidebar.tagLabel", { name })}
                  className="flex h-7 items-center gap-1 pr-1 text-muted-foreground outline-none hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:ring-1 focus-visible:ring-ring"
                  style={{ paddingLeft: 8 + depth * 12 }}
                >
                  <TagIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{node.label}</span>
                  <WatchButton
                    active={active}
                    title={active ? t("git.sidebar.hideTag") : t("git.sidebar.showTag")}
                    onClick={() => onToggleWatch(fullRef)}
                  />
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="min-w-44">
                <ContextMenuItem onClick={() => onCheckout({ name, fullRef, isHead: false, isRemote: false, upstream: null })}>
                  <ArrowDownToLineIcon />{t("git.sidebar.checkout")}</ContextMenuItem>
                {onPushTag && remotes && remotes.length > 0 ? (
                  <ContextMenuSub>
                    <ContextMenuSubTrigger>
                      <UploadIcon />{t("git.sidebar.pushTo")}</ContextMenuSubTrigger>
                    <ContextMenuSubContent>
                      {remotes.map((remote) => (
                        <ContextMenuItem key={remote} onClick={() => onPushTag(remote, name)}>
                          <UploadIcon />
                          <span className="font-mono">{remote}</span>
                        </ContextMenuItem>
                      ))}
                    </ContextMenuSubContent>
                  </ContextMenuSub>
                ) : null}
                {onDeleteTag ? (
                  <ContextMenuItem variant="destructive" onClick={() => onDeleteTag(name)}>
                    <Trash2Icon />{t("common.delete")}</ContextMenuItem>
                ) : null}
              </ContextMenuContent>
            </ContextMenu>
          );
        }
        if (node.branch) {
          const branch = node.branch;
          const active = watched.has(branch.fullRef);
          const picked =
            selectedRefs?.has(branch.fullRef) && (selectedBranches?.length ?? 0) > 1
              ? selectedBranches ?? null
              : null;
          return (
            <ContextMenu key={node.id}>
              <ContextMenuTrigger asChild>
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={Boolean(selectedRefs?.has(branch.fullRef))}
                  aria-label={t("git.sidebar.branchLabel", { name: branch.name })}
                  className={cn(
                    "flex h-7 items-center gap-1 pr-1 text-muted-foreground outline-none hover:bg-muted/70 focus-visible:ring-1 focus-visible:ring-ring",
                    selectedRefs?.has(branch.fullRef) && "bg-muted text-foreground",
                  )}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  onClick={(event) =>
                    onSelectBranch?.(
                      branch.fullRef,
                      event.shiftKey ? "range" : event.ctrlKey || event.metaKey ? "toggle" : "single",
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onSelectBranch?.(
                      branch.fullRef,
                      event.shiftKey ? "range" : event.ctrlKey || event.metaKey ? "toggle" : "single",
                    );
                  }}
                  onContextMenu={() => {
                    if (!selectedRefs?.has(branch.fullRef)) onSelectBranch?.(branch.fullRef, "single");
                  }}
                >
                  <GitBranchIcon
                    className={cn(
                      "size-3.5 shrink-0",
                      branch.isHead ? "text-foreground" : "text-muted-foreground",
                    )}
                  />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate font-mono text-xs",
                      branch.isHead ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {node.label}
                  </span>
                  <WatchButton
                    active={active}
                    title={active ? t("git.sidebar.hideBranch") : t("git.sidebar.showBranch")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleWatch(branch.fullRef);
                    }}
                  />
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="min-w-48">
                {picked && onCompareBranches && onShowBranches && onHideBranches && onDeleteBranches ? (
                  <MultiBranchMenu
                    branches={picked}
                    watched={watched}
                    onCompare={onCompareBranches}
                    onShow={onShowBranches}
                    onHide={onHideBranches}
                    onDelete={onDeleteBranches}
                  />
                ) : (
                <>
                <ContextMenuItem disabled={branch.isHead} onClick={() => onCheckout(branch)}>
                  <ArrowDownToLineIcon />{t("git.sidebar.checkout")}</ContextMenuItem>
                {onRebase ? (
                  <ContextMenuItem disabled={branch.isHead} onClick={() => onRebase(branch)}>
                    <GitBranchIcon />{t("git.sidebar.rebaseOnto")}</ContextMenuItem>
                ) : null}
                {onMerge ? (
                  <ContextMenuItem disabled={branch.isHead} onClick={() => onMerge(branch)}>
                    <GitMergeIcon />{t("git.sidebar.merge")}</ContextMenuItem>
                ) : null}
                {!branch.isRemote && onRename ? (
                  <ContextMenuItem onClick={() => onRename(branch)}>
                    <PencilIcon />
                    {t("git.branch.rename")}
                  </ContextMenuItem>
                ) : null}
                {!branch.isRemote && onSetUpstream ? (
                  <ContextMenuItem onClick={() => onSetUpstream(branch)}>
                    <LinkIcon />
                    {t("git.branch.upstreamTitle")}
                  </ContextMenuItem>
                ) : null}
                <ContextMenuItem
                  variant="destructive"
                  disabled={branch.isHead}
                  onClick={() => onDelete(branch)}
                >
                  <Trash2Icon />{t("common.delete")}</ContextMenuItem>
                </>
                )}
              </ContextMenuContent>
            </ContextMenu>
          );
        }
        const open = forceOpen || expanded.has(node.id);
        const section = depth === 0;
        const remoteSection = node.id === "section:remotes";
        const tags = node.id === "section:tags";
        const remoteName = remoteFolderName(node.id);
        const folderRow = (
          <div
            className="flex h-7 items-center gap-1 pr-1 text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            style={{ paddingLeft: 8 + depth * 12 }}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1 text-left"
              onClick={() => onToggleFolder(node.id)}
            >
              <ChevronRightIcon className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  section
                    ? "text-[10px] font-medium tracking-wide uppercase"
                    : "font-mono text-xs",
                )}
              >
                {node.label}
              </span>
            </button>
            {remoteSection && onAddRemote ? (
              <HoverTip label={t("git.sidebar.addRemote")}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("git.sidebar.addRemote")}
                  type="button"
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                  onClick={onAddRemote}
                >
                  <PlusIcon className="size-3.5" />
                </Button>
              </HoverTip>
            ) : null}
            {tags && onCreateTag ? (
              <HoverTip label={createTagDisabled ? t("git.sidebar.commitFirst") : t("git.sidebar.createTag")}>
                <span className="inline-flex shrink-0" tabIndex={createTagDisabled ? 0 : undefined}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("git.sidebar.createTag")}
                    type="button"
                    className="flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                    disabled={createTagDisabled}
                    onClick={onCreateTag}
                  >
                    <PlusIcon className="size-3.5" />
                  </Button>
                </span>
              </HoverTip>
            ) : null}
          </div>
        );
        return (
          <div key={node.id}>
            {remoteName && (onFetchRemote || onDeleteRemote || onEditRemote || onRenameRemote || onEditPushUrls) ? (
              <ContextMenu>
                <ContextMenuTrigger asChild>{folderRow}</ContextMenuTrigger>
                <ContextMenuContent className="min-w-44">
                  {onFetchRemote ? (
                    <ContextMenuItem onClick={() => onFetchRemote(remoteName)}>
                      <DownloadIcon />{t("git.sidebar.fetch")}</ContextMenuItem>
                  ) : null}
                  {onEditRemote ? (
                    <ContextMenuItem onClick={() => onEditRemote(remoteName)}>
                      <PencilIcon />
                      {t("git.remote.edit")}
                    </ContextMenuItem>
                  ) : null}
                  {onEditPushUrls ? <ContextMenuItem onClick={() => onEditPushUrls(remoteName)}><UploadIcon />{t("git.remote.editPushUrls")}</ContextMenuItem> : null}
                  {onRenameRemote ? <ContextMenuItem onClick={() => onRenameRemote(remoteName)}><PencilIcon />{t("git.remote.rename")}</ContextMenuItem> : null}
                  {onDeleteRemote ? (
                    <>
                      <ContextMenuSeparator />
                      <ContextMenuItem variant="destructive" onClick={() => onDeleteRemote(remoteName)}>
                        <Trash2Icon />{t("common.delete")}</ContextMenuItem>
                    </>
                  ) : null}
                </ContextMenuContent>
              </ContextMenu>
            ) : (
              folderRow
            )}
          </div>
        );
      })}
      <div style={{ height: after }} />
    </>
  );
}

function MultiBranchMenu({
  branches,
  watched,
  onCompare,
  onShow,
  onHide,
  onDelete,
}: {
  branches: BranchInfo[];
  watched: Set<string>;
  onCompare: (branches: BranchInfo[]) => void;
  onShow: (names: string[]) => void;
  onHide: (names: string[]) => void;
  onDelete: (branches: BranchInfo[]) => void;
}) {
  const { t } = useTranslation();
  const names = branches.map((branch) => branch.fullRef);
  const hidden = names.filter((name) => !watched.has(name));
  const shown = names.filter((name) => watched.has(name));
  const deletable = branches.filter((branch) => !branch.isHead);
  return (
    <>
      {branches.length === 2 ? (
        <ContextMenuItem onClick={() => onCompare(branches)}>
          <ArrowLeftRightIcon />{t("git.sidebar.compare")}</ContextMenuItem>
      ) : null}
      {hidden.length > 0 ? (
        <ContextMenuItem onClick={() => onShow(hidden)}>
          <EyeIcon />{t("git.sidebar.showInHistory")}</ContextMenuItem>
      ) : null}
      {shown.length > 0 ? (
        <ContextMenuItem onClick={() => onHide(shown)}>
          <EyeOffIcon />{t("git.sidebar.hideFromHistory")}</ContextMenuItem>
      ) : null}
      {deletable.length > 0 ? (
        <ContextMenuItem variant="destructive" onClick={() => onDelete(deletable)}>
          <Trash2Icon />{t("common.delete")}</ContextMenuItem>
      ) : null}
    </>
  );
}

function WatchButton({
  active,
  title,
  onClick,
}: {
  active: boolean;
  title: string;
  onClick: (event: { stopPropagation: () => void }) => void;
}) {
  return (
    <HoverTip label={title}>
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={title}
      aria-pressed={active}
      type="button"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted",
        active ? "text-foreground" : "text-muted-foreground/45 hover:text-muted-foreground",
      )}
      onClick={onClick}
    >
      <EyeIcon className="size-3.5" />
    </Button>
    </HoverTip>
  );
}
