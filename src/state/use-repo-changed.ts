import { useEffect, useLayoutEffect, useRef } from "react";
import { subscribeNativeEvent } from "./native-events";
import { sameRepoPath } from "@/lib/format";

type RepoChangedPayload = { path: string; paths?: string[]; overflow?: boolean };

export function subscribeRepoChanges(onChange: (change: RepoChangedPayload) => void) {
  return subscribeNativeEvent<RepoChangedPayload | string>("repo-changed", payload => {
    onChange(typeof payload === "string" ? { path: payload, overflow: true } : payload);
  });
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
