import { describe, expect, it } from "vitest";
import { commonTextEdges, commonTextLength } from "./text-boundary";

describe("shared text boundaries", () => {
  it("bounds shared ranges by both strings and the part remaining after an earlier match", () => {
    expect(commonTextLength("abc", "abcd", "start", 100)).toBe(3);
    expect(commonTextLength("abcd", "bcd", "end", 2)).toBe(2);
    expect(commonTextLength("repeat", "repeat", "end", 0)).toBe(0);
    expect(commonTextLength("", "text", "start")).toBe(0);
    expect(commonTextLength("abXcd", "abYcd", "end")).toBe(2);
  });

  it("retains complete characters on both ends of a long replacement", () => {
    const prefix = "shared ".repeat(400);
    const suffix = " tail".repeat(500);
    const before = prefix + "😀old😀" + suffix;
    const after = prefix + "😁new🈀" + suffix;
    expect(commonTextEdges(before, after)).toEqual({ start: prefix.length, suffix: suffix.length });
  });

  it("allows one side to be empty or fully contained in the other", () => {
    expect(commonTextEdges("", "after")).toEqual({ start: 0, suffix: 0 });
    expect(commonTextEdges("😀", "😁😀")).toEqual({ start: 0, suffix: 2 });
    expect(commonTextEdges("same", "same")).toEqual({ start: 4, suffix: 0 });
  });
});
