import { t, useTranslation } from "@/i18n";
import { memo, useState } from "react";
import { ArchiveRestoreIcon, CheckIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  LazyContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useGitPick } from "@/state/git-context";
import type { StashInfo } from "@/types/git";

export function StashPane() {
  useTranslation();
  const { stashes, stashSelection, selectStash, stashApply, stashPop, stashDrop } = useGitPick([
    "stashes",
    "stashSelection",
    "selectStash",
    "stashApply",
    "stashPop",
    "stashDrop",
  ]);
  const [dropping, setDropping] = useState<StashInfo | null>(null);
  // Do not leave a confirmation describing a different stash after a refresh.
  if (dropping && !stashes.some(item => item.entryId === dropping.entryId && item.index === dropping.index)) {
    setDropping(null);
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <ScrollArea
        className="min-h-0 min-w-0 flex-1"
        viewportClassName="[&>div]:w-full [&>div]:min-w-0 [&>div]:max-w-full"
      >
        {stashes.length === 0 ? (
          <p className="px-3 py-3 text-sm text-muted-foreground">{t("git.ui.no_stashes_yet")}</p>
        ) : (
          <div className="w-full min-w-0 px-2 py-1">
            {stashes.map((stash) => (
              <StashRow
                key={stash.entryId}
                stash={stash}
                selected={stashSelection?.entryId === stash.entryId}
                onSelect={selectStash}
                onApply={stashApply}
                onPop={stashPop}
                onDrop={setDropping}
              />
            ))}
          </div>
        )}
      </ScrollArea>

      <Dialog
        open={!!dropping}
        onOpenChange={(open) => {
          if (!open) setDropping(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("git.ui.drop_stash")}</DialogTitle>
            <DialogDescription>
              {t("git.dynamic.dropStash", { stash: dropping ? `stash@{${dropping.index}}` : "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDropping(null)}>{t("git.ui.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (dropping) void stashDrop(dropping.entryId);
                setDropping(null);
              }}
            >{t("git.ui.drop")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function StashComposer() {
  useTranslation();
  const { stashSave } = useGitPick(["stashSave"]);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [saving, setSaving] = useState(false);

  async function submitStash() {
    if (saving) return;
    const next = message;
    setSaving(true);
    try {
      if (await stashSave(next.trim(), includeUntracked)) {
        setMessage((current) => (current === next ? "" : current));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="shrink-0 border-t p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submitStash();
      }}
    >
      <Textarea
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        placeholder={t("git.ui.stash_message")}
        className="min-h-16 resize-none"
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Checkbox
            id="include-untracked"
            checked={includeUntracked}
            onCheckedChange={(value) => setIncludeUntracked(value === true)}
          />
          <Label htmlFor="include-untracked" className="font-normal text-muted-foreground">{t("git.ui.include_untracked")}</Label>
        </div>
        <Button type="submit" disabled={saving}>{t("git.ui.stash_changes")}</Button>
      </div>
    </form>
  );
}

const StashRow = memo(function StashRow({
  stash,
  selected,
  onSelect,
  onApply,
  onPop,
  onDrop,
}: {
  stash: StashInfo;
  selected: boolean;
  onSelect: (stash: StashInfo) => void;
  onApply: (entryId: string) => void;
  onPop: (entryId: string) => void;
  onDrop: (stash: StashInfo) => void;
}) {
  useTranslation();
  const label = stash.message || t("git.ui.no_message");

  return (
    <LazyContextMenu content={() => (
      <ContextMenuContent className="min-w-36">
        <ContextMenuItem onClick={() => onApply(stash.entryId)}>
          <CheckIcon />{t("git.ui.apply")}</ContextMenuItem>
        <ContextMenuItem onClick={() => onPop(stash.entryId)}>
          <ArchiveRestoreIcon />{t("git.ui.pop")}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={() => onDrop(stash)}>
          <Trash2Icon />{t("git.ui.drop")}</ContextMenuItem>
      </ContextMenuContent>
    )}>
      <HoverTip label={label}>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              "block w-full min-w-0 overflow-hidden rounded-md px-1.5 py-2 text-left hover:bg-muted/70",
              selected && "bg-muted",
            )}
            onClick={() => onSelect(stash)}
          >
            <div className="truncate text-sm">{label}</div>
            <div className="mt-0.5 flex min-w-0 items-center gap-2 font-mono text-[11px] text-muted-foreground">
              <span className="shrink-0">{`stash@{${stash.index}}`}</span>
              <span className="min-w-0 truncate">{stash.id.slice(0, 7)}</span>
            </div>
          </button>
        </ContextMenuTrigger>
      </HoverTip>
    </LazyContextMenu>
  );
});
