import { describe, expect, it } from "vitest";
import { splitRows } from "@/lib/diff-select";
import { blockAtScroll, blockRows, changeBlocks, jumpTop, stepBlock } from "@/lib/diff-nav";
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

  it("picks the block at the reading line when the user scrolled", () => {
    const tops = [100, 400, 700];
    expect(blockAtScroll(tops, 0, 60)).toBe(-1);
    expect(blockAtScroll(tops, 50, 60)).toBe(0);
    expect(blockAtScroll(tops, 350, 60)).toBe(1);
    expect(blockAtScroll(tops, 1000, 60)).toBe(2);
  });

  it("clamps a jump to the scroll range", () => {
    expect(jumpTop(500, 60, 1000)).toBe(440);
    expect(jumpTop(30, 60, 1000)).toBe(0);
    expect(jumpTop(900, 60, 600)).toBe(600);
  });

  it("cuts jumps to changes in the last screen short, yet each still has its own step", () => {
    const tops = [400, 440, 480];
    expect(tops.map((top) => jumpTop(top, 60, 380))).toEqual([340, 380, 380]);
    expect(stepBlock(0, 1, tops.length)).toBe(1);
    expect(stepBlock(1, 1, tops.length)).toBe(2);
    expect(stepBlock(2, 1, tops.length)).toBeNull();
    expect(stepBlock(2, -1, tops.length)).toBe(1);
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
