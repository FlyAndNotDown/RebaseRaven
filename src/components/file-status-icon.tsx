import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { HoverTip } from "@/components/ui/tooltip";
import { ownValue } from "@/lib/record";
import type { FileKind, FileStatus } from "@/types/git";

// Keep the mark inside the fold and the bottom edge, even in clipped tree rows.
const marks = {
  plain: { color: "text-muted-foreground", symbol: null },
  lfs: {
    color: "text-muted-foreground",
    symbol: <path strokeWidth="1" d="M8 6 11 7.6v3.5l-3 1.6-3-1.6V7.6ZM5 7.6 8 9.2l3-1.6M8 9.2v3.5" />,
  },
  add: { color: "text-diff-add", symbol: <path d="M5.5 9.5h5M8 7v5" /> },
  remove: { color: "text-diff-del", symbol: <path d="M5.5 9.5h5" /> },
  edit: {
    color: "text-diff-hunk",
    symbol: <path fill="currentColor" stroke="none" d="m5 12.5.5-2.25 3.1-3.1 1.75 1.75-3.1 3.1Zm4.05-5.8.3-.3a.8.8 0 0 1 1.13 0l.62.62a.8.8 0 0 1 0 1.13l-.3.3Z" />,
  },
  transfer: { color: "text-diff-hunk", symbol: <path d="M5 9.5h6m-2.5-2.4 2.5 2.4-2.5 2.4" /> },
  conflict: {
    color: "text-status-warning",
    symbol: <><path d="M8 6.5v3" strokeWidth="1.8" /><circle cx="8" cy="12" r=".9" fill="currentColor" stroke="none" /></>,
  },
  untracked: {
    color: "text-muted-foreground",
    symbol: <><path d="M6.2 7.45C6.65 5.3 9.9 5.6 9.9 7.5c0 1.4-1.9 1.35-1.9 2.3" /><circle cx="8" cy="12" r=".85" fill="currentColor" stroke="none" /></>,
  },
  clean: { color: "text-muted-foreground", symbol: <path d="m5.2 9.6 1.9 1.9 3.8-4" /> },
  sync: { color: "text-status-warning", symbol: <path d="M8 6.7v5.6m-2.5-2.5 2.5 2.5 2.5-2.5" /> },
  opened: {
    color: "text-muted-foreground",
    symbol: <><circle cx="8" cy="8" r="1.6" stroke="none" fill="currentColor" /><path d="M5.4 12.2c.45-2.35 4.75-2.35 5.2 0" /></>,
  },
  locked: {
    color: "text-diff-del",
    symbol: <><path d="M6.4 9V8a1.6 1.6 0 0 1 3.2 0v1" strokeWidth="1.2" /><rect x="5.2" y="8.8" width="5.6" height="3.9" rx=".85" stroke="none" fill="currentColor" /></>,
  },
};

// A small visual vocabulary, with the exact operation preserved for each VCS.
type State = readonly [mark: typeof marks[keyof typeof marks], label: string];
const states: Record<FileKind, State> & Record<string, State> = {
  lfs: [marks.lfs, "git.lfs.title"],
  added: [marks.add, "git-files.status.added"],
  deleted: [marks.remove, "git-files.status.deleted"],
  modified: [marks.edit, "git-files.status.modified"],
  typechange: [marks.edit, "git-files.status.typechange"],
  renamed: [marks.transfer, "git-files.status.renamed"],
  copied: [marks.transfer, "git-files.status.copied"],
  conflicted: [marks.conflict, "git-files.status.conflicted"],
  untracked: [marks.untracked, "git-files.status.untracked"],
  add: [marks.add, "p4.status.add"],
  delete: [marks.remove, "p4.status.delete"],
  edit: [marks.edit, "p4.status.edit"],
  integrate: [marks.transfer, "p4.status.integrate"],
  integrated: [marks.transfer, "p4.integration.actions.integrate"],
  branch: [marks.transfer, "p4.integration.actions.branch"],
  "move/add": [marks.add, "p4.integration.actions.move_add"],
  "move/delete": [marks.remove, "p4.integration.actions.move_delete"],
  conflict: [marks.conflict, "p4.status.needsResolve"],
  local: [marks.untracked, "p4.status.local"],
  current: [marks.plain, "p4.status.current"],
  clean: [marks.clean, "p4.status.unchanged"],
  stale: [marks.sync, "p4.status.notLatest"],
  notSynced: [marks.sync, "p4.status.notSynced"],
  other: [marks.opened, "p4.status.openedOther"],
  locked: [marks.locked, "p4.status.lockedOther"],
};

export function fileStatusLabel(status: string | undefined, t: TFunction) {
  const state = status && ownValue(states, status);
  return state ? t(state[1]) : "";
}

export function gitFileLabel({ path, oldPath, kind }: Pick<FileStatus, "path" | "oldPath" | "kind">, t: TFunction) {
  const location = oldPath ? `${oldPath} → ${path}` : path;
  return [location, fileStatusLabel(kind, t)].filter(Boolean).join(" · ");
}

export function FileStatusIcon({ status, withTip }: { status?: string; withTip?: boolean }) {
  const { t } = useTranslation();
  const state = ownValue(states, status ?? "");
  const mark = state?.[0] ?? marks.plain;
  const label = state && t(state[1]);
  const icon = (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      className={`size-4 shrink-0 ${mark.color}`} strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round"
      role={label ? "img" : undefined} aria-label={label} aria-hidden={!label}>
      <path d="M10 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5Z"
        fill="currentColor" fillOpacity={mark === marks.plain ? 0 : 0.09} />
      <path d="M10 1.5V4a1 1 0 0 0 1 1h2.5" />
      <g strokeWidth="1.5">{mark.symbol}</g>
    </svg>
  );
  return withTip && label ? <HoverTip label={label}><span className="inline-flex shrink-0">{icon}</span></HoverTip> : icon;
}
