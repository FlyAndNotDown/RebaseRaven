import { describe, expect, it } from "vitest";
import { diffLineSpans, hunkLabel, languageFor, styleSpans, textColumns, visibleDiffText } from "./diff-text";

function assert(condition: boolean, message: string) {
  expect(condition, message).toBe(true);
}

function trailingSpace() {
  const spans = diffLineSpans([
    { kind: "delete", content: "    PyUtil::CollectGarbage(); " },
    { kind: "add", content: "    PyUtil::CollectGarbage();" },
  ]);
  const removed = spans[0].filter((span) => span.changed).map((span) => span.text).join("");
  assert(removed === " ", "the extra space is the only highlighted change");
  assert(
    spans[1].every((span) => !span.changed),
    "the line without the space stays unmarked",
  );
}

function lineEndingStaysOnItsOwnLine() {
  const spans = diffLineSpans([
    { kind: "delete", content: "line\r" },
    { kind: "add", content: "line" },
    { kind: "context", content: "next" },
  ]);
  assert(spans.every((row) => row.every((span) => !span.text.includes("\r"))), "CR is not drawn");
  assert(spans[0].every((span) => !span.changed), "text before a trailing CR stays plain");
  assert(spans[2].every((span) => !span.changed), "the following line is outside the change");
}

function returnInsideLineHighlightsTail() {
  const spans = diffLineSpans([
    { kind: "delete", content: "foo\rbar" },
    { kind: "add", content: "foobar" },
  ]);
  assert(spans[0].some((span) => !span.changed && span.text === "foo"), "text before an inner CR stays plain");
  assert(spans[0].some((span) => span.changed && span.text === "bar"), "text after an inner CR is highlighted");
  assert(spans[0].every((span) => !span.text.includes("\r")), "an inner CR is not drawn");
}

function insertedBlankLineDoesNotMarkTheNextLine() {
  const spans = diffLineSpans([
    { kind: "add", content: "\tFSlateThrottleManager::Get().DisableThrottle(false);" },
    { kind: "add", content: "" },
    { kind: "context", content: "\tif (GEditor != nullptr)" },
    { kind: "context", content: "\t{" },
    { kind: "add", content: "\tFSlateThrottleManager::Get().DisableThrottle(true);" },
    { kind: "add", content: "" },
    {
      kind: "context",
      content: '\tconst TSharedRef<FTabManager::FLayout> Layout = FTabManager::NewLayout("MagicSkyPatchEditor_Layout_v1.0")',
    },
  ]);
  assert(spans[0].every((span) => !span.changed), "added code is a whole line, not a character change");
  assert(spans[2].every((span) => !span.changed), "the line after an inserted blank line stays plain");
  assert(spans[3].every((span) => !span.changed), "later context stays plain");
  assert(spans[6].every((span) => !span.changed), "the layout line after an inserted blank line stays plain");
  const removed = diffLineSpans([
    { kind: "delete", content: "" },
    { kind: "context", content: "\tvirtual bool IsPrimaryEditor() const override;" },
    { kind: "delete", content: "\t" },
    { kind: "context", content: "\tnext" },
  ]);
  assert(removed[1].every((span) => !span.changed), "the line after a deleted blank line stays plain");
  assert(removed[2].some((span) => span.changed && span.text === "\t"), "a deleted tab stays on its own line");
  assert(removed[3].every((span) => !span.changed), "the line after a deleted tab stays plain");
}

function tabTypedOnALineStaysHighlighted() {
  const spans = diffLineSpans([
    { kind: "delete", content: "" },
    { kind: "add", content: "\t" },
    { kind: "context", content: "\tif (!PythonFileDataSource)" },
  ]);
  assert(spans[1].some((span) => span.changed && span.text === "\t"), "a tab on an edited line stays highlighted");
  assert(spans[2].every((span) => !span.changed), "the following line is not marked for a tab edit");
}

function sharedIndentStaysPlain() {
  const spans = diffLineSpans([
    { kind: "delete", content: "    alpha" },
    { kind: "add", content: "    beta" },
  ]);
  assert(spans[0][0].text === "    " && !spans[0][0].changed, "shared indent is not marked");
  assert(spans[0].some((span) => span.changed && span.text === "alph"), "the word change is marked");
}

