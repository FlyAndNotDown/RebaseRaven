import { PathLabel } from "@/components/path-label";
import { depotBase } from "@/lib/p4";

/** Resolve collisions against the entire list, including rows outside the viewport. */
export function fileParentHints(files: readonly { depotPath: string }[]) {
  const seen = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const { depotPath } of files) {
    const name = depotBase(depotPath);
    const previous = seen.get(name);
    if (previous) {
      duplicates.add(previous);
      duplicates.add(depotPath);
    } else {
      seen.set(name, depotPath);
    }
  }

  const hints = new Map<string, string>();
  let remaining = [...duplicates].map(path => ({ path, parts: path.split("/").filter(Boolean) }));
  for (let depth = 2; remaining.length; depth++) {
    const counts = new Map<string, number>();
    const candidates = remaining.map(({ path, parts }) => {
      const suffix = parts.slice(-depth).join("/");
      counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
      return { path, parts, suffix };
    });
    remaining = [];
    for (const { path, parts, suffix } of candidates) {
      if (depth >= parts.length || counts.get(suffix) === 1) hints.set(path, suffix.slice(0, suffix.lastIndexOf("/")));
      else remaining.push({ path, parts });
    }
  }
  return hints;
}

export function ChangeFilePath({ path, hint }: { path: string; hint?: string }) {
  return <span className="flex min-w-0 flex-1 items-baseline gap-2 font-mono">
    <span className={hint ? "max-w-[65%] shrink-0 truncate" : "truncate"}>{depotBase(path)}</span>
    {hint && <PathLabel path={hint} title={path} className="text-[11px] text-muted-foreground" />}
  </span>;
}

export function P4StreamName({ path }: { path: string }) {
  return <PathLabel path={path} className="max-w-[60%] text-[11px] text-muted-foreground" />;
}

export function ShelfFilePath({ path, directory }: { path: string; directory: string }) {
  const name = depotBase(path);
  const parent = path.slice(directory.length, path.lastIndexOf("/"));
  return <span title={path} className="flex min-w-0 flex-1 items-baseline gap-2 font-mono text-[11px]">
    <span className="max-w-full shrink-0 truncate">{name}</span>
    {parent && <PathLabel path={parent} title={path} className="text-muted-foreground" />}
  </span>;
}
