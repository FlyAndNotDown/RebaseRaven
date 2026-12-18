import { describe, expect, it } from "vitest";
import { highlightDiff, highlightText } from "./highlight";

const classesOf = (ranges: { cls: string }[] | undefined) => (ranges ?? []).map((range) => range.cls);

describe("INI highlighting", () => {
  it("colors sections, comments and long assignments without splitting embedded equals signs", () => {
    const value = `(Title="Sample",Notes="${"x".repeat(5000)}")`;
    const lines = ["\uFEFF[Library.Catalog]", "  ; comment", " # note", `  +Books =  ${value}  \r`, "Empty=", "=======", "Order=Title"];
    const ranges = highlightText(lines, "ini")!;
    expect(ranges.map((row, i) => row.map(({ start, end, cls }) => [cls, lines[i].slice(start, end)]))).toEqual([
      [["tag", "Library.Catalog"]],
      [["comment", "; comment"]],
      [["comment", "# note"]],
      [["property", "+Books"], ["string", value]],
      [["property", "Empty"]],
      [],
      [["property", "Order"], ["string", "Title"]],
    ]);
  });

  it("keeps both sides of a large configuration diff colored and skips hunk headers", () => {
    const ranges = highlightDiff([
      { kind: "hunk", text: "@@ -1 +1 @@ Key=Value" },
      { kind: "delete", text: "Data=" + "a".repeat(250_000) },
      { kind: "add", text: "Data=" + "b".repeat(250_000) },
      { kind: "context", text: "[Library]" },
    ], "ini");
    expect(ranges?.map(classesOf)).toEqual([[], ["property", "string"], ["property", "string"], ["tag"]]);
  });
});

describe("highlightDiff", () => {
  it("keeps a comment that spans context lines colored", () => {
    const ranges = highlightDiff(
      [
        { kind: "hunk", text: "@@ -1,3 +1,3 @@" },
        { kind: "context", text: "/* starts here" },
        { kind: "context", text: "   ends here */" },
        { kind: "delete", text: "let a = 1;" },
        { kind: "add", text: "const a = 2;" },
      ],
      "typescript",
    );
    expect(ranges).not.toBeNull();
    expect(classesOf(ranges?.[2])).toEqual(["comment"]);
    expect(classesOf(ranges?.[3])).toContain("keyword");
    expect(classesOf(ranges?.[4])).toContain("number");
    expect(ranges?.[0]).toEqual([]);
  });

  it("gives up on unknown languages and very long lines", () => {
    expect(highlightDiff([{ kind: "add", text: "x" }], "nope")).toBeNull();
    expect(highlightDiff([{ kind: "add", text: "x".repeat(5000) }], "typescript")).toBeNull();
  });
});

describe("highlightText", () => {
  it("colors a file as one block, including a comment that spans lines", () => {
    const ranges = highlightText(["/* starts", "ends */", "const n = 1;"], "typescript");
    expect(ranges).not.toBeNull();
    expect(classesOf(ranges?.[0])).toEqual(["comment"]);
    expect(classesOf(ranges?.[1])).toEqual(["comment"]);
    expect(classesOf(ranges?.[2])).toContain("keyword");
    expect(classesOf(ranges?.[2])).toContain("number");
  });

  it("gives up on unknown languages and very long lines", () => {
    expect(highlightText(["x"], "nope")).toBeNull();
    expect(highlightText(["x".repeat(5000)], "cpp")).toBeNull();
  });
});

it.each([
  ["ignore", "# generated files"], ["bash", "export MODE=production"],
  ["php", "<?php echo 42;"], ["dart", "class App {}"],
  ["scala", "val count = 42"], ["diff", "+ added line"],
  ["markdown", "# Heading"], ["yaml", "enabled: true"],
])("supports the %s grammar with ranges that preserve the original text", (language, text) => {
  const ranges = highlightText([text], language);
  expect(ranges?.[0].length).toBeGreaterThan(0);
  for (const range of ranges?.[0] ?? []) {
    expect(range.start).toBeGreaterThanOrEqual(0);
    expect(range.end).toBeLessThanOrEqual(text.length);
  }
});
