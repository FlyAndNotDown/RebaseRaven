import { relativeToRoot } from "@/lib/p4";

export function refreshDirectories(root: string, open: Set<string>, files?: string[]) {
  const directories = ["", ...open];
  if (!files?.length) return directories;
  const paths = files.map(file => relativeToRoot(root, file));
  if (paths.some(path => !path || path.includes("...") || path.includes("*"))) return directories;
  const parents = new Set<string>();
  for (const path of paths) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
      parents.add(path.slice(0, i).toLowerCase());
    }
  }
  return directories.filter(dir => !dir || parents.has(relativeToRoot(root, dir).toLowerCase()));
}
