import { useEffect, useLayoutEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { sameRepoPath } from "@/lib/format";

type RepoChangedPayload = { path: string; paths?: string[]; overflow?: boolean };

/** Registration is async, so a callback can arrive after its owner has gone away. */
export function subscribeRepoChanges(onChange: (change: RepoChangedPayload) => void) {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<RepoChangedPayload | string>("repo-changed", ({ payload }) => {
    if (disposed) return;
    onChange(typeof payload === "string" ? { path: payload, overflow: true } : payload);
  }).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/**
 * Calls `onChange` when the file watcher reports changes in `repoPath`. The
 * argument lists the changed absolute paths, or is null when the watcher
 * overflowed and could not say which paths changed.
 */
export function useRepoChanged(repoPath: string, onChange: (changed: string[] | null) => void) {
  const callback = useRef(onChange);
  useLayoutEffect(() => {
    callback.current = onChange;
  });

  useEffect(() => {
    if (!repoPath) return;
    return subscribeRepoChanges((payload) => {
      if (!sameRepoPath(payload.path, repoPath)) return;
      callback.current(payload.overflow ? null : (payload.paths ?? []));
    });
  }, [repoPath]);
}
