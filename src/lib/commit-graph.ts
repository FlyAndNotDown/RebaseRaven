export interface GraphLine {
  readonly from: number;
  readonly to: number;
  readonly color: number;
}

export interface GraphRow {
  readonly lane: number;
  readonly laneCount: number;
  readonly lines: readonly GraphLine[];
  readonly merges: readonly GraphLine[];
}

const linearRow: GraphRow = Object.freeze({
  lane: 0,
  laneCount: 1,
  lines: Object.freeze([Object.freeze({ from: 0, to: 0, color: 0 })]),
  merges: Object.freeze([]),
});

interface GraphCommit { id: string; parents: string[] }

interface GraphLayout {
  commits: GraphCommit[];
  rows: GraphRow[];
  lanes: (string | null)[];
  seen: ReadonlySet<string>[];
}

export function layoutCommitGraph(commits: GraphCommit[]): GraphRow[] {
  return updateCommitGraph(commits).rows;
}

function hasPrefix(commits: GraphCommit[], previous: GraphCommit[]) {
  if (previous.length > commits.length) return false;
  for (let index = 0; index < previous.length; index++) {
    if (previous[index] !== commits[index]) return false;
  }
  return true;
}

// Commits must be newest-first and already constrained so every parent appears
// after its children (`git log --date-order`). A parent that showed up
// earlier is ignored, because a line back up the list would cross the date order.
export function updateCommitGraph(commits: GraphCommit[], previous?: GraphLayout): GraphLayout {
  // Pagination preserves object identity. Replacements, reorders and shorter
  // histories must start fresh. Never mutate a prior render's frontier.
  if (previous?.commits === commits) return previous;
  const prefix = previous && hasPrefix(commits, previous.commits) ? previous : undefined;
  if (prefix?.commits.length === commits.length) return { ...prefix, commits };
  const rows: GraphRow[] = [];
  let lanes = prefix?.lanes.slice() ?? [];
  const seen = prefix?.seen.slice() ?? [];
  const added = new Set<string>();
  // Every pass-through in the same lane has identical geometry. Keep this
  // cache local to the new page so previous layouts stay immutable.
  const straight: GraphLine[] = [linearRow.lines[0]];
  function straightLine(lane: number) {
    return straight[lane] ??= Object.freeze({ from: lane, to: lane, color: lane });
  }
  function visited(id: string) {
    if (added.has(id)) return true;
    for (const chunk of seen) if (chunk.has(id)) return true;
    return false;
  }

  for (let i = prefix?.rows.length ?? 0; i < commits.length; i++) {
    const commit = commits[i];
    // A linear continuation has neither pass-through lanes nor merge edges.
    if ((lanes.length === 0 || (lanes.length === 1 && lanes[0] === commit.id)) &&
        commit.parents.length === 1 && !visited(commit.parents[0])) {
      lanes[0] = commit.parents[0];
      rows.push(linearRow);
      added.add(commit.id);
      continue;
    }
    const reserved: number[] = [];
    for (let index = 0; index < lanes.length; index += 1) {
      if (lanes[index] === commit.id) reserved.push(index);
    }

    let lane: number;
    if (reserved.length === 0) {
      lane = firstEmpty(lanes);
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(commit.id);
      } else {
        lanes[lane] = commit.id;
      }
      reserved.push(lane);
    } else {
      lane = reserved[0];
    }

    // The single active lane has no pass-through edges. Reuse its buffer
    // for linear stretches without touching the preceding page's frontier.
    const width = lanes.length;
    const next = width === 1 ? lanes : lanes.slice();
    for (const index of reserved) next[index] = null;

    const lines: GraphLine[] = [];
    const merges: GraphLine[] = [];
    for (const index of reserved) {
      if (index !== lane) {
        merges.push({ from: index, to: lane, color: index });
      }
    }

    let reuse = 1;

    commit.parents.forEach((parent, parentIndex) => {
      if (visited(parent)) return;
      if (parentIndex === 0) {
        next[lane] = parent;
        lines.push(straightLine(lane));
        return;
      }

      const existing = next.indexOf(parent);
      if (existing !== -1) {
        lines.push({ from: lane, to: existing, color: existing });
        return;
      }

      const reused = reserved[reuse++];
      if (reused !== undefined) {
        next[reused] = parent;
        lines.push({ from: lane, to: reused, color: reused });
        return;
      }

      let target = firstEmpty(next);
      if (target === -1) {
        target = next.length;
        next.push(parent);
      } else {
        next[target] = parent;
      }
      lines.push({ from: lane, to: target, color: target });
    });

    if (next !== lanes) lanes.forEach((id, index) => {
      if (!id || id === commit.id) return;
      if (next[index] === id) {
        lines.push(straightLine(index));
      }
    });

    while (next.length > 0 && next[next.length - 1] === null) next.pop();

    rows.push({
      lane,
      laneCount: Math.max(width, next.length, 1),
      lines,
      merges,
    });
    lanes = next;
    added.add(commit.id);
  }

  // Share earlier sets across renders. With fixed-size pages, merging equal
  // chunks keeps logarithmically many lookups without copying all IDs per page.
  while (seen.length && seen[seen.length - 1].size <= added.size) {
    for (const id of seen.pop()!) added.add(id);
  }
  if (added.size) seen.push(added);
  return { commits, rows: prefix ? prefix.rows.concat(rows) : rows, lanes, seen };
}

function firstEmpty(lanes: (string | null)[]): number {
  return lanes.findIndex((id) => id === null);
}

const GRAPH_LANE_COLORS = 12;

export function laneColor(lane: number): string {
  return `var(--graph-${(lane % GRAPH_LANE_COLORS) + 1})`;
}

export function graphWidth(laneCount: number, gap = 12): number {
  return Math.max(1, laneCount) * gap;
}
