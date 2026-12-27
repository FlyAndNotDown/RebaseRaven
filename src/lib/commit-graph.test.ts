import { describe, expect, it } from "vitest";
import { layoutCommitGraph, updateCommitGraph } from "./commit-graph";

function assert(condition: boolean, message: string) {
  expect(condition, message).toBe(true);
}

function ids(...values: string[]) {
  return values;
}

function linear() {
  const rows = layoutCommitGraph([
    { id: "c", parents: ["b"] },
    { id: "b", parents: ["a"] },
    { id: "a", parents: [] },
  ]);
  assert(rows.every((row) => row.lane === 0), "linear history stays on lane 0");
  assert(rows.every((row) => row.merges.length === 0), "linear history has no merges");
  assert(rows[0].lines.some((line) => line.from === 0 && line.to === 0 && line.color === 0), "first parent continues on lane 0");
}

function mergeKeepsMainOnLeft() {
  // HEAD is the merge. Feature commits are newer than the mainline parent,
  // so they appear before the first-parent commit in date order.
  const rows = layoutCommitGraph([
    { id: "M", parents: ids("B", "F") },
    { id: "F", parents: ids("A") },
    { id: "B", parents: ids("A") },
    { id: "A", parents: [] },
  ]);

  assert(rows[0].lane === 0, "merge commit stays on the first-parent lane");
  assert(
    rows[0].lines.some((line) => line.from === 0 && line.to === 0 && line.color === 0),
    "first parent of the merge continues on lane 0",
  );
  assert(
    rows[0].lines.some((line) => line.from === 0 && line.to === 1 && line.color === 1),
    "second parent opens a new lane in that lane's color",
  );
  assert(rows[1].lane === 1, "feature tip occupies the side lane");
  assert(rows[2].lane === 0, "first-parent commit stays on lane 0");
  assert(
    !rows[2].lines.some((line) => line.from !== line.to),
    "first-parent commit must not steal the feature lane early",
  );
  assert(rows[3].lane === 0, "merge base sits on the leftmost reserved lane");
  assert(
    rows[3].merges.some((line) => line.from === 1 && line.to === 0 && line.color === 1),
    "side branch joins at the merge base in the side-branch color",
  );
}

function laterSideChildDoesNotStealMerge() {
  const rows = layoutCommitGraph([
    { id: "H", parents: ids("M") },
    { id: "S", parents: ids("M") },
    { id: "M", parents: ids("A") },
    { id: "A", parents: [] },
  ]);

  assert(rows[0].lane === 0, "HEAD stays on lane 0");
  assert(rows[1].lane === 1, "side child gets its own lane");
  assert(rows[2].lane === 0, "shared parent stays on the leftmost (main) lane");
  assert(
    rows[2].merges.some((line) => line.from === 1 && line.to === 0 && line.color === 1),
    "side child joins at the shared parent instead of pulling it onto the side lane",
  );
}

function mergeLineKeepsBranchColor() {
  const rows = layoutCommitGraph([
    { id: "H", parents: ids("M") },
    { id: "S", parents: ids("M") },
    { id: "Y", parents: ids("M") },
    { id: "M", parents: ids("A") },
    { id: "A", parents: [] },
  ]);

  assert(rows[3].lane === 0, "shared parent stays on main");
  const colors = rows[3].merges.map((line) => line.color).sort();
  assert(colors.join(",") === "1,2", "each joining branch keeps its own lane color");
}

function sideTipInterleavesByDate() {
  // Date order can place another branch's tip between two commits on main.
  const rows = layoutCommitGraph([
    { id: "D", parents: ids("C") },
    { id: "S", parents: ids("A") },
    { id: "C", parents: ids("B") },
    { id: "B", parents: ids("A") },
    { id: "A", parents: [] },
  ]);

  assert(rows[0].lane === 0, "main tip stays on lane 0");
  assert(rows[1].lane === 1, "side tip dated between main commits opens its own lane");
  assert(rows[2].lane === 0, "older main commit stays on lane 0");
  assert(
    rows[2].lines.some((line) => line.from === 0 && line.to === 0),
    "main rail continues through the interleaved side commit",
  );
  assert(rows[4].lane === 0, "shared ancestor stays on the main lane");
  assert(
    rows[4].merges.some((line) => line.from === 1 && line.to === 0),
    "side rail joins at the shared ancestor",
  );
}

