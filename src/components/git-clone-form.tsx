import type { CloneFormProps } from "./clone-repository-dialog";
import { useWorkspaceNavigation } from "@/state/workspace-navigation";
import { reportError } from "@/state/repository-error";
import { useActivityActions } from "@/state/activity-context";
import { activityApi } from "@/lib/activity";
import { t, useTranslation } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFolderPicker } from "@/state/use-path-picker";
import { FolderOpenIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { ActivityBar } from "@/components/activity-progress";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { gitApi, isCancelled } from "@/lib/git";
import { createExclusiveAction } from "@/lib/async-scope";
import { joinRoot } from "@/lib/file-search";
import { useActivities } from "@/state/git-context";

// Only the Git command needs URL credentials and query parameters. Keep
// local paths (including literal # characters) and scp-style addresses intact.
function displayAddress(source: string) {
  const url = /^([a-z][a-z\d+.-]*:\/\/)([^/?#]*)([^?#]*)/i.exec(source);
  if (!url) return source;
  const [, scheme, authority, path] = url;
  return scheme + authority.slice(authority.lastIndexOf("@") + 1) + path;
}

function repoNameFromUrl(url: string) {
  const trimmed = displayAddress(url.trim()).replace(/[\\/]+$/, "");
  const withoutGit = trimmed.replace(/\.git$/i, "");
  const name = withoutGit.split(/[\\/:]/).pop()?.trim() ?? "";
  if (!isFolderName(name)) return "";
  return name;
}

function isFolderName(name: string) {
  const trimmed = name.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== "." &&
    trimmed !== ".." &&
    !/[\\/:*?"<>|]/.test(trimmed)
  );
}

export function GitCloneForm({ cloning, setCloning, onOpenChange }: CloneFormProps) {
  useTranslation();
  const { openPath } = useWorkspaceNavigation();
  const { runActivity } = useActivityActions();
  const { pickFolder, picking, isPicking } = useFolderPicker();
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [folder, setFolder] = useState("");
  const [folderEdited, setFolderEdited] = useState(false);
  const [mutation] = useState(createExclusiveAction);
  const [activityId, setActivityId] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState(false);

  const folderOk = isFolderName(folder);
  const source = url.trim();
  const destination = parent && folderOk ? joinRoot(parent, folder.trim()) : "";
  const canClone = Boolean(source && destination) && !cloning && !picking;

  function onUrlChange(next: string) {
    setUrl(next);
    if (!folderEdited) setFolder(repoNameFromUrl(next));
  }

  async function browse() {
    if (mutation.busy) return;
    const selected = await pickFolder({ title: t("desktop.cloneRepositoryDialog.choose_clone_location") });
    if (selected) setParent(selected);
  }

  async function submit() {
    if (!canClone || isPicking()) return;
    await mutation.run(async () => {
      setActivityId(null);
      setIncomplete(false);
      setCloning(true);
      try {
        const path = await runActivity(
          t("operations.cloning_repository"),
          displayAddress(source),
          id => {
            setActivityId(id);
            return gitApi.cloneRepository(source, destination, id);
          },
          true,
        );
        await openPath(path, "git");
        onOpenChange(false);
      } catch (error) {
        if (isCancelled(error)) toast.info(t("operations.cancelled_cloning_repository"));
        else reportError(error);
        setIncomplete(true);
      } finally {
        setActivityId(null);
        setCloning(false);
      }
    });
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("desktop.appMenu.open_remote_repository")}</DialogTitle>
        <DialogDescription>
          {t("desktop.cloneRepositoryDialog.clones_a_remote_repository_into_a_local_folder")}</DialogDescription>
      </DialogHeader>
      <div className="mt-3 grid min-w-0 gap-4">
        <div className="grid gap-2">
          <Label htmlFor="clone-url">URL</Label>
          <Input
            id="clone-url"
            className="font-mono"
            autoFocus
            disabled={cloning}
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            placeholder="https://github.com/org/repo.git"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="clone-folder">{t("desktop.cloneRepositoryDialog.folder_name")}</Label>
          <Input
            id="clone-folder"
            className="font-mono"
            disabled={cloning}
            value={folder}
            onChange={(event) => {
              setFolderEdited(true);
              setFolder(event.target.value);
            }}
            placeholder="repo"
          />
          {folder.trim() && !folderOk ? (
            <p className="text-xs text-destructive">
              {t("desktop.cloneRepositoryDialog.folder_name_cannot_include")}</p>
          ) : null}
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="clone-parent">{t("desktop.cloneRepositoryDialog.location")}</Label>
          <div className="flex min-w-0 gap-2">
            <HoverTip label={parent}>
              <Input
                id="clone-parent"
                className="min-w-0 font-mono"
                readOnly
                value={parent}
                placeholder={t("desktop.cloneRepositoryDialog.choose_a_parent_folder")}
              />
            </HoverTip>
            <Button
              type="button"
              variant="outline"
              disabled={cloning || picking}
              onClick={() => void browse()}
            >
              <FolderOpenIcon data-icon="inline-start" />
              {t("desktop.cloneRepositoryDialog.browse")}</Button>
          </div>
          {destination ? (
            <HoverTip label={destination}>
              <p className="truncate font-mono text-[11px] text-muted-foreground">{destination}</p>
            </HoverTip>
          ) : null}
        </div>
      </div>
      <GitCloneActivity activityId={activityId} cloning={cloning} canClone={canClone} incomplete={incomplete} onClose={() => onOpenChange(false)} />
    </form>
  );
}

function GitCloneActivity({ activityId, cloning, canClone, incomplete, onClose }: {
  activityId: string | null;
  cloning: boolean;
  canClone: boolean;
  incomplete: boolean;
  onClose: () => void;
}) {
  useTranslation();
  const activity = useActivities().find((item) => item.id === activityId);
  const latest = useRef(activity);
  const liveId = useRef(activityId);
  const cancellingRequest = useRef<string | null>(null);
  const [snapshot, setSnapshot] = useState(activity);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<{ id: string; message: string } | null>(null);
  const cancelling = cloning && activityId !== null && cancellingId === activityId;
  const shown = activity ? snapshot?.id === activityId ? snapshot : activity : undefined;
  const progress = shown?.progress === undefined || !Number.isFinite(shown.progress)
    ? undefined
    : Math.max(0, Math.min(100, Math.round(shown.progress)));

  useLayoutEffect(() => { latest.current = activity; }, [activity]);
  useLayoutEffect(() => {
    liveId.current = activityId;
    cancellingRequest.current = null;
    return () => { liveId.current = null; };
  }, [activityId]);
  useEffect(() => {
    if (!cloning) return;
    const timer = window.setInterval(() => {
      setSnapshot((current) => current === latest.current ? current : latest.current);
    }, 150);
    return () => window.clearInterval(timer);
  }, [cloning]);

  async function cancel() {
    if (!cloning || !activityId || !activity?.cancellable || cancellingRequest.current === activityId) return;
    const id = activityId;
    cancellingRequest.current = id;
    setCancellingId(id);
    setCancelError(null);
    let accepted = false;
    try {
      accepted = await activityApi.cancel(id);
      if (liveId.current !== id) return;
      if (!accepted) {
        setCancellingId(null);
        setCancelError({ id, message: t("desktop.cloneRepositoryDialog.cancellation_is_not_available_yet_try_again_shortly") });
      }
    } catch {
      if (liveId.current === id) {
        setCancellingId(null);
        setCancelError({ id, message: t("desktop.cloneRepositoryDialog.could_not_cancel_cloning_try_again") });
      }
    } finally {
      if (!accepted && cancellingRequest.current === id) cancellingRequest.current = null;
    }
  }

  return (
    <>
      {cloning ? (
        <div className="mt-4 grid gap-2 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-3 text-xs">
            <p role="status">{cancelling ? t("desktop.cloneRepositoryDialog.cancelling_clone") : activity ? t("desktop.cloneRepositoryDialog.cloning_repository") : activityId ? t("desktop.cloneRepositoryDialog.opening_repository") : t("desktop.cloneRepositoryDialog.preparing_clone")}</p>
            {progress !== undefined && !cancelling ? <span className="shrink-0 tabular-nums text-muted-foreground">{progress}%</span> : null}
          </div>
          {shown ? <div role="progressbar" aria-label={t("desktop.cloneRepositoryDialog.clone_progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><ActivityBar activity={{ ...shown, progress }} /></div> : null}
          {shown?.detail ? <p className="truncate font-mono text-[11px] text-muted-foreground">{shown.detail}</p> : null}
          {activity && cancelError?.id === activityId ? <p role="alert" className="text-xs text-destructive">{cancelError.message}</p> : null}
        </div>
      ) : incomplete ? <p role="status" className="mt-4 text-xs text-muted-foreground">{t("desktop.cloneRepositoryDialog.clone_did_not_complete_check_the_details_and")}</p> : null}
      <DialogFooter className="mt-4">
        <Button type="button" variant="outline" disabled={cloning && (!activity?.cancellable || cancelling)} onClick={() => { if (cloning) void cancel(); else onClose(); }}>
          {cancelling ? t("desktop.cloneRepositoryDialog.cancelling") : cloning ? t("desktop.cloneRepositoryDialog.cancel_clone") : t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!canClone}>
          {cloning ? <Loader2Icon className="animate-spin motion-reduce:animate-none" /> : null}
          {t("desktop.cloneRepositoryDialog.clone")}</Button>
      </DialogFooter>
    </>
  );
}
