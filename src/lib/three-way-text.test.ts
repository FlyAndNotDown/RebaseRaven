import { describe, expect, it } from "vitest";
import { applyConflictChoice, conflictHunks } from "@/lib/conflict-text";
import { hasConflictMarkers, threeWayText } from "@/lib/three-way-text";

describe("three-way text", () => {
  it("keeps one-sided and identical changes without conflict markers", () => {
    expect(threeWayText("a\n", "b\n", "a\n")).toBe("b\n");
    expect(threeWayText("a\n", "a\n", "b\n")).toBe("b\n");
    expect(threeWayText("a\n", "b\n", "b\n")).toBe("b\n");
  });
  it("merges independent and adjacent edits while preserving a missing final newline", () => {
    expect(threeWayText("a\nb\nc", "A\nb\nc", "a\nB\nc")).toBe("A\nB\nc");
    expect(threeWayText("a\nb\nc\n", "a\ninserted\nb\nc\n", "a\nb\nC\n")).toBe("a\ninserted\nb\nC\n");
  });
  it("retains the common base and both overlapping changes for the shared editor", () => {
    const text = threeWayText("a\nb\nc\n", "a\nlocal\nc\n", "a\nincoming\nc\n");
    const hunks = conflictHunks(text);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ ours: "local\n", theirs: "incoming\n", base: "b\n", hasBase: true });
    expect(applyConflictChoice(text, 0, "both")).toBe("a\nlocal\nincoming\nc\n");
  });
  it("preserves an adjacent local edit when choosing the incoming conflict", () => {
    const merged = threeWayText("name = raven\nreview = base\nparallel = 4\n", "name = raven\nreview = local\nparallel = 8\n", "name = raven\nreview = incoming\nparallel = 4\n");
    expect(applyConflictChoice(merged, 0, "theirs")).toBe("name = raven\nreview = incoming\nparallel = 8\n");
  });
  it("keeps conflicting insertions and delete-versus-edit conflicts explicit", () => {
    expect(conflictHunks(threeWayText("", "ours", "theirs"))).toHaveLength(1);
    expect(conflictHunks(threeWayText("a\nb\nc\n", "a\nc\n", "a\nB\nc\n"))).toHaveLength(1);
  });
  it("handles overlapping edit chains without duplicating or losing surrounding lines", () => {
    const merged = threeWayText("a\nb\nc\nd\ne\n", "a\nB\nc\nD\ne\n", "a\ncombined\ne\n");
    expect(conflictHunks(merged)).toHaveLength(1);
    expect(applyConflictChoice(merged, 0, "ours")).toBe("a\nB\nc\nD\ne\n");
    expect(applyConflictChoice(merged, 0, "theirs")).toBe("a\ncombined\ne\n");
  });
  it("keeps both sides of a transitive overlap chain in a single conflict", () => {
    const base = "head\n1\n2\n3\n4\n5\n6\n7\n8\n9\n10\ntail\n";
    const left = "head\nA1\n4\nA2\n8\n9\n10\ntail\n";
    const right = "head\n1\n2\nB1\n6\nB2\n10\ntail\n";
    for (const [ours, theirs] of [[left, right], [right, left]]) {
      const merged = threeWayText(base, ours, theirs);
      expect(conflictHunks(merged)).toHaveLength(1);
      expect(applyConflictChoice(merged, 0, "ours")).toBe(ours);
      expect(applyConflictChoice(merged, 0, "theirs")).toBe(theirs);
    }
  });
  it("includes substitutions on both sides of an insertion at their shared boundary", () => {
    const base = "lead\none\ntwo\nend\n";
    const replacement = "lead\nONE\nTWO\nend\n";
    const insertion = "lead\none\nadded\ntwo\nend\n";
    const merged = threeWayText(base, replacement, insertion);
    expect(conflictHunks(merged)).toMatchObject([{
      ours: "ONE\nTWO\n", base: "one\ntwo\n", theirs: "one\nadded\ntwo\n",
    }]);
    expect(applyConflictChoice(merged, 0, "theirs")).toBe(insertion);
  });
  it("keeps a deletion in conflict with an insertion just after the deleted range", () => {
    const merged = threeWayText("one\ntwo\n", "one\n", "one\ntwo\nextra\n");
    expect(conflictHunks(merged)).toMatchObject([{ ours: "", base: "two\n", theirs: "two\nextra\n" }]);
    expect(applyConflictChoice(merged, 0, "ours")).toBe("one\n");
  });
  it("handles large unchanged regions without overflowing the JavaScript argument stack", () => {
    const original = Array.from({ length: 150_000 }, (_, index) => `line ${index}\n`);
    const base = original.join("");
    const ours = `local\n${original.slice(1).join("")}`;
    const theirs = `${original.slice(0, -1).join("")}incoming\n`;
    expect(threeWayText(base, ours, theirs)).toBe(`local\n${original.slice(1, -1).join("")}incoming\n`);
  });
  it("copies complete shared lines but keeps the full changed line in each alternative", () => {
    const prefix = "repeated\n\n".repeat(60_000);
    const base = prefix + "message = base\n";
    const ours = prefix + "message = local\n";
    const theirs = prefix + "message = incoming\n";
    const merged = threeWayText(base, ours, theirs);
    expect(conflictHunks(merged)).toMatchObject([{
      start: prefix.length, ours: "message = local\n", base: "message = base\n", theirs: "message = incoming\n",
    }]);
    expect(applyConflictChoice(merged, 0, "ours")).toBe(ours);
  });
  it("keeps distinct appends after the last complete line and never skips a changed leading blank", () => {
    const appended = threeWayText("start\r\n", "start\nleft\n", "start\nright\n");
    expect(conflictHunks(appended)).toMatchObject([{ start: 6, base: "", ours: "left\n", theirs: "right\n" }]);
    const first = threeWayText("\nend\n", "left\nend\n", "right\nend\n");
    expect(conflictHunks(first)).toMatchObject([{ start: 0, base: "\n", ours: "left\n", theirs: "right\n" }]);
  });
  it("keeps an unterminated shared line intact even when the base is a prefix of both edits", () => {
    const prefix = "a".repeat(100_000);
    const merged = threeWayText(prefix, prefix + "1", prefix + "2");
    expect(conflictHunks(merged)).toMatchObject([{
      start: 0, base: prefix + "\n", ours: prefix + "1\n", theirs: prefix + "2\n",
    }]);
  });
  it("normalizes CRLF and rejects incomplete marker sets as unresolved", () => {
    expect(threeWayText("a\r\nb\r\n", "A\r\nb\r\n", "a\r\nB\r\n")).toBe("A\nB\n");
    expect(hasConflictMarkers("text\n<<<<<<< Yours\nunfinished\n")).toBe(true);
    expect(hasConflictMarkers("clean text\n")).toBe(false);
    expect(hasConflictMarkers("Heading\n=======\nMarkdown body\n")).toBe(false);
    expect(hasConflictMarkers("<<<<<<<literal\n>>>>>>>literal\n|||||||literal\n")).toBe(false);
    expect(hasConflictMarkers("||||||| Base\n")).toBe(true);
    expect(hasConflictMarkers(">>>>>>>>> next")).toBe(true);
  });
});