describe("layoutCommitGraph", () => {
  it("keeps linear history on one lane", linear);
  it("keeps the mainline on the left through a merge", mergeKeepsMainOnLeft);
  it("does not let a later side child steal the merge", laterSideChildDoesNotStealMerge);
  it("keeps each joining branch's color", mergeLineKeepsBranchColor);
  it("interleaves a side tip by date", sideTipInterleavesByDate);
});

it("continues merge lanes over pages and invalidates replaced prefixes", () => {
  const commits = [
    { id: "merge", parents: ["left", "right"] },
    { id: "right", parents: ["base"] },
    { id: "left", parents: ["base"] },
    { id: "base", parents: [] },
  ];
  const first = updateCommitGraph(commits.slice(0, 2));
  const full = updateCommitGraph(commits, first);
  expect(full.rows).toEqual(layoutCommitGraph(commits));
  expect(full.rows[1]).toBe(first.rows[1]);
  expect(first.rows).toHaveLength(2);
  expect(updateCommitGraph(first.commits, first)).toBe(first);
  expect(updateCommitGraph([...first.commits], first).rows).toBe(first.rows);
  const changed = [commits[0], commits[2], commits[1], commits[3]];
  expect(updateCommitGraph(changed, full).rows).toEqual(layoutCommitGraph(changed));
  expect(updateCommitGraph(first.commits, full).rows).toEqual(first.rows);
});

it("keeps a linear prefix immutable and stops at an already visited parent", () => {
  const first = { id: "a", parents: ["b"] };
  const page = updateCommitGraph([first]);
  const next = updateCommitGraph([first, { id: "b", parents: ["c"] }, { id: "c", parents: ["a"] }], page);
  expect(next.rows.map(row => row.lines.length)).toEqual([1, 1, 0]);
  expect(page.lanes).toEqual(["b"]);
  const fork = updateCommitGraph([first, { id: "b", parents: ["c"] }], page);
  expect(fork.rows[1].lines).toEqual(next.rows[1].lines);
});

it("keeps pass-throughs and lane colors across uneven pages of interleaved branches", () => {
  const width = 12;
  const commits = Array.from({ length: 120 }, (_, index) => ({
    id: String(index),
    parents: index + width < 120 ? [String(index + width)] : [],
  }));
  const expected = layoutCommitGraph(commits);
  let page = updateCommitGraph(commits.slice(0, 3));
  for (const end of [11, 12, 37, 83, 119, 120]) {
    const before = page;
    page = updateCommitGraph(commits.slice(0, end), before);
    expect(page.rows).toEqual(expected.slice(0, end));
    expect(before.rows).toEqual(expected.slice(0, before.commits.length));
  }
  const middle = page.rows[63];
  expect(middle.lane).toBe(3);
  expect(middle.lines).toHaveLength(width);
  for (const line of middle.lines) {
    expect(line.to).toBe(line.from);
    expect(line.color).toBe(line.from);
  }
});

it("recognizes earlier parents across many small pages without mutating the cached prefix", () => {
  const commits = Array.from({ length: 35 }, (_, i) => ({
    id: String(i), parents: i === 34 ? ["0", "17", "32"] : [String(i + 1)],
  }));
  let layout = updateCommitGraph(commits.slice(0, 2));
  for (let end = 4; end <= 34; end += 2) {
    const previous = layout;
    layout = updateCommitGraph(commits.slice(0, end), previous);
    expect(layout.rows[end - 3]).toBe(previous.rows[end - 3]);
    expect(previous.rows).toHaveLength(end - 2);
  }
  const full = updateCommitGraph(commits, layout);
  expect(full.rows).toEqual(layoutCommitGraph(commits));
  expect(full.rows.at(-1)?.lines).toEqual([]);
});
