import { relativeToRepo } from "@/lib/repo-paths";

function hasSelectedParent(path: string, selected: Map<string, string>) {
  for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
    if (selected.has(path.slice(0, end))) return true;
  }
  return false;
}

/** A recursive scan needs each subtree only once. Reject the entire pick if any folder is outside. */
export function addScanFolders(root: string, current: string[], chosen: string[]): string[] | null {
  const relative = relativeToRepo(root);
  if (relative(root) === null) return null;
  const selected = new Map<string, string>();
  for (const path of [...current, ...chosen]) {
    const key = relative(path);
    if (key === null) return null;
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
