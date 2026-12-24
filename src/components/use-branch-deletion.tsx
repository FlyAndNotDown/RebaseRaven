import { useRef, useState } from "react";
import { deleteBranchBatch, type BranchDeletionOwner } from "@/lib/branch-deletion";
import { useTranslation } from "@/i18n";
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
import { useGitPick } from "@/state/git-context";
import type { BranchInfo } from "@/types/git";

interface Deletion {
  kind: "batch" | "remote" | "tracked" | "force";
  branches: BranchInfo[];
  owner: BranchDeletionOwner;
  remote?: string | null;
}

export function useBranchDeletion(owner: BranchDeletionOwner, onComplete: () => void) {
  const { deleteBranch } = useGitPick(["deleteBranch"]);
  const [pending, setPending] = useState<Deletion | null>(null);
  const deleting = useRef(false);
  const [deletionBusy, setDeletionBusy] = useState(false);

  async function remove({ branches, owner, remote, kind }: Deletion) {
    if (deleting.current) return;
    deleting.current = true;
    setPending(null);
    setDeletionBusy(true);
    try {
      const result = await deleteBranchBatch(branches, (ref, force) => deleteBranch(ref, force, owner), kind === "force");
      if (result.kind === "unmerged") {
        setPending({ kind: "force", branches: result.remaining, owner, remote });
      } else if (result.kind === "complete") {
        if (remote) await deleteBranch(remote, false, owner);
        onComplete();
      }
    } finally {
      deleting.current = false;
      setDeletionBusy(false);
    }
  }

  function requestDelete(branch: BranchInfo) {
    if (branch.isHead) return;
    const branches = [branch];
    if (branch.isRemote) setPending({ kind: "remote", branches, owner });
    else if (branch.upstreamRef?.startsWith("refs/remotes/")) {
      setPending({ kind: "tracked", branches, owner, remote: branch.upstreamRef });
    } else void remove({ kind: "batch", branches, owner });
  }

  const dialog = pending && (
    <DeleteBranchesDialog pending={pending} setPending={setPending} onConfirm={() => void remove(pending)} />
  );
  return {
    deletionBusy, requestDelete, dialog,
    requestBatch: (branches: BranchInfo[]) => setPending({ kind: "batch", branches, owner }),
  };
}

function DeleteBranchesDialog({ pending, setPending, onConfirm }: {
  pending: Deletion;
  setPending: (value: Deletion | null) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const { branches, kind, remote } = pending;
  const [branch] = branches;
  const name = branch?.name;
  const [title, description] = kind === "force"
    ? [t("git.sidebar.deleteUnmergedTitle"), t("git.sidebar.deleteUnmergedDescription", { name })]
    : kind === "remote"
    ? [t("git.sidebar.deleteRemoteBranchTitle"), t("git.sidebar.deleteRemoteBranchDescription", { name })]
    : kind === "tracked"
    ? [t("git.sidebar.deleteLocalBranchTitle"), t("git.sidebar.deleteLocalBranchDescription", { name })]
    : [
        t("git.sidebar.deleteBranchesTitle", { count: branches.length }),
        branches.some(item => !item.isRemote && item.upstreamRef?.startsWith("refs/remotes/"))
          ? t("git.sidebar.keepRemoteBranches") : t("git.sidebar.cannotUndo"),
      ];
  return (
    <Dialog open onOpenChange={open => { if (!open) setPending(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {kind === "tracked" && (
          <label className="flex min-w-0 items-start gap-2 text-sm">
            <Checkbox className="mt-0.5 shrink-0" checked={Boolean(remote)}
              onCheckedChange={checked => setPending({ ...pending, remote: checked === true ? branch.upstreamRef : null })} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {t("git.sidebar.alsoDeleteRemoteBranch", { name: branch.upstream })}
            </span>
          </label>
        )}
        {kind === "batch" && (
          <div className="max-h-56 min-w-0 space-y-1 overflow-y-auto">
            {branches.map(item => (
              <div key={item.fullRef} className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{item.fullRef}</div>
            ))}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setPending(null)}>{t("common.cancel")}</Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            {kind === "force" ? t("git.sidebar.deleteAnyway") : t("common.delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
