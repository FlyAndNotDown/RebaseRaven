import type { WorkspaceSnapshot } from "@/types/git";

export function snapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    repo: {
      path: "E:\\repo",
      name: "repo",
      currentBranch: "main",
      headId: "a1",
      isDetached: false,
      ahead: 0,
      behind: 0,
      upstream: "origin/main",
      rebase: null,
      operation: null,
    },
    status: { staged: [], unstaged: [] },
    branches: { current: "main", isDetached: false, local: [], remote: [], tags: [] },
    remotes: [],
    stashes: [],
    headCommit: null,
    ...overrides,
  };
}
