import { useBranchDeletion } from "./use-branch-deletion";
import { BranchRows } from "./history-branch-rows";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { buildBranchTree, folderIdsForPath, indexBranchTree, markTagNodes, type BranchTreeNode } from "@/lib/branch-tree";
import { useEffect, useMemo, useRef, useState } from "react";
import { SearchIcon } from "lucide-react";
import { AddRemoteDialog } from "@/components/lazy-dialogs";
import { BranchUpstreamDialog, EditRemoteDialog, RemotePushUrlsDialog, RenameRemoteDialog, RenameBranchDialog } from "@/components/branch-management-dialogs";
import { useTranslation } from "@/i18n";
import { CreateTagDialog } from "@/components/create-ref-dialogs";
import { MergeDialog, RebaseOntoDialog } from "@/components/rebase-dialog";
import { RepoStructure } from "@/components/repo-structure";
import { BranchSidebarSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { groupRemoteBranches, shortRemoteName } from "@/lib/branches";
import { historyRefs, isRemoteTrackingBranch } from "@/lib/git";
import { cn } from "@/lib/utils";
import { DEFAULT_HISTORY_EXPANDED } from "@/lib/remote-refs";
import { useGitPick } from "@/state/git-context";
import type { BranchInfo } from "@/types/git";

export function HistoryBranches() {
  const { t } = useTranslation();
  const {
    activeTabId,
    snapshot,
    historyRevs,
    setHistoryRevs,
    historyExpanded,
    setHistoryExpanded,
    addRemote,
    deleteRemote,
    setRemoteUrl,
    renameRemote,
    setRemotePushUrls,
    renameBranch,
    setBranchUpstream,
    checkoutBranch,
    fetchRemote,
    deleteTag,
    deleteRemoteTag,
    pushTag,
    openComparison,
  } = useGitPick([
    "activeTabId",
    "snapshot",
    "historyRevs",
    "setHistoryRevs",
    "historyExpanded",
    "setHistoryExpanded",
    "addRemote",
    "deleteRemote",
    "setRemoteUrl",
    "renameRemote",
    "setRemotePushUrls",
    "renameBranch",
    "setBranchUpstream",
    "checkoutBranch",
    "fetchRemote",
    "deleteTag",
    "deleteRemoteTag",
    "pushTag",
    "openComparison",
  ]);
  const [tagRemotes, setTagRemotes] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [needle, setNeedle] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [deletingRemote, setDeletingRemote] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ repoPath: string; branch: BranchInfo } | null>(null);
  const [upstreamBranch, setUpstreamBranch] = useState<{ repoPath: string; branch: BranchInfo } | null>(null);
  const [pushRemote, setPushRemote] = useState<{repoPath:string;name:string}|null>(null);
  const [renamingRemote, setRenamingRemote] = useState<{repoPath:string;name:string}|null>(null);
  const [editingRemote, setEditingRemote] = useState<{ repoPath: string; name: string } | null>(null);
  const [rebasing, setRebasing] = useState<BranchInfo | null>(null);
  const [merging, setMerging] = useState<BranchInfo | null>(null);
  const [creatingTag, setCreatingTag] = useState(false);
  const [deletingTag, setDeletingTag] = useState<string | null>(null);
  const [selectedRefs, setSelectedRefs] = useState<string[]>([]);
  const branchAnchor = useRef<string | null>(null);
  const canRebase =
    Boolean(snapshot?.repo.currentBranch) && !snapshot?.repo.isDetached && !snapshot?.repo.operation;
  const branches = snapshot?.branches;
  const repoPath = snapshot?.repo.path ?? "";
  const sidebarReady = Boolean(branches);
  const watched = useMemo(() => new Set(historyRefs(historyRevs, branches)), [historyRevs, branches]);
  const expanded = useMemo(
    () => new Set(historyExpanded ?? DEFAULT_HISTORY_EXPANDED),
    [historyExpanded],
  );

  useEffect(() => {
    if (historyExpanded !== null) return;
    const ids = new Set(DEFAULT_HISTORY_EXPANDED);
    const current = branches?.current;
    if (current) {
      for (const id of folderIdsForPath("local", current.split("/"))) ids.add(id);
      const upstream = branches?.local.find((branch) => branch.name === current)?.upstream;
      if (upstream) ids.add(`remote:${upstream.split("/")[0]}`);
    }
    setHistoryExpanded([...ids]);
  }, [branches, historyExpanded, setHistoryExpanded]);

  const localTree = useMemo(() => {
    const items = branches?.local ?? [];
    const filtered = needle
      ? items.filter((branch) => branch.name.toLowerCase().includes(needle))
      : items;
    return buildBranchTree(filtered, (branch) => branch.name.split("/"), "local");
  }, [branches?.local, needle]);

  const remotes = useMemo(() => {
    const remoteNames = snapshot?.remotes.map((remote) => remote.name) ?? [];
    const items = (branches?.remote ?? []).filter((branch) =>
      isRemoteTrackingBranch(branch.name, remoteNames),
    );
    const filtered = needle
      ? items.filter((branch) => branch.name.toLowerCase().includes(needle))
      : items;
    return groupRemoteBranches(filtered, needle ? [] : remoteNames).map(([remote, list]) => ({
      remote,
      tree: buildBranchTree(
        list,
        (branch) => shortRemoteName(branch.name, remote).split("/"),
        `remote:${remote}`,
      ),
    }));
  }, [branches?.remote, needle, snapshot?.remotes]);

  const tagTree = useMemo(() => {
    const items = (branches?.tags ?? []).filter(
      (tag) => !needle || tag.name.toLowerCase().includes(needle),
    );
    return markTagNodes(
      buildBranchTree(
        items.map((tag) => ({ name: tag.name, fullRef: `refs/tags/${tag.name}`, isHead: false, isRemote: false, upstream: null })),
        (tag) => tag.name.split("/"),
        "tag",
      ),
    );
  }, [branches?.tags, needle]);

  function toggleFolder(id: string) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setHistoryExpanded([...next]);
  }

  function selectBranches(fullRef: string, mode: "single" | "toggle" | "range") {
    if (mode === "toggle") {
      setSelectedRefs((current) =>
        current.includes(fullRef) ? current.filter((item) => item !== fullRef) : [...current, fullRef],
      );
      branchAnchor.current = fullRef;
      return;
    }
    if (mode === "range" && branchAnchor.current) {
      const refs = visibleRefs;
      const start = refs.indexOf(branchAnchor.current);
      const end = refs.indexOf(fullRef);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        setSelectedRefs(refs.slice(from, to + 1));
        return;
      }
    }
    setSelectedRefs([fullRef]);
    branchAnchor.current = fullRef;
  }

  function toggleWatch(name: string) {
    if (watched.has(name)) {
      setHistoryRevs([...watched].filter((rev) => rev !== name));
      return;
    }
    setHistoryRevs([...watched, name]);
  }

  const { requestDelete, requestBatch, deletionBusy, dialog } = useBranchDeletion(
    { tabId: activeTabId, repoPath }, () => setSelectedRefs([]),
  );

  async function handleAddRemote(name: string, url: string) {
    const ok = await addRemote(name, url);
    if (ok) {
      const next = new Set(expanded);
      next.add("section:remotes");
      next.add(`remote:${name}`);
      setHistoryExpanded([...next]);
    }
    return ok;
  }

  const forceOpen = Boolean(needle);
  const root = useMemo<BranchTreeNode[]>(() => {
    const remotesTree = remotes
      .filter((group) => !needle || group.tree.length > 0)
      .map(({ remote, tree }) => ({
        id: `remote:${remote}`,
        label: remote,
        children: tree,
      }));
    return [
      ...(localTree.length > 0
        ? [{ id: "section:local", label: t("git.sidebar.local"), children: localTree }]
        : []),
      ...(!needle || remotesTree.length > 0
        ? [{ id: "section:remotes", label: t("git.sidebar.remotes"), children: remotesTree }]
        : []),
      ...(!needle || tagTree.length > 0
        ? [{ id: "section:tags", label: t("git.sidebar.tags"), children: tagTree }]
        : []),
    ];
  }, [localTree, needle, remotes, t, tagTree]);
  const { rows, visibleRefs, byRef } = useMemo(() => indexBranchTree(root, expanded, forceOpen), [root, expanded, forceOpen]);
  const { viewportRef, start, end, before, after } = useWindowedRows(rows.length, 28, 12, 640);
  const selectedSet = useMemo(() => new Set(selectedRefs), [selectedRefs]);
  const selectedBranches = useMemo(() => selectedRefs.map(ref => byRef.get(ref))
    .filter((branch): branch is BranchInfo => Boolean(branch)), [byRef, selectedRefs]);

  return (
    <div
      className="absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden"
      aria-busy={!sidebarReady || deletionBusy}
    >
      <div className="shrink-0 border-b px-2 py-1.5">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                setNeedle(query.trim().toLowerCase());
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setQuery("");
                setNeedle("");
              }
            }}
            placeholder={t("git.sidebar.filter")}
            className="h-7 pl-7"
          />
        </div>
      </div>
      <ScrollArea viewportRef={viewportRef} className="min-h-0 flex-1 py-1">
        {sidebarReady ? null : <BranchSidebarSkeleton />}
        {sidebarReady && root.length === 0 && needle ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">{t("git.sidebar.noMatching")}</div>
        ) : null}
        {sidebarReady && (root.length > 0 || !needle) ? (
          <BranchRows
            rows={rows.slice(start, end)}
            before={before}
            after={after}
            expanded={expanded}
            forceOpen={forceOpen}
            watched={watched}
            onToggleFolder={toggleFolder}
            onToggleWatch={toggleWatch}
            onCheckout={(branch) => void checkoutBranch(branch.fullRef)}
            onDelete={requestDelete}
            onRename={(branch) => setRenaming({ repoPath, branch })}
            onSetUpstream={(branch) => setUpstreamBranch({ repoPath, branch })}
            onRebase={canRebase ? setRebasing : undefined}
            onMerge={canRebase ? setMerging : undefined}
            onDeleteRemote={setDeletingRemote}
            onEditPushUrls={name => setPushRemote({repoPath,name})}
            onRenameRemote={name => setRenamingRemote({repoPath,name})}
            onEditRemote={(name) => setEditingRemote({ repoPath, name })}
            onFetchRemote={(name) => void fetchRemote(name)}
            onAddRemote={() => setAddOpen(true)}
            onCreateTag={() => setCreatingTag(true)}
            createTagDisabled={!snapshot?.repo.headId}
            onDeleteTag={setDeletingTag}
            onPushTag={(remote, name) => void pushTag(remote, name)}
            remotes={snapshot?.remotes.map((remote) => remote.name) ?? []}
            selectedRefs={selectedSet}
            selectedBranches={selectedBranches}
            onSelectBranch={selectBranches}
            onCompareBranches={(branches) => {
              const [base, head] = branches;
              if (!base || !head) return;
              openComparison({ rev: base.fullRef, label: base.name }, { rev: head.fullRef, label: head.name });
            }}
            onShowBranches={(names) => {
              const next = new Set(watched);
              for (const name of names) next.add(name);
              setHistoryRevs([...next]);
            }}
            onHideBranches={(names) => {
              const hide = new Set(names);
              setHistoryRevs([...watched].filter((rev) => !hide.has(rev)));
            }}
            onDeleteBranches={requestBatch}
          />
        ) : null}
        <div className={cn((!sidebarReady || Boolean(needle)) && "hidden")}>
          <RepoStructure />
        </div>
      </ScrollArea>
      <MergeDialog
        target={merging ? { onto: merging.fullRef, label: merging.name } : null}
        onOpenChange={(open) => {
          if (!open) setMerging(null);
        }}
      />
      {renaming?.repoPath === repoPath ? (
        <RenameBranchDialog
          key={`${repoPath}:${renaming.branch.name}`}
          branch={renaming.branch}
          existingNames={branches?.local.map((branch) => branch.name) ?? []}
          onOpenChange={(open) => { if (!open) setRenaming((current) => current === renaming ? null : current); }}
          onRename={renameBranch}
        />
      ) : null}
      {upstreamBranch?.repoPath === repoPath ? (
        <BranchUpstreamDialog
          key={`${repoPath}:${upstreamBranch.branch.name}`}
          branch={upstreamBranch.branch}
          remoteBranches={(branches?.remote ?? []).filter((branch) => isRemoteTrackingBranch(branch.name))}
          onOpenChange={(open) => { if (!open) setUpstreamBranch((current) => current === upstreamBranch ? null : current); }}
          onSave={setBranchUpstream}
        />
      ) : null}
      {pushRemote?.repoPath === repoPath ? <RemotePushUrlsDialog key={`${repoPath}:${pushRemote.name}`} repoPath={repoPath} name={pushRemote.name} onOpenChange={open => {if (!open) setPushRemote(current => current === pushRemote ? null : current);}} onSave={setRemotePushUrls} /> : null}
      {renamingRemote?.repoPath === repoPath ? <RenameRemoteDialog key={`${repoPath}:${renamingRemote.name}`} name={renamingRemote.name} existingNames={snapshot?.remotes.map(remote => remote.name) ?? []} onOpenChange={open => {if (!open) setRenamingRemote(current => current === renamingRemote ? null : current);}} onRename={renameRemote} /> : null}
      {editingRemote?.repoPath === repoPath && snapshot?.remotes.some((remote) => remote.name === editingRemote.name) ? (
        <EditRemoteDialog
          key={`${repoPath}:${editingRemote.name}`}
          remote={snapshot.remotes.find((remote) => remote.name === editingRemote.name)!}
          repoPath={repoPath}
          onOpenChange={(open) => { if (!open) setEditingRemote((current) => current === editingRemote ? null : current); }}
          onSave={setRemoteUrl}
        />
      ) : null}
      <RebaseOntoDialog
        target={rebasing ? { onto: rebasing.fullRef, label: rebasing.name } : null}
        onOpenChange={(open) => {
          if (!open) setRebasing(null);
        }}
      />
      <AddRemoteDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        existingNames={snapshot?.remotes.map((remote) => remote.name) ?? []}
        onAdd={handleAddRemote}
      />
      {dialog}
      <CreateTagDialog open={creatingTag} onOpenChange={setCreatingTag} />
      <Dialog
        open={Boolean(deletingTag)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingTag(null);
            setTagRemotes([]);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("git.sidebar.deleteTagTitle")}</DialogTitle>
            <DialogDescription>
              {t(tagRemotes.length ? "git.sidebar.deleteTagRemotesDescription" : "git.sidebar.deleteTagDescription", { name: deletingTag, remotes: tagRemotes.join(", ") })}
            </DialogDescription>
          </DialogHeader>
          {snapshot?.remotes.length ? (
            <div className="grid gap-2">
              {snapshot.remotes.map((remote) => (
                <label key={remote.name} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={tagRemotes.includes(remote.name)}
                    onCheckedChange={(checked) =>
                      setTagRemotes((current) =>
                        checked === true
                          ? [...current, remote.name]
                          : current.filter((name) => name !== remote.name),
                      )
                    }
                  />
                  {t("git.sidebar.alsoDeleteFrom", { name: remote.name })}
                </label>
              ))}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeletingTag(null);
                setTagRemotes([]);
              }}
            >{t("common.cancel")}</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletionBusy}
              onClick={() => {
                const name = deletingTag;
                const remotes = tagRemotes;
                if (!name) return;
                setDeletingTag(null);
                setTagRemotes([]);
                void (async () => {
                  if (!(await deleteTag(name))) return;
                  for (const remote of remotes) await deleteRemoteTag(remote, name);
                })();
              }}
            >{t("common.delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(deletingRemote)} onOpenChange={(open) => !open && setDeletingRemote(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("git.sidebar.deleteRemoteTitle")}</DialogTitle>
            <DialogDescription>
              {t("git.sidebar.deleteRemoteDescription", { name: deletingRemote })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeletingRemote(null)}>{t("common.cancel")}</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletionBusy}
              onClick={() => {
                const name = deletingRemote;
                if (!name) return;
                setDeletingRemote(null);
                void deleteRemote(name);
              }}
            >{t("common.delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
