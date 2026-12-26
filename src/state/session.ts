import { normalizeRepoPath, pathSegments, sameRepoPath } from "@/lib/format";
import type { CommitDraft, CommitEditorState } from "./commit-editor";
export type { CommitDraft } from "./commit-editor";
import type { FileDiff } from "@/types/diff";
import type {
  AppSession,
  CommitDetails,
  CommitSummary,
  RecentRepo,
  RevisionComparison,
  Selection,
  StashDetails,
  VcsKind,
  WorkspaceSnapshot,
} from "@/types/git";

export type View = "changes" | "history" | "stash" | "files";
export type ResetMode = "soft" | "mixed" | "hard" | "merge" | "keep";
export const WELCOME_TAB_ID = "welcome";
export const COMMIT_PAGE = 80;

/** Detached snapshots may still use "HEAD" as their display name. */
export function checkedOutBranch(snapshot: WorkspaceSnapshot | null | undefined) {
  return snapshot?.repo.isDetached ? null : snapshot?.repo.currentBranch ?? null;
}

export function defaultFetchRemote(snapshot: WorkspaceSnapshot | null | undefined) {
  const names = snapshot?.remotes.map((remote) => remote.name) ?? [];
  const upstream = snapshot?.repo.upstream;
  if (upstream) {
    const match = names
      .filter((name) => upstream === name || upstream.startsWith(`${name}/`))
      .sort((left, right) => right.length - left.length)[0];
    if (match) return match;
    const slash = upstream.indexOf("/");
    if (slash > 0) return upstream.slice(0, slash);
  }
  return names.includes("origin") ? "origin" : undefined;
}

export function primaryRemote(snapshot: WorkspaceSnapshot | null | undefined) {
  const names = snapshot?.remotes.map((remote) => remote.name) ?? [];
  return names.find((name) => name === "origin") ?? names[0];
}

export type PublishPrompt = {
  tabId: string;
  name: string;
  branch: string;
  remote: string;
};

export type WelcomeTab = { id: typeof WELCOME_TAB_ID; kind: "welcome" };
export type { VcsKind } from "@/types/git";
export type RepoTab = {
  id: string;
  kind: "repo";
  vcs: VcsKind;
  path: string;
  name: string;
  branch: string | null;
  isDetached: boolean;
};
export type AppTab = WelcomeTab | RepoTab;

export type ChangeSelection = Extract<Selection, { type: "change" }>;
export type HistorySelection = Extract<Selection, { type: "commit" }>;
export type StashSelection = {
  type: "stash";
  id: string;
  index: number;
  path?: string;
};

/** A request for the Files view to open a file; `nonce` makes repeats count. */
export type FileFocus = {
  path: string;
  mode: "browse" | "history";
  nonce: number;
};

export interface RepoSession {
  path: string;
  snapshot: WorkspaceSnapshot | null;
  commits: CommitSummary[];
  commitsLoaded: boolean;
  commitsHasMore: boolean;
  commitsLoading: boolean;
  commitsError?: string;
  historyRevs: string[];
  historyExpanded: string[] | null;
  view: View;
  changeSelection: ChangeSelection | null;
  historySelection: HistorySelection | null;
  /** Whitespace mode used when this tab last owned the diff panes. */
  diffWhitespace?: boolean;
  changeDiff: FileDiff | null;
  changeDiffError: string | null;
  historyDiff: FileDiff | null;
  historyDiffError: string | null;
  commitDetails: CommitDetails | null;
  comparison: RevisionComparison | null;
  stashSelection: StashSelection | null;
  stashDetails: StashDetails | null;
  stashDiff: FileDiff | null;
  stashDiffError: string | null;
  fileFocus: FileFocus | null;
  commitDraft: CommitDraft | null;
  commitEditor: CommitEditorState | null;
}

export function asVcs(value: string | null | undefined): VcsKind {
  return value === "perforce" ? "perforce" : "git";
}

export function repoTabId(path: string, vcs: VcsKind = "git"): string {
  return vcs === "perforce" ? `p4:${path}` : `repo:${path}`;
}

/** Comparison key only. Preserve the original path for tab IDs and native commands. */
export function repoTabKey(path: string, vcs?: string): string {
  return repoTabId(normalizeRepoPath(path), asVcs(vcs));
}

export function emptySession(
  path: string,
  historyRevs: string[] = [],
  historyExpanded: string[] | null = null,
): RepoSession {
  return {
    path,
    snapshot: null,
    commits: [],
    commitsLoaded: false,
    commitsHasMore: true,
    commitsLoading: false,
    historyRevs,
    historyExpanded,
    view: "changes",
    changeSelection: null,
    historySelection: null,
    changeDiff: null,
    changeDiffError: null,
    historyDiff: null,
    historyDiffError: null,
    commitDetails: null,
    comparison: null,
    stashSelection: null,
    stashDetails: null,
    stashDiff: null,
    stashDiffError: null,
    fileFocus: null,
    commitDraft: null,
    commitEditor: null,
  };
}

