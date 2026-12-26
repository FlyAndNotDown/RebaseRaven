import { describe, expect, it } from "vitest";
import { applyConflictChoice, commonTextLength, conflictHunks, conflictSegments, replaceRange, setConflictSide, visibleBody } from "./conflict-text";

const simple = ["keep\n", "<<<<<<< HEAD\n", "ours\n", "=======\n", "theirs\n", ">>>>>>> branch\n", "tail\n"].join("");

const diff3 = [
  "<<<<<<< HEAD\n",
  "ours\n",
  "||||||| parent\n",
  "base\n",
  "=======\n",
  "theirs\n",
  ">>>>>>> branch\n",
].join("");

describe("conflictHunks", () => {
  it("reads a two-sided hunk and the text around it", () => {
    const [hunk] = conflictHunks(simple);
    expect(hunk).toMatchObject({ ours: "ours\n", theirs: "theirs\n", base: "", hasBase: false });
    expect(simple.slice(hunk.start, hunk.end)).toBe("<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n");
  });

  it("keeps the diff3 base out of ours and theirs", () => {
    expect(conflictHunks(diff3)[0]).toMatchObject({
      ours: "ours\n",
      theirs: "theirs\n",
      base: "base\n",
      hasBase: true,
    });
  });

  it("ignores markers that are not at the start of a line and stops on an unclosed hunk", () => {
    const marked = "note <<<<<<< not a marker\n" + simple;
    expect(conflictHunks(marked)).toHaveLength(1);
    expect(conflictHunks(marked)[0].ours).toBe("ours\n");
    expect(conflictHunks("<<<<<<< HEAD\nours\n=======\ntheirs\n")).toEqual([]);
  });

  it("splits the file into text and conflict segments", () => {
    const segments = conflictSegments(simple);
    expect(segments.map((segment) => segment.kind)).toEqual(["text", "conflict", "text"]);
    expect(segments[0]).toMatchObject({ text: "keep\n" });
    expect(segments[2]).toMatchObject({ text: "tail\n" });
    expect(conflictSegments("")).toEqual([{ kind: "text", start: 0, end: 0, text: "" }]);
  });

  it("keeps headings, adjacent punctuation and shorter markers within their own side", () => {
    const ours = "======= heading\n<<<<<<<literal\n|||||||literal\n";
    const theirs = ">>>>>>>literal\ntext >>>>>>> sample\n";
    const input = `<<<<<<< left\n${ours}=======\n${theirs}>>>>>>> right\n`;
    expect(conflictHunks(input)).toMatchObject([{ ours, theirs, hasBase: false }]);
    expect(applyConflictChoice(input, 0, "both")).toBe(ours + theirs);
    const wider = `<<<<<<<<< HEAD\n${input}=========\nnext\n>>>>>>>>> side\n`;
    expect(conflictHunks(wider)).toMatchObject([{ ours: input, theirs: "next\n" }]);
  });

  it("never spans nested or incomplete hunks when resolving a later conflict", () => {
    for (const invalid of [
      "<<<<<<< HEAD\nno divider\n>>>>>>> next\n",
      "<<<<<<< HEAD\nnested\n",
      "<<<<<<< HEAD\n=======\n=======\n>>>>>>> next\n",
      "<<<<<<< HEAD\n=======\nother\n>>>>>>>> wrong size\n",
    ]) {
      const input = simple + invalid + diff3;
      expect(conflictHunks(input)).toHaveLength(1);
      expect(applyConflictChoice(input, 1, "ours")).toBe(input);
    }
  });

  it("preserves empty sides and offsets across CRLF and an unterminated final marker", () => {
    const input = "header\r\n<<<<<<< current\r\n||||||| base\r\nold\r\n=======\r\nnew\r\n>>>>>>> next";
    const [hunk] = conflictHunks(input);
    expect(hunk).toMatchObject({ ours: "", base: "old\r\n", theirs: "new\r\n", start: 8, end: input.length });
    expect(applyConflictChoice(input, 0, "both")).toBe("header\r\nnew\r\n");
  });
});

describe("applyConflictChoice", () => {
  it("replaces a hunk with one side, both, or nothing", () => {
    expect(applyConflictChoice(simple, 0, "ours")).toBe("keep\nours\ntail\n");
    expect(applyConflictChoice(simple, 0, "theirs")).toBe("keep\ntheirs\ntail\n");
    expect(applyConflictChoice(simple, 0, "none")).toBe("keep\ntail\n");
    expect(applyConflictChoice(simple, 0, "both")).toBe("keep\nours\ntheirs\ntail\n");
  });

  it("uses the only non-empty side for both, and leaves an unknown hunk alone", () => {
    const emptyOurs = "<<<<<<< HEAD\n=======\ntheirs\n>>>>>>> branch\n";
    expect(applyConflictChoice(emptyOurs, 0, "both")).toBe("theirs\n");
    expect(applyConflictChoice(simple, 3, "ours")).toBe(simple);
  });

  it("resolves a later hunk without disturbing the earlier one", () => {
    const second = simple + "<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> branch\n";
    expect(applyConflictChoice(second, 1, "theirs")).toBe(simple + "right\n");
  });
});

describe("setConflictSide", () => {
  it.each(["a\n", "a\n\n", "\n", "a\nb\n"])("round trips visible trailing line breaks in %j", value => {
    const next = setConflictSide(diff3, 0, "ours", value);
    expect(visibleBody(conflictHunks(next)[0].ours)).toBe(value);
  });

  it("rewrites one side and keeps a trailing newline", () => {
    const next = setConflictSide(diff3, 0, "ours", "edited");
    const [hunk] = conflictHunks(next);
    expect(hunk.ours).toBe("edited\n");
    expect(hunk.theirs).toBe("theirs\n");
    expect(hunk.base).toBe("base\n");
  });

  it("clears a side when the new value is empty", () => {
    const next = setConflictSide(simple, 0, "theirs", "");
    expect(conflictHunks(next)[0].theirs).toBe("");
    expect(setConflictSide(simple, 4, "ours", "nope")).toBe(simple);
  });
});

describe("text helpers", () => {
  it("bounds shared ranges by both strings and the part remaining after an earlier match", () => {
    expect(commonTextLength("abc", "abcd", "start", 100)).toBe(3);
    expect(commonTextLength("abcd", "bcd", "end", 2)).toBe(2);
    expect(commonTextLength("repeat", "repeat", "end", 0)).toBe(0);
    expect(commonTextLength("", "text", "start")).toBe(0);
    expect(commonTextLength("abXcd", "abYcd", "end")).toBe(2);
  });
  it("replaces a range and hides one trailing newline", () => {
    expect(replaceRange("abcdef", 2, 4, "XY")).toBe("abXYef");
    expect(visibleBody("ours\n")).toBe("ours");
    expect(visibleBody("ours")).toBe("ours");
  });
});
