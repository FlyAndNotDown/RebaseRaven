import { useWorkspaceNavigation } from "@/state/workspace-navigation";
import { errorCode } from "@/lib/native-error";
import { t, useTranslation } from "@/i18n";
import { useState } from "react";
import { useDialogAction } from "./use-dialog-action";
import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { FolderOpenIcon, InfoIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HoverTip } from "@/components/ui/tooltip";
import { errorMessage, gitApi } from "@/lib/git";
import { useWorkspacePick } from "@/state/workspace-context";

type InitializeAction = "browse" | "initialize";

export function InitializeRepositoryDialog({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const action = useDialogAction<InitializeAction>(open ? "open" : "closed", !open);
  const busy = action.busy !== null;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent
        className="sm:max-w-lg"
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
        onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }}
      >
        <InitializeForm onOpenChange={onOpenChange} action={action} />
      </DialogContent>
    </Dialog>
  );
}

function InitializeForm({ onOpenChange, action }: {
  onOpenChange: (open: boolean) => void;
  action: ReturnType<typeof useDialogAction<InitializeAction>>;
}) {
  useTranslation();
  const { openPath } = useWorkspaceNavigation();
  const { setOpenPanel } = useWorkspacePick(["setOpenPanel"]);
  const [path, setPath] = useState("");
  const [branch, setBranch] = useState("main");
  const [error, setError] = useState<{message: string; code?: string} | null>(null);
  const { busy: activity, blocked: busy, run } = action;

  function failed(caught: unknown) {
    setError({ message: errorMessage(caught), code: errorCode(caught) });
  }

  function browse() {
    void run("browse", () => {
      setError(null);
      return chooseFolder({
        directory: true,
        multiple: false,
        title: t("desktop.initializeRepositoryDialog.choose_a_folder_to_initialize"),
      });
    }, selected => {
      if (typeof selected === "string") setPath(selected);
    }, failed);
  }

  function initialize() {
    if (!path.trim() || !branch.trim()) return;
    void run("initialize", () => {
      setError(null);
      return gitApi.initializeRepository(path, branch.trim());
    }, initialized => {
      onOpenChange(false);
      void openPath(initialized, "git");
    }, failed);
  }

  return (
    <form aria-busy={busy} onSubmit={(event) => { event.preventDefault(); initialize(); }}>
      <DialogHeader>
        <DialogTitle>{t("desktop.initializeRepositoryDialog.initialize_git_repository")}</DialogTitle>
        <DialogDescription>{t("desktop.initializeRepositoryDialog.create_a_git_repository_in_an_existing_folder")}</DialogDescription>
      </DialogHeader>
      <p role="status" className="sr-only">{activity === "initialize" ? t("desktop.initializeRepositoryDialog.initializing_repository") : activity === "browse" ? t("desktop.initializeRepositoryDialog.choosing_a_folder") : ""}</p>
      <div className="my-4 grid gap-4">
        <div className="grid gap-2">
          <div className="flex items-center gap-1">
            <Label htmlFor="initialize-path">{t("desktop.initializeRepositoryDialog.folder")}</Label>
            <HoverTip label={t("desktop.initializeRepositoryDialog.choose_a_folder_outside_an_existing_git_worktree")}>
              <Button variant="ghost" size="icon-xs" aria-label={t("desktop.initializeRepositoryDialog.initialization_scope")}><InfoIcon /></Button>
            </HoverTip>
          </div>
          <div className="flex min-w-0 gap-2">
            <Input
              id="initialize-path"
              className="min-w-0 font-mono"
              autoFocus
              value={path}
              disabled={busy}
              placeholder={t("desktop.initializeRepositoryDialog.absolute_folder_path")}
              aria-describedby={error ? "initialize-error" : undefined}
              onChange={(event) => { setPath(event.target.value); setError(null); }}
            />
            <Button variant="outline" disabled={busy} onClick={browse}>
              <FolderOpenIcon />
              {activity === "browse" ? t("desktop.initializeRepositoryDialog.choosing") : t("desktop.cloneRepositoryDialog.browse")}
            </Button>
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="initialize-branch">{t("desktop.initializeRepositoryDialog.initial_branch")}</Label>
          <Input
            id="initialize-branch"
            className="font-mono"
            value={branch}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            aria-describedby={error ? "initialize-error" : undefined}
            onChange={(event) => { setBranch(event.target.value); setError(null); }}
          />
        </div>
        {error ? (
          <div id="initialize-error" role="alert" className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
            <p className="break-words whitespace-pre-wrap">{error.message}</p>
            {error.code === "gitMissing" ? <Button variant="outline" size="sm" className="w-fit" onClick={() => { onOpenChange(false); setOpenPanel("settings"); }}>{t("desktop.initializeRepositoryDialog.open_settings")}</Button> : null}
          </div>
        ) : null}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy || !path.trim() || !branch.trim()}>
          {activity === "initialize" ? <Loader2Icon className="animate-spin motion-reduce:animate-none" /> : null}
          {activity === "initialize" ? t("desktop.initializeRepositoryDialog.initializing") : t("desktop.initializeRepositoryDialog.initialize")}
        </Button>
      </DialogFooter>
    </form>
  );
}
