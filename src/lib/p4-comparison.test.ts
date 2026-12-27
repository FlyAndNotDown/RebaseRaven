import { describe, expect, it } from "vitest";
import { p4ComparisonDiff } from "@/lib/p4-comparison";

describe("P4 workspace comparison", () => {
  it("preserves comparison direction and correct line numbers", () => {
    const diff = p4ComparisonDiff({ kind: "text", path: "//depot/file.txt", before: "shared\nold\n", after: "shared\nnew\n" });
    expect(diff.lines).toContainEqual({ kind: "delete", crlf: false, content: "old", oldLineno: 2, newLineno: null });
    expect(diff.lines).toContainEqual({ kind: "add", crlf: false, content: "new", oldLineno: null, newLineno: 2 });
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
  it("does not append a hunk header past the preview limit", () => {
    const before = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join("");
    const after = "added\n".repeat(3996) + before + "final\n";
    const result = p4ComparisonDiff({ kind: "text", path: "file", before, after });
    expect(result.truncated).toBe(true);
    expect(result.lines).toHaveLength(4000);
    expect(result.lines.at(-1)?.kind).toBe("context");
  });

  it.each([["\r\n", "\n"], ["\n", "\r\n"]])("bounds whole-file conversions from %j to %j", (from, to) => {
    const before = ("old" + from).repeat(3000);
    const after = ("new" + to).repeat(5000);
    const result = p4ComparisonDiff({ kind: "text", path: "file", before, after });
    expect(result.truncated).toBe(true);
    expect(result.lines).toHaveLength(4000);
    expect(result.lines[0].content).toBe("@@ -1,3000 +1,5000 @@");
    expect(result.lines[3000]).toEqual({ kind: "delete", content: "old", oldLineno: 3000, newLineno: null, crlf: from === "\r\n" });
    expect(result.lines.at(-1)).toEqual({ kind: "add", content: "new", oldLineno: null, newLineno: 999, crlf: to === "\r\n" });
  });

  it("retains matching context for mixed endings and unterminated final lines", () => {
    const compare = (before: string, after: string) => p4ComparisonDiff({ kind: "text", path: "f", before, after });
    for (const mixed of [compare("a\r\nb\nc\r\n", "a\nb\nc\n"), compare("a\nb\nc\n", "a\r\nb\nc\r\n")]) {
      expect(mixed.lines).toContainEqual({ kind: "context", content: "b", oldLineno: 2, newLineno: 2 });
    }
    const missing = compare("a\r\nb", "a\nb");
    expect(missing.lines.at(-1)?.kind).toBe("meta");
    expect(missing.lines.at(-2)?.kind).toBe("context");
  });

  it("ignores whitespace edits without hiding content edits or changing line numbers", () => {
    const result = {kind:"text" as const, path:"file", before:"const x = 1;\r\nold\r\n", after:"  const x=1;\nnew\n"};
    const filtered = p4ComparisonDiff(result, true);
    expect(filtered.lines.filter(line => line.kind === "delete").map(line => line.content)).toEqual(["old\r"]);
    expect(filtered.lines).toContainEqual({kind:"add",content:"new",oldLineno:null,newLineno:2});
    expect(p4ComparisonDiff({...result, after:"const x=1;\nold\n"}, true).lines).toEqual([]);
    expect(p4ComparisonDiff({kind:"text",path:"file",before:"x\n",after:"x\n\n"}, true).lines.some(line => line.kind === "add")).toBe(true);
  });
});
