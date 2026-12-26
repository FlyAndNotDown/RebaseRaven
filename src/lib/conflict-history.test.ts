import { expect, it, vi } from "vitest";
import { ConflictHistory } from "./conflict-history";

it("replays replacements at both ends and in overlapping repeated text", () => {
  const values = ["", "aba", "ababa", "aba", "a", "a\n", "\na\n", "\na", "", "new document"];
  const history = new ConflictHistory(values[0]);
  const initial = history.state;
  expect(history.undo()).toBe(initial);
  for (const value of values.slice(1)) {
    expect(history.edit(value)).toEqual({ text: value, canUndo: true, canRedo: false });
  }
  for (let i = values.length - 2; i >= 0; --i) {
    expect(history.undo()).toEqual({ text: values[i], canUndo: i > 0, canRedo: true });
  }
  for (let i = 1; i < values.length; ++i) {
    expect(history.redo()).toEqual({ text: values[i], canUndo: true, canRedo: i < values.length - 1 });
  }
  expect(initial).toEqual({ text: "", canUndo: false, canRedo: false });
});

it("keeps redo on unchanged input and invalidates it on a new edit", () => {
  const history = new ConflictHistory("first");
  history.edit("second");
  const previous = history.undo();
  expect(history.edit("first")).toBe(previous);
  expect(history.redo().text).toBe("second");
  history.undo();
  const replacement = history.edit("third");
  expect(replacement.canRedo).toBe(false);
  expect(history.redo()).toBe(replacement);
  expect(history.undo().text).toBe("first");
});

it("retains exactly the last 200 edits across a full undo and redo", () => {
  const history = new ConflictHistory("");
  for (let i = 1; i <= 250; i++) history.edit("a".repeat(i));
  for (let i = 249; i >= 50; --i) expect(history.undo().text).toHaveLength(i);
  expect(history.undo()).toEqual({ text: "a".repeat(50), canUndo: false, canRedo: true });
  for (let i = 51; i <= 250; ++i) expect(history.redo().text).toHaveLength(i);
  expect(history.redo()).toEqual({ text: "a".repeat(250), canUndo: true, canRedo: false });
});

it.each([true, false])("preserves UTF-16 boundaries in large replacements with structuredClone available: %s", available => {
  if (!available) vi.stubGlobal("structuredClone", undefined);
  try {
    const prefix = "start \u6587".repeat(10_000);
    const suffix = "\nline".repeat(10_000);
    // These characters share a high surrogate, which must stay with its low surrogate.
    const before = prefix + "\u{1f600}old line\n" + suffix;
    const after = prefix + "\u{1f601}replacement\n" + suffix;
    const history = new ConflictHistory(before);
    history.edit(after);
    expect(history.undo().text).toBe(before);
    expect(history.redo().text).toBe(after);
  } finally {
    vi.unstubAllGlobals();
  }
});
