import { describe, expect, it } from "vitest";
import { p4ComparisonDiff } from "@/lib/p4-comparison";

describe("P4 workspace comparison", () => {
  it("preserves comparison direction and correct line numbers", () => {
    const diff = p4ComparisonDiff({ kind: "text", path: "//depot/file.txt", before: "shared\nold\n", after: "shared\nnew\n" });
    expect(diff.lines).toContainEqual({ kind: "delete", content: "old", oldLineno: 2, newLineno: null });
    expect(diff.lines).toContainEqual({ kind: "add", content: "new", oldLineno: null, newLineno: 2 });
    expect(p4ComparisonDiff({ kind: "text", path: diff.path, before: "new\n", after: "old\n" }).lines.some((line) => line.kind === "delete" && line.content === "new")).toBe(true);
  });
  it("does not report identical files as changed and preserves missing-newline metadata", () => {
    expect(p4ComparisonDiff({ kind: "text", path: "file", before: "same", after: "same" }).lines).toEqual([]);
    expect(p4ComparisonDiff({ kind: "text", path: "file", before: "same", after: "same\n" }).lines.some((line) => line.kind === "meta")).toBe(true);
  });
  it("bounds rendered output for large edits", () => {
    const result = p4ComparisonDiff({ kind: "text", path: "file", before: "", after: "added\n".repeat(6000) });
    expect(result.truncated).toBe(true); expect(result.lines.length).toBeLessThanOrEqual(4000);
  });
  it("ignores whitespace edits without hiding content edits or changing line numbers", () => {
    const result = {kind:"text" as const, path:"file", before:"const x = 1;\r\nold\r\n", after:"  const x=1;\nnew\n"};
    const filtered = p4ComparisonDiff(result, { whitespace: "all", fullContext: false });
    expect(filtered.lines.filter(line => line.kind === "delete").map(line => line.content)).toEqual(["old\r"]);
    expect(filtered.lines).toContainEqual({kind:"add",content:"new",oldLineno:null,newLineno:2});
    expect(p4ComparisonDiff({...result, after:"const x=1;\nold\n"}, { whitespace: "all", fullContext: false }).lines).toEqual([]);
    expect(p4ComparisonDiff({kind:"text",path:"file",before:"x\n",after:"x\n\n"}, { whitespace: "all", fullContext: false }).lines.some(line => line.kind === "add")).toBe(true);
  });
  it("shows unchanged lines between distant edits only in full-context mode", () => {
    const middle = Array.from({ length: 50 }, (_, n) => `line ${n}\n`).join("");
    const result = { kind: "text" as const, path: "file", before: `a\n${middle}z\n`, after: `A\n${middle}Z\n` };
    const hunks = (fullContext: boolean) => p4ComparisonDiff(result, { whitespace: "none", fullContext }).lines.filter(line => line.kind === "hunk");
    expect(hunks(false)).toHaveLength(2);
    const full = p4ComparisonDiff(result, { whitespace: "none", fullContext: true });
    expect(full.lines.filter(line => line.kind === "hunk")).toHaveLength(1);
    expect(full.lines.filter(line => line.kind === "context")).toHaveLength(50);
  });
  it("ignores only line-ending edits in end-of-line mode", () => {
    const result = {kind:"text" as const, path:"file", before:"a\r\nb  \r\n", after:"a\nb\n"};
    expect(p4ComparisonDiff(result, { whitespace: "eol", fullContext: false }).lines.filter(line => line.kind === "delete").map(line => line.content)).toEqual(["b  \r"]);
    expect(p4ComparisonDiff({...result, before:"a\r\nb\r\n"}, { whitespace: "eol", fullContext: false }).lines).toEqual([]);
    expect(p4ComparisonDiff(result, { whitespace: "none", fullContext: false }).lines.filter(line => line.kind === "delete")).toHaveLength(2);
  });
});
