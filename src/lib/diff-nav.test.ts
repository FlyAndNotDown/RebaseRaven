import { describe, expect, it } from "vitest";
import { splitRows } from "@/lib/diff-select";
import { blockRows, changeBlocks, currentBlock, stepBlock } from "@/lib/diff-nav";
import type { DiffLine } from "@/types/git";

const line = (kind: string): DiffLine => ({ kind, content: kind, oldLineno: null, newLineno: null });
const lines = ["hunk", "context", "delete", "add", "add", "context", "context", "add", "context", "delete"].map(line);

describe("diff navigation", () => {
  it("finds the first line of each run of changes", () => {
    expect(changeBlocks(lines)).toEqual([2, 7, 9]);
    expect(changeBlocks([line("context")])).toEqual([]);
  });

  it("maps blocks to rows of a side-by-side view", () => {
    const pairs = splitRows(lines);
    const rows = blockRows(changeBlocks(lines), pairs);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBeLessThan(rows[1]);
    expect(rows[1]).toBeLessThan(rows[2]);
    expect(blockRows([2, 7], null)).toEqual([2, 7]);
  });

  it("picks the block at the reading line, or the last visible one at the end", () => {
    const tops = [100, 400, 700];
    const view = (scrollTop: number, atEnd = false) => ({ scrollTop, height: 300, atEnd });
    expect(currentBlock(tops, view(0), 60, 20)).toBe(-1);
    expect(currentBlock(tops, view(50), 60, 20)).toBe(0);
    expect(currentBlock(tops, view(350), 60, 20)).toBe(1);
    expect(currentBlock(tops, view(450, false), 60, 20)).toBe(1);
    expect(currentBlock(tops, view(450, true), 60, 20)).toBe(2);
  });

  it("steps one block and stops at the ends", () => {
    expect(stepBlock(-1, 1, 3)).toBe(0);
    expect(stepBlock(-1, -1, 3)).toBeNull();
    expect(stepBlock(0, -1, 3)).toBeNull();
    expect(stepBlock(1, -1, 3)).toBe(0);
    expect(stepBlock(1, 1, 3)).toBe(2);
    expect(stepBlock(2, 1, 3)).toBeNull();
    expect(stepBlock(-1, 1, 0)).toBeNull();
  });
});
