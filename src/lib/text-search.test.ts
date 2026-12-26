import { expect, it } from "vitest";
import { indexText, lineMatches, matchAt, searchSpans } from "@/lib/text-search";

function findText(lines: string[], query: string, matchCase = false) {
  const index = indexText({ lines, query, matchCase });
  return Array.from({ length: index.length }, (_, id) => matchAt(index, id)!);
}

it("matches literal punctuation and Unicode without changing source offsets", () => {
  expect(findText(["İx .*[foo] 😀 Rust RUST rust"], ".*[foo]")).toEqual([{id:0,line:0,start:3,end:10}]);
  expect(findText(["😀 Rust RUST rust"], "rust").map(item => [item.start,item.end])).toEqual([[3,7],[8,12],[13,17]]);
  expect(findText(["Rust RUST rust"], "rust", true).map(item => item.start)).toEqual([10]);
  expect(findText(["a  b"], "  ")).toHaveLength(1);
  expect(findText(["anything"], "")).toEqual([]);
});

it("searches all logical rows, including rows outside a virtual viewport", () => {
  const lines = Array.from({length:10000}, (_, index) => `row ${index}`);
  lines[9876] = "needle needle";
  expect(findText(lines,"needle")).toEqual([{id:0,line:9876,start:0,end:6},{id:1,line:9876,start:7,end:13}]);
});

it("retains UTF-16 ranges across Unicode case pairs and repeated rows", () => {
  const index = indexText({ lines: ["😀𐐀K𐐨K", "", "𐐨k"], query: "𐐨k", matchCase: false });
  expect(index.length).toBe(3);
  expect(lineMatches(index, 0)).toEqual([
    { id: 0, line: 0, start: 2, end: 5 },
    { id: 1, line: 0, start: 5, end: 8 },
  ]);
  expect(lineMatches(index, 1)).toEqual([]);
  expect(matchAt(index, 2)).toEqual({ id: 2, line: 2, start: 0, end: 3 });
  expect(matchAt(index, 3)).toBeUndefined();
});

it("returns only matches intersecting the half-open window after growing the index", () => {
  const index = indexText({ lines: ["ab".repeat(130)], query: "ab", matchCase: true });
  expect(lineMatches(index, 0, undefined, 126, 130)).toEqual([
    { id: 63, line: 0, start: 126, end: 128 },
    { id: 64, line: 0, start: 128, end: 130 },
  ]);
  expect(lineMatches(index, 0, matchAt(index, 129), 258, 260)).toEqual([
    { id: 129, line: 0, start: 258, end: 260 },
  ]);
});

it("preserves syntax and change tones when a match crosses token boundaries", () => {
  const spans = [{text:"return ",cls:"keyword",changed:false},{text:"value",cls:"name",changed:true}];
  const parts = searchSpans(spans,findText(["return value"],"urn val"));
  expect(parts).toEqual([
    {text:"ret",cls:"keyword",changed:false,match:null},
    {text:"urn ",cls:"keyword",changed:false,match:0},
    {text:"val",cls:"name",changed:true,match:0},
    {text:"ue",cls:"name",changed:true,match:null},
  ]);
  expect(parts.map(part => part.text).join("")).toBe("return value");
});

it("windows a dense line while retaining a distant active result and overlapping edges", () => {
  const index = indexText({ lines: ["", "ab ".repeat(20000), "", "ab"], query: "ab", matchCase: true });
  expect(index.length).toBe(20001);
  expect(matchAt(index, 20000)).toEqual({ id: 20000, line: 3, start: 0, end: 2 });
  expect(lineMatches(index, 1, matchAt(index, 19999), 301, 304).map(m => m.id)).toEqual([100, 101, 19999]);
  expect(lineMatches(index, 1, matchAt(index, 1), 301, 304).map(m => m.id)).toEqual([1, 100, 101]);
});
