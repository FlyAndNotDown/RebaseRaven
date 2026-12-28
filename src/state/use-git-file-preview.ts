import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { errorMessage, gitApi, isCancelled } from "@/lib/git";
import { touchesFile } from "@/lib/repo-paths";
import type { BlameHunk, FileText } from "@/types/git";
import { useActivityActions } from "./activity-context";
import { useRepoChanged } from "./use-repo-changed";

type Preview =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; file: FileText; hunks: BlameHunk[] | null; blaming: boolean };

/** The file pane is keyed by path. Initial reads and watcher refreshes have one owner. */
export function useGitFilePreview(repoPath: string, path: string, enabled: boolean) {
  const { beginActivity, endActivity } = useActivityActions();
  const [preview, setPreview] = useState<Preview>({ status: "loading" });
  const owner = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async (quiet: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    owner.current?.abort();
    const controller = new AbortController();
    owner.current = controller;
    const { signal } = controller;
    let activity = quiet ? null : beginActivity(t("git-files.readingFile"), path);
    const finish = () => {
      if (activity !== null) endActivity(activity);
      activity = null;
    };
    signal.addEventListener("abort", finish, { once: true });
    let reader: Awaited<ReturnType<typeof gitApi.openFilePreview>> | undefined;
    const release = () => {
      void reader?.close()?.catch(() => {});
      reader = undefined;
    };
    signal.addEventListener("abort", release, { once: true });
    let file: FileText | undefined;
    try {
      reader = await gitApi.openFilePreview(repoPath, path);
      file = reader.file;
      if (signal.aborted) return;
      finish();
      setPreview({ status: "ready", file, hunks: null, blaming: enabled && Boolean(reader.blame) });
      if (!enabled || !reader.blame) return;
      if (!quiet) activity = beginActivity(t("git-files.blamingFile"), path);
      const hunks = await reader.blame();
      if (!signal.aborted) setPreview({ status: "ready", file, hunks, blaming: false });
    } catch (error) {
      if (signal.aborted) return;
      if (file) {
        setPreview({ status: "ready", file, hunks: null, blaming: false });
        if (!quiet && !isCancelled(error)) toast.error(errorMessage(error));
      } else {
        setPreview({ status: "error", message: errorMessage(error) });
      }
    } finally {
      release();
      finish();
      if (owner.current === controller) owner.current = null;
    }
  }, [beginActivity, endActivity, path, repoPath, enabled]);

  useEffect(() => {
    let live = true;
    queueMicrotask(() => { if (live) void load(false); });
    return () => {
      live = false;
      owner.current?.abort();
      window.clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [load]);

  useRepoChanged(repoPath, changed => {
    if (!touchesFile(repoPath, changed, path)) return;
    owner.current?.abort();
    // Coalesce a save burst without postponing the read indefinitely.
    if (timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      void load(true);
    }, 100);
  });

  return { preview, retry: () => { setPreview({ status: "loading" }); void load(false); } };
}
