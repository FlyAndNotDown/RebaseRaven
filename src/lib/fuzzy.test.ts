import { describe, expect, it } from "vitest";
import { fuzzyMatcher } from "./fuzzy";
import { formatCombo, matchesCombo } from "./shortcuts";

describe("fuzzyMatcher", () => {
  it("prefers word-start substrings over scattered letters", () => {
    const direct = fuzzyMatcher("push")("Push to origin")!;
    const scattered = fuzzyMatcher("psh")("Push to origin")!;
    expect(direct).toBeGreaterThan(scattered);
    const score = fuzzyMatcher("pull");
    expect(score("Pull with rebase")!).toBeGreaterThan(score("Undo pulling")!);
  });

  it("needs every word and returns null otherwise", () => {
    const score = fuzzyMatcher("  branch   MAIN ");
    expect(score("Switch to branch main")).not.toBeNull();
    expect(score("Switch to branch zzz")).toBeNull();
    expect(score("main")).toBeNull();
    expect(fuzzyMatcher("")("anything")).toBe(0);
  });
});

describe("shortcuts", () => {
  const event = (key: string, extra: Partial<KeyboardEvent> = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...extra,
  });

  it("matches modifiers exactly", () => {
    expect(matchesCombo(event("F", { ctrlKey: true, shiftKey: true }), { key: "f", mod: true, shift: true }, false)).toBe(true);
    expect(matchesCombo(event("f", { ctrlKey: true }), { key: "f", mod: true, shift: true }, false)).toBe(false);
    expect(matchesCombo(event("k", { metaKey: true }), { key: "k", mod: true }, true)).toBe(true);
  });

  it("formats for Windows and macOS", () => {
    expect(formatCombo({ key: "f", mod: true, shift: true }, false)).toBe("Ctrl+Shift+F");
    expect(formatCombo({ key: "f", mod: true, shift: true }, true)).toBe("⌘⇧F");
  });
});
