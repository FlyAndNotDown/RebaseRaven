import { activityApi } from "./activity";
import { pathsIgnoreCase } from "@/lib/format";
import { relativeToRepo } from "@/lib/repo-paths";

function hasSelectedParent(path: string, selected: Map<string, string>) {
  for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
    if (selected.has(path.slice(0, end))) return true;
  }
  return false;
}

/** A recursive scan needs each subtree only once. Reject the entire pick if any folder is outside. */
export function addScanFolders(root: string, current: string[], chosen: string[]): string[] | null {
  const ignoreCase = pathsIgnoreCase();
  if (!root || root.split(ignoreCase ? /[\\/]/ : "/").includes("..")) return null;
  const relative = relativeToRepo(root, ignoreCase);
  const selected = new Map<string, string>();
  for (const path of [...current, ...chosen]) {
    const key = relative(path);
    if (key === null || key.split("/").includes("..")) return null;
    if (!selected.has(key)) selected.set(key, path);
  }
  const whole = selected.get("");
  if (whole !== undefined) return [whole];
  const folders: string[] = [];
  for (const [key, path] of selected) {
    if (!hasSelectedParent(key, selected)) folders.push(path);
  }
  return folders;
}

export async function abortableScan<T>(signal: AbortSignal, id: string, read: () => Promise<T>) {
  signal.throwIfAborted();
  const abort = () => { void activityApi.cancel(id).catch(() => {}); };
  signal.addEventListener("abort", abort, {once: true});
  try {
    return await read();
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Reserve before dispatch so cancellation can win even while the worker is queued. */
export async function withP4Read<T>(signal: AbortSignal, read: (id: string) => Promise<T>) {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const reservation = await activityApi.reserve(id);
  let result: T;
  try {
    result = await abortableScan(signal, id, () => read(id));
  } finally {
    await reservation.close();
  }
  // Native completion can race cancellation or the release of the reservation.
  signal.throwIfAborted();
  return result;
}