describe("diffLineSpans", () => {
  it("keeps search and syntax offsets aligned with displayed spans across mixed line endings", () => {
    const lines = [
      { kind: "context", content: "leading\rtext\r" },
      { kind: "delete", content: "before\rend" },
      { kind: "add", content: "after end" },
      { kind: "add", content: "extra  \t\r" },
      { kind: "context", content: "" },
    ];
    const rendered = diffLineSpans(lines).map(row => row.map(span => span.text).join(""));
    expect(lines.map(visibleDiffText)).toEqual(rendered);
    expect(visibleDiffText({ kind: "hunk", content: "@@ -2 +2 @@ heading" })).toBe("");
  });

  it.each([
    ["😀", "😁"],
    ["\u{1f600}", "\u{1f200}"],
    ["\u{20000}", "\u{20001}"],
  ])("keeps complete characters when replacing %s with %s", (before, after) => {
    const spans = diffLineSpans([
      { kind: "delete", content: `start ${before} end` },
      { kind: "add", content: `start ${after} end` },
    ]);
    for (const [index, character] of [before, after].entries()) {
      expect(spans[index].map(span => [span.text, span.changed])).toEqual([
        ["start ", false], [character, true], [" end", false],
      ]);
    }
  });

  it("keeps shared characters whole beside an inserted character", () => {
    const [before, after] = diffLineSpans([
      { kind: "delete", content: "😀" },
      { kind: "add", content: "😁😀" },
    ]);
    expect(before).toEqual([{ text: "😀", changed: false }]);
    expect(after).toEqual([{ text: "😁", changed: true }, { text: "😀", changed: false }]);
  });

  it("keeps a long internal run plain and marks only the spaces and tabs before CR", () => {
    const text = " ".repeat(40_000) + "value";
    const [row] = diffLineSpans([{ kind: "add", content: text + " \t\r" }]);
    expect(row.map(({ text, changed }) => [text, changed])).toEqual([[text, false], [" \t", true]]);
  });

  it("highlights only a trailing space", trailingSpace);
  it("keeps a trailing CR on its own line", lineEndingStaysOnItsOwnLine);
  it("highlights the tail after an inner CR", returnInsideLineHighlightsTail);
  it("does not mark the line after an inserted blank line", insertedBlankLineDoesNotMarkTheNextLine);
  it("keeps a typed tab highlighted", tabTypedOnALineStaysHighlighted);
  it("keeps shared indent plain", sharedIndentStaysPlain);
});

describe("styleSpans", () => {
  it("cuts change spans at token boundaries and keeps both marks", () => {
    const styled = styleSpans(
      [
        { text: "let x", changed: false },
        { text: " = 1", changed: true },
      ],
      [
        { start: 0, end: 3, cls: "keyword" },
        { start: 8, end: 9, cls: "number" },
      ],
    );
    expect(styled.map((span) => [span.text, span.changed, span.cls])).toEqual([
      ["let", false, "keyword"],
      [" x", false, null],
      [" = ", true, null],
      ["1", true, "number"],
    ]);
  });

  it("passes spans through when there are no tokens", () => {
    expect(styleSpans([{ text: "a", changed: true }], null)).toEqual([{ text: "a", changed: true, cls: null }]);
  });
});

describe("hunkLabel", () => {
  it("drops the git range and keeps the function heading", () => {
    expect(hunkLabel("@@ -225,6 +225,9 @@ float3 ReflectionEnvironment(FGBufferData GBuffer)")).toBe(
      "float3 ReflectionEnvironment(FGBufferData GBuffer)",
    );
    expect(hunkLabel("@@ -1 +1,4 @@\r")).toBe("");
    expect(hunkLabel("@@ -0,0 +1,3 @@")).toBe("");
  });

  it("leaves a line that is not a hunk header unchanged", () => {
    expect(hunkLabel("@@ not a header")).toBe("@@ not a header");
  });
});

describe("languageFor", () => {
  it.each(["constructor", "nested/__proto__", "file.constructor", "//depot/file.__proto__#2"])(
    "uses plain text for unknown names and extensions such as %s",
    path => expect(languageFor(path)).toBeNull(),
  );

  it("maps extensions and well-known file names", () => {
    expect(languageFor("Source/Game/Actor.h")).toBe("cpp");
    expect(languageFor("src/App.tsx")).toBe("tsx");
    expect(languageFor("Shaders/Common.ush")).toBe("hlsl");
    expect(languageFor("docker/Dockerfile")).toBe("docker");
    expect(languageFor("Content/Level.umap")).toBeNull();
    expect(languageFor("LICENSE")).toBeNull();
  });
});

describe("textColumns", () => {
  it("counts plain text one column per character", () => {
    expect(textColumns("abc")).toBe(3);
  });
  it("expands tabs to the next stop of four", () => {
    expect(textColumns("\tx")).toBe(5);
    expect(textColumns("ab\tx")).toBe(5);
  });
  it("counts wide characters as two columns and ignores CR", () => {
    expect(textColumns("ＡＢa\r")).toBe(5);
  });
  it("keeps tab stops and supplementary character widths consistent on long lines", () => {
    const prefix = "long ".repeat(500);
    expect(textColumns(prefix + "éλ")).toBe(prefix.length + 2);
    expect(textColumns(prefix + "\u{20000}\t\r😀")).toBe(prefix.length + 5);
    expect(textColumns("a".repeat(4096) + "\u6587")).toBe(4098);
  });
});

it("detects languages in Windows paths, versioned depot paths and common configuration files", () => {
  expect(languageFor("C:\\project\\src\\app.ts")).toBe("typescript");
  expect(languageFor("//depot/main/config.json#4")).toBe("json");
  expect(languageFor("//depot/main/app.rs@=42")).toBe("rust");
  expect(languageFor(".env.production")).toBe("bash");
  expect(languageFor(".gitignore")).toBe("ignore");
  expect(languageFor(".editorconfig")).toBe("ini");
});
