import { useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import type { RefDeletionOwner } from "@/lib/branch-deletion";
import { useGitPick } from "@/state/git-context";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

interface Removal {
  kind: "tag" | "remote";
  name: string;
  owner: RefDeletionOwner;
  remotes: string[];
}

export function useRefDeletion(owner: RefDeletionOwner, remoteNames: string[], busy: boolean) {
  const { t } = useTranslation();
  const { deleteTag, deleteRemote } = useGitPick(["deleteTag", "deleteRemote"]);
  const [review, setReview] = useState<Removal | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const pending = useRef<Removal | null>(null);

  function request(kind: Removal["kind"], name: string) {
    // Keep the reviewed names and repository together, even across a tab switch.
    const next = { kind, name, owner, remotes: kind === "tag" ? remoteNames : [] };
    pending.current = next;
    setReview(next);
    setSelected([]);
    setOpen(true);
  }

  function close() {
    pending.current = null;
    setOpen(false);
  }

  function confirm() {
    if (!review || pending.current !== review || busy) return;
    close();
    if (review.kind === "tag") void deleteTag(review.name, selected, review.owner);
    else void deleteRemote(review.name, review.owner);
  }

  const tag = review?.kind === "tag";
  const description = !tag ? "git.sidebar.deleteRemoteDescription"
    : selected.length ? "git.sidebar.deleteTagRemotesDescription" : "git.sidebar.deleteTagDescription";
  const dialog = review && (
    <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(tag ? "git.sidebar.deleteTagTitle" : "git.sidebar.deleteRemoteTitle")}</DialogTitle>
          <DialogDescription>{t(description, { name: review.name, remotes: selected.join(", ") })}</DialogDescription>
        </DialogHeader>
        {review.remotes.length ? (
          <div className="grid gap-2">
            {review.remotes.map(name => (
              <label key={name} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={selected.includes(name)}
                  onCheckedChange={checked => setSelected(current => checked === true
                    ? [...current, name] : current.filter(item => item !== name))}
                />
                {t("git.sidebar.alsoDeleteFrom", { name })}
              </label>
            ))}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>{t("common.cancel")}</Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={confirm}>{t("common.delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return {
    dialog,
    requestTag: (name: string) => request("tag", name),
    requestRemote: (name: string) => request("remote", name),
  };
}
