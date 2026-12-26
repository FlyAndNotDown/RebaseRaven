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
  it("colors context on the new side and keeps deletions on the old side across consecutive hunks", () => {
    const rows = [
      { kind: "hunk", text: "@@ -1,2 +1,3 @@" },
      { kind: "context", text: "const keep = 1;" },
      { kind: "add", text: "/* note" },
      { kind: "context", text: "const hidden = 2; */" },
      { kind: "hunk", text: "@@ -8,2 +9,2 @@" },
      { kind: "delete", text: "/* old" },
      { kind: "add", text: "const fresh = 3;" },
      { kind: "context", text: "const visible = 4;" },
      { kind: "delete", text: "end */" },
    ];
    const ranges = highlightDiff(rows, "typescript")!;
    expect(ranges.map(classesOf)).toEqual([
      [], expect.arrayContaining(["keyword"]), ["comment"], ["comment"], [],
      ["comment"], expect.arrayContaining(["keyword"]), expect.arrayContaining(["keyword"]), ["comment"],
    ]);
  });

  it("isolates oversized changes without interrupting the opposite side or the next hunk", () => {
    const ranges = highlightDiff([
      { kind: "context", text: "/* start" },
      { kind: "add", text: "x".repeat(5000) },
      { kind: "delete", text: "end */" },
      { kind: "add", text: "const added = 1;" },
      { kind: "hunk", text: "@@ -8 +8 @@" },
      { kind: "delete", text: "x".repeat(5000) },
      { kind: "context", text: "const next = 2;" },
    ], "typescript");
    expect(ranges?.[1]).toEqual([]);
    expect(classesOf(ranges?.[2])).toContain("comment");
    expect(classesOf(ranges?.[3])).toContain("keyword");
    expect(ranges?.[4]).toEqual([]);
    expect(ranges?.[5]).toEqual([]);
    expect(classesOf(ranges?.[6])).toContain("keyword");
  });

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
  it("keeps offsets across blank lines, nested tokens, tabs and non-BMP strings", () => {
    const lines = ['const icon = "🦅"; /* first', "", "\tlast */ const count = 42;", ""];
    const ranges = highlightText(lines, "typescript")!;
    const parts = ranges.map((row, index) => row.map(token => [token.cls, lines[index].slice(token.start, token.end)]));
    expect(parts[0]).toContainEqual(["string", '"🦅"']);
    expect(parts[0]).toContainEqual(["comment", "/* first"]);
    expect(parts[1]).toEqual([]);
    expect(parts[2]).toContainEqual(["comment", "\tlast */"]);
    expect(parts[2]).toContainEqual(["number", "42"]);
    expect(parts[3]).toEqual([]);
  });

  it("keeps normal lines on either side of a minified line at their original indices", () => {
    const ranges = highlightText(["const first = 1;", "x".repeat(5000), "/* note", "end */"], "typescript");
    expect(classesOf(ranges?.[0])).toContain("keyword");
    expect(ranges?.[1]).toEqual([]);
    expect(classesOf(ranges?.[2])).toEqual(["comment"]);
    expect(classesOf(ranges?.[3])).toEqual(["comment"]);
  });

  it("keeps the highlighted prefix when the file exceeds the total parsing budget", () => {
    const lines = ["const first = 1;", ...Array(210).fill("//" + "x".repeat(1998)), "const last = 2;"];
    const ranges = highlightText(lines, "typescript");
    expect(classesOf(ranges?.[0])).toContain("keyword");
    expect(ranges?.[1]).toEqual([{ start: 0, end: 2000, cls: "comment" }]);
    expect(ranges?.at(-1)).toEqual([]);
  });

  it.each(["typescript", "tsx"])("keeps %s generic calls intact after highlighting plain blocks", language => {
    for (const text of ["const first = 1;", "const second = first < 2;", "const third = second > 1;"]) {
      expect(classesOf(highlightText([text], language)?.[0])).toContain("keyword");
    }
    const single = highlightText(["render<Widget>(result);"], language);
    expect(single?.[0][0]).toEqual({ start: 0, end: 6, cls: "function" });
    const multiline = highlightText(["render<", "  Array<Widget>", ">(result);"], language);
    expect(multiline?.[0][0]).toEqual({ start: 0, end: 6, cls: "function" });
    expect(classesOf(multiline?.[2])).toContain("punct");
  });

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
