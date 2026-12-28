import { expect, it } from "vitest";
import type { TokenRange } from "./diff-text";
import { highlightSource } from "./highlight";
import { localSyntaxRows, packSyntax, syntaxRows } from "./syntax-rows";

function transfer(rows: TokenRange[][]) {
  const payload = packSyntax(rows);
  const copy = structuredClone(payload, { transfer: [payload.offsets.buffer, payload.tokens.buffer] });
  expect(payload.offsets.byteLength).toBe(0);
  expect(payload.tokens.byteLength).toBe(0);
  return syntaxRows(copy);
}

it("round-trips blank rows, long spans and repeated token names in any read order", () => {
  const tokens = [
    [],
    [{ start: 0, end: 3, cls: "key" }, { start: 4, end: 160_000, cls: "value" }],
    [],
    [{ start: 80_000, end: 100_004, cls: "key" }],
    [],
  ];
  for (const rows of [transfer(tokens), localSyntaxRows(tokens)]) {
    expect(rows.tokenCount).toBe(3);
    for (const index of [3, 4, 0, 2, 1]) expect(rows.at(index)).toEqual(tokens[index]);
    expect(rows.at(3)).toBe(rows.at(3));
    expect(rows.at(0)).toBe(rows.at(0));
    expect(rows.at(-1)).toBeUndefined();
    expect(rows.at(tokens.length)).toBeUndefined();
  }
  expect(transfer([]).at(0)).toBeUndefined();
});

it("keeps multiline context and UTF-16 positions identical across worker and local diff reads", () => {
  const tokens = highlightSource({ kind: "diff", language: "typescript", lines: [
    { kind: "hunk", text: "@@ -1,3 +1,3 @@" },
    { kind: "context", text: "/* header" },
    { kind: "context", text: "end */" },
    { kind: "delete", text: "const old = false;" },
    { kind: "add", text: 'const label = "\u{1F985}";' },
  ] })!;
  const rows = transfer(tokens);
  expect(rows.tokenCount).toBeGreaterThan(5);
  expect(tokens.map((_, line) => rows.at(line))).toEqual(tokens);
});