/** Retarget relative selections and drafts while invalidating in-flight history loads. */
export function relocatedSession(session: RepoSession, path: string, name: string): RepoSession {
  return { ...session, path, commitsLoading: false, commitsError: undefined,
    snapshot: session.snapshot ? { ...session.snapshot, repo: { ...session.snapshot.repo, path, name } } : null,
  };
}

type PathLists = Readonly<Record<string, string[]>>;
// Saved lists are immutable. Build the fallback index once per snapshot, and
// only when an exact path misses during restoration or a later update.
const pathKeys = new WeakMap<PathLists, Map<string, string>>();

function pathListKey(lists: PathLists, path: string) {
  if (Object.prototype.hasOwnProperty.call(lists, path)) return path;
  let index = pathKeys.get(lists);
  if (!index) {
    index = new Map();
    for (const key of Object.keys(lists)) {
      const normalized = normalizeRepoPath(key);
      if (!index.has(normalized)) index.set(normalized, key);
    }
    pathKeys.set(lists, index);
  }
  return index.get(normalizeRepoPath(path));
}

export function lookupPathList(lists: PathLists, path: string): string[] | null {
  const key = pathListKey(lists, path);
  return key === undefined ? null : lists[key] ?? [];
}

export function withPathList(lists: PathLists, path: string, values: string[]) {
  return { ...lists, [pathListKey(lists, path) ?? path]: values };
}

export function repoNameFromPath(path: string): string {
  const segments = pathSegments(path);
  return segments[segments.length - 1] || path;
}

export function tabFromPath(path: string, name?: string, vcs: VcsKind = "git"): RepoTab {
  return {
    id: repoTabId(path, vcs),
    kind: "repo",
    vcs,
    path,
    name: name || repoNameFromPath(path),
    branch: null,
    isDetached: false,
  };
}

/** Match aliases like findRepoTab while retaining the first path for native commands. */
export function restoreWorkspaceTabs(session: AppSession, recents: readonly RecentRepo[], opened: readonly AppTab[] = []) {
  const entries = session.openRepos?.length ? session.openRepos : session.openPaths.map(path => ({ path, vcs: "git" }));
  const names = new Map<string, string>();
  for (const recent of recents) {
    const key = repoTabKey(recent.path, recent.vcs);
    if (!names.has(key)) names.set(key, recent.name);
  }
  const open = new Map<string, RepoTab>();
  for (const entry of entries) {
    const vcs = asVcs(entry.vcs);
    const key = repoTabKey(entry.path, vcs);
    if (!open.has(key)) open.set(key, tabFromPath(entry.path, names.get(key), vcs));
  }
  // A tab opened during startup already has a live ID and possibly a snapshot.
  for (const tab of opened) {
    if (tab.kind === "repo") open.set(repoTabKey(tab.path, tab.vcs), tab);
  }
  const tabs = Array.from(open.values());
  if (session.active === WELCOME_TAB_ID || !tabs.length) return { tabs, activeId: WELCOME_TAB_ID };

  // Sessions predating Perforce stored the Git path without a tab prefix.
  const path = session.active.replace(/^(?:repo|p4):/, "");
  const activeKey = repoTabKey(path, session.active.startsWith("p4:") ? "perforce" : "git");
  return { tabs, activeId: (open.get(activeKey) ?? tabs[0]).id };
}

export function tabFromSnapshot(snapshot: WorkspaceSnapshot): RepoTab {
  return {
    id: repoTabId(snapshot.repo.path, "git"),
    kind: "repo",
    vcs: "git",
    path: snapshot.repo.path,
    name: snapshot.repo.name,
    branch: snapshot.repo.currentBranch,
    isDetached: snapshot.repo.isDetached,
  };
}

export function findRepoTab(tabs: AppTab[], path: string, vcs?: VcsKind): RepoTab | undefined {
  return tabs.find(
    (tab): tab is RepoTab =>
      tab.kind === "repo" && sameRepoPath(tab.path, path) && (vcs === undefined || tab.vcs === vcs),
  );
}

/** Adds a repository tab. The welcome page is not a tab, so any welcome entry is dropped. */
export function placeOpenedRepoTab(tabs: AppTab[], tab: RepoTab): AppTab[] {
  const repos = tabs.filter((item): item is RepoTab => item.kind === "repo");
  if (repos.some((item) => item.id === tab.id)) {
    return repos.length === tabs.length ? tabs : repos;
  }
  return [...repos, tab];
}

export function reorderAppTabs(
  tabs: AppTab[],
  fromId: string,
  toId: string,
  place: "before" | "after",
): AppTab[] {
  const from = tabs.findIndex((tab) => tab.id === fromId);
  if (from < 0) return tabs;
  const next = [...tabs];
  const [item] = next.splice(from, 1);
  let insert = next.findIndex((tab) => tab.id === toId);
  if (insert < 0) return tabs;
  if (place === "after") insert += 1;
  next.splice(insert, 0, item);
  const unchanged =
    next.length === tabs.length && next.every((tab, index) => tab.id === tabs[index].id);
  return unchanged ? tabs : next;
}
