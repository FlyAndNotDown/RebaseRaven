import { relativeToRepo } from "./repo-paths";

export function refreshDirectories(root: string, open: ReadonlySet<string>, files?: string[]) {
  const directories = ["", ...open];
  if (!files?.length) return directories;
  const relative = relativeToRepo(root);
  const parents = new Set<string>();
  for (const file of files) {
    const path = relative(file)?.toLowerCase();
    if (!path || path.includes("...") || path.includes("*")) return directories;
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
      parents.add(path.slice(0, i));
    }
  }
  return directories.filter(dir => !dir || parents.has(relative(dir)?.toLowerCase() ?? ""));
}
