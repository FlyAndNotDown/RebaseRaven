import { expect, it } from "vitest";
import { changeStarts, lineEndingPreview } from "./diff-preview";
import { p4ComparisonDiff } from "./p4-comparison";

function compare(before: string, after: string) {
  return p4ComparisonDiff({ kind: "text", path: "cache.ts", before, after });
}

it("isolates real edits and keeps their line numbers after a conversion and insertion", () => {
  const source = compare("start\r\nold\r\nend\r\n", "extra\nstart\nnew\nend\n");
  const preview = lineEndingPreview({ ...source, fingerprint: "original" })!;
  expect(preview.direction).toBe("CRLF → LF");
  expect(preview.diff.fingerprint).toBeUndefined();
  expect(preview.diff.lines.slice(1).map(({ kind, content, oldLineno, newLineno }) =>
    [kind, content, oldLineno, newLineno])).toEqual([
    ["add", "extra", null, 1], ["context", "start", 1, 2], ["delete", "old", 2, null],
    ["add", "new", null, 3], ["context", "end", 3, 4],
  ]);
  expect(changeStarts(preview.diff.lines)).toEqual([1, 3]);
  expect(changeStarts(source.lines)).toEqual([1]);
});

it("drops empty hunks, honors direction and leaves incomplete previews alone", () => {
  const source = compare("a\nb\n", "a\r\nb\r\n");
  const preview = lineEndingPreview(source)!;
  expect(preview.direction).toBe("LF → CRLF");
  expect(preview.diff.lines).toEqual([]);
  expect(lineEndingPreview({ ...source, truncated: true })).toBeNull();
  expect(lineEndingPreview(compare("a\r\n", "a"))).toBeNull();
  expect(lineEndingPreview(compare("a\r\n", " a\n"))).toBeNull();
  expect(lineEndingPreview(compare("a\r\nb\n", "a\nb\r\n"))?.direction).toBe("CRLF ↔ LF");
});

it.each([0, 1])("keeps 65 real edits in a 1,000-line conversion with %i insertions", inserted => {
  const old = Array.from({ length: 1000 }, (_, i) => "line " + i);
  const after = old.map((text, i) => i % 15 === 0 && i < 975 ? " " + text : text);
  if (inserted) after.splice(481, 0, "inserted");
  const source = compare(old.join("\r\n") + "\r\n", after.join("\n") + "\n");
  const preview = lineEndingPreview(source)!;
  expect(preview.direction).toBe("CRLF → LF");
  const lines = preview.diff.lines;
  expect(lines.filter(line => line.kind === "delete")).toHaveLength(65);
  expect(lines.filter(line => line.kind === "add")).toHaveLength(65 + inserted);
  expect(lines.filter(line => line.kind === "delete" || line.kind === "context").map(line => line.content)).toEqual(old);
  expect(lines.filter(line => line.kind === "add" || line.kind === "context").map(line => line.content)).toEqual(after);
  expect(lines.at(-1)).toMatchObject({ oldLineno: 1000, newLineno: 1000 + inserted });
});
