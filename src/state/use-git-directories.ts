import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage, gitApi } from "@/lib/git";
import { DirectoryQueue } from "@/lib/directory-queue";
import { directoryListing } from "@/lib/file-tree-rows";
import { errorCode } from "@/lib/native-error";
import { dirsToReload } from "@/lib/repo-paths";
import type { DirEntry } from "@/types/git";
import { useRepoChanged } from "./use-repo-changed";

export function useGitDirectories(repoPath: string, open: ReadonlySet<string>, invalidateSearch: () => void) {
  const [entries, setEntries] = useState<Record<string, DirEntry[]>>({});
  const entriesRef = useRef(entries);
  const [reads] = useState(() => new DirectoryQueue<DirEntry[]>());
  const directoryLoads = useRef(new Map<string, { refresh: boolean }>());
  const [loadingDirs, setLoadingDirs] = useState<ReadonlySet<string>>(() => new Set([""]));
  useLayoutEffect(() => {
    entriesRef.current = entries;
  });

  const loadDir = useCallback(async (dir: string, quiet = false) => {
    const requests = directoryLoads.current;
    if (!repoPath || requests.has(dir)) return;
    const read = { refresh: false };
    requests.set(dir, read);
    try {
      do {
        try {
          const items = await reads.run(dir, () => {
            // An event received in the queue is already covered by this read.
            read.refresh = false;
            setLoadingDirs(current => current.has(dir) ? current : new Set(current).add(dir));
            return gitApi.listDirectory(repoPath, dir);
          });
          if (requests.get(dir) !== read) return;
          setEntries(current => ({ ...current, [dir]: items }));
        } catch (error) {
          if (requests.get(dir) !== read) return;
          if (!quiet) toast.error(errorMessage(error));
          else if (errorCode(error) === "folderMissing") {
            // Transient I/O failures must not evict a valid listing.
            setEntries(current => {
              const { [dir]: _gone, ...rest } = current;
              return rest;
            });
          }
        }
        quiet = true;
      } while (read.refresh);
    } finally {
      if (requests.get(dir) === read) {
        requests.delete(dir);
        setLoadingDirs(current => {
          const next = new Set(current);
          next.delete(dir);
          return next;
        });
      }
    }
  }, [repoPath, reads]);

  // The workspace remounts per repository, so the root is listed once here.
  useEffect(() => {
    const requests = directoryLoads.current;
    void loadDir("");
    return () => {
      requests.clear();
      reads.reset();
    };
  }, [loadDir, reads]);

  // Folders opened on another view's behalf are listed here.
  useEffect(() => {
    for (const dir of open) {
      if (dir && !directoryListing(entriesRef.current, dir)) void loadDir(dir, true);
    }
  }, [loadDir, open]);

  useRepoChanged(repoPath, (changed) => {
    invalidateSearch();
    // Include first reads and temporarily missing expanded folders. A burst
    // during one listing needs just one follow-up, even before its first render.
    const requests = directoryLoads.current;
    const dirs = new Set(["", ...open, ...requests.keys(), ...Object.keys(entriesRef.current)]);
    for (const dir of dirsToReload(repoPath, changed, [...dirs])) {
      const pending = requests.get(dir);
      if (pending) pending.refresh = true;
      else void loadDir(dir, true);
    }
  });

  return { entries, loadingDirs, loadDir };
}
