import { formatDate, t } from "@/i18n";

function formatCalendarDate(date: Date, withYear: boolean): string {
  // Read the local calendar day first, then reuse the same formatter even
  // if the system time zone changes while the app is running.
  const day = new Date(0);
  day.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  return formatDate(day, { timeZone: "UTC", month: "short", day: "numeric", ...(withYear ? { year: "numeric" } as const : {}) });
}

export function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const then = timestamp * 1000;
  const delta = Math.max(0, now - then);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return t("time.now");
  if (delta < hour) {
    const value = Math.floor(delta / minute);
    return t("time.minutes", { count: value });
  }
  if (delta < day) {
    const value = Math.floor(delta / hour);
    return t("time.hours", { count: value });
  }
  if (delta < 7 * day) {
    const value = Math.floor(delta / day);
    return t("time.days", { count: value });
  }
  const date = new Date(then);
  return formatCalendarDate(date, date.getFullYear() !== new Date(now).getFullYear());
}

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localMinute(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${localDate(date)} ${hours}:${minutes}`;
}

/** Calendar date for the blame gutter, zero-padded so columns line up: 2014-03-16. */
export function formatBlameWhen(timestamp: number): string {
  return localDate(new Date(timestamp * 1000));
}

export function formatAbsoluteTime(timestamp: number): string {
  return localMinute(new Date(timestamp * 1000));
}

/** Absolute time with seconds, for a tooltip beside the minute-precision label. */
export function formatExactTime(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${localMinute(date)}:${seconds}`;
}

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

/** Resolve collisions against the entire list, including rows outside the viewport. */
export function duplicateFilePaths(paths: Iterable<string>) {
  const seen = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const path of paths) {
    const name = fileName(path);
    const previous = seen.get(name);
    if (previous === path) continue;
    if (previous) {
      duplicates.add(previous);
      duplicates.add(path);
    } else {
      seen.set(name, path);
    }
  }

  const labels = new Map<string, string>();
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
      if (depth >= parts.length || counts.get(suffix) === 1) labels.set(path, suffix);
      else remaining.push({ path, parts });
    }
  }
  return labels;
}

export function parentPath(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

export function stripWindowsPrefix(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) return `\\\\${path.slice(8)}`;
  return path.startsWith("\\\\?\\") ? path.slice(4) : path;
}

export function displayPath(path: string): string {
  return stripWindowsPrefix(path).normalize("NFC");
}

function runtimePlatform(): string {
  const runtime = globalThis as { process?: { platform?: string } };
  return runtime.process?.platform ?? "";
}

/** Only Windows can safely fold path case without probing the filesystem. */
export function pathsIgnoreCase(): boolean {
  const agent = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/windows/i.test(agent)) return true;
  if (/linux|macintosh|mac os x/i.test(agent)) return false;
  const platform = runtimePlatform();
  return platform === "win32";
}

export function foldRepoPath(path: string, ignoreCase: boolean): string {
  if (ignoreCase) {
    return stripWindowsPrefix(path).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  }
  return path === "/" ? path : path.replace(/\/+$/, "");
}

export function normalizeRepoPath(path: string): string {
  return foldRepoPath(path, pathsIgnoreCase());
}

export function sameRepoPath(a: string, b: string): boolean {
  return normalizeRepoPath(a) === normalizeRepoPath(b);
}

export function pathSegments(path: string): string[] {
  return displayPath(path)
    .replace(/[/\\]+$/, "")
    .split(/[/\\]+/)
    .filter(Boolean);
}

export function disambiguateRepoLabels(repos: readonly { id?: string; path: string; name: string }[]): Map<string, string> {
  const items = repos.map((repo) => {
    const segments = pathSegments(repo.path);
    return {
      id: repo.id ?? repo.path,
      name: repo.name || segments[segments.length - 1] || "repository",
      segments,
    };
  });
  const labels = new Map<string, string>();
  const groups = new Map<string, typeof items>();
  for (const item of items) {
    const key = item.name.toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    if (group.length === 1) {
      labels.set(group[0].id, group[0].name);
      continue;
    }

    const maxDepth = Math.max(...group.map((item) => item.segments.length), 2);
    for (let depth = 2; depth <= maxDepth; depth += 1) {
      const next = group.map((item) => ({
        id: item.id,
        label: repoLabelAtDepth(item.name, item.segments, depth),
      }));
      const counts = new Map<string, number>();
      for (const item of next) {
        const key = item.label.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (next.every((item) => counts.get(item.label.toLowerCase()) === 1) || depth === maxDepth) {
        for (const item of next) labels.set(item.id, item.label);
        break;
      }
    }
  }
  return labels;
}

function repoLabelAtDepth(name: string, segments: string[], depth: number): string {
  if (depth <= 1 || segments.length <= 1) return name;
  const used = Math.min(depth, segments.length);
  const parents = segments.slice(-used, -1);
  return parents.length > 0 ? `${name} (${parents.join("/")})` : name;
}
