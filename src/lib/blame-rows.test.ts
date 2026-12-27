import { afterEach, describe, expect, it, vi } from "vitest";
import type { BlameHunk } from "@/types/git";
import { blameRows } from "./blame-rows";
import { formatAbsoluteTime, formatBlameWhen } from "./format";

const time = 1_600_000_000;
const commit: BlameHunk = {
  start: 2, count: 3, author: "Lee", commitId: "1234567890", time, path: "old.txt",
};
const lines = Array.from({ length: 14 }, (_, index) => `Line ${index}`);
const hunks = [
  commit,
  { ...commit, start: 5, count: 1, commitId: "abcdef", author: "Sam" },
  { ...commit, start: 9 },
];

afterEach(() => vi.useRealTimers());

describe("blame rows", () => {
  it("keeps labels at real boundaries when a window opens inside a run", () => {
    const rows = blameRows(lines, hunks, false, 0, lines.length);
    expect(rows.filter(row => row.label).map(row => row.text)).toEqual([
      "Line 0", "Line 2", "Line 5", "Line 6", "Line 9", "Line 12",
    ]);
    expect(rows.filter(row => row.dirty).map(row => row.block)).toEqual([0, 0, 6, 6, 6, 12, 12]);
    expect(rows[3].hunk).toBe(commit);
    expect(rows[3].tip).toBe(`Lee\n${formatAbsoluteTime(time)}\n1234567`);
    expect(rows[2].when).toBe(formatBlameWhen(time));
    for (let start = 0; start < lines.length; start++) {
      const end = Math.min(lines.length, start + 5);
      expect(blameRows(lines, hunks, false, start, end)).toEqual(rows.slice(start, end));
    }
  });

  it("distinguishes pending or unavailable blame from a file with no committed lines", () => {
    for (const loading of [true, false]) {
      expect(blameRows(lines, null, loading, 0, 1)[0]).toMatchObject({
        hunk: null, dirty: false, label: false, heat: 0, tip: undefined,
      });
    }
    expect(blameRows(lines, [], false, 0, 1)[0]).toMatchObject({ dirty: true, label: true });
    expect(blameRows(lines, [], false, 5, 6)[0]).toMatchObject({ dirty: true, label: false, block: 0 });
    expect(blameRows([], [], false, 0, 0)).toEqual([]);
  });

  it("keeps the age scale for runs that start outside the viewport", () => {
    vi.useFakeTimers();
    for (const [days, heat] of [[-1, 1], [14, 1], [15, 0.78], [91, 0.55], [366, 0.4], [1461, 0.32]]) {
      vi.setSystemTime(time * 1000 + days * 86_400_000);
      expect(blameRows(lines, hunks, false, 3, 4)[0].heat).toBe(heat);
    }
  });
});
