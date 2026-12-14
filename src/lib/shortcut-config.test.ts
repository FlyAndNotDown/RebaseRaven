import { describe, expect, it } from "vitest";
import {
  effectiveShortcuts,
  findConflict,
  normalizeShortcutOverrides,
  recordCombo,
  withShortcut,
  withShortcutMoved,
} from "@/lib/shortcut-config";
import { SHORTCUTS } from "@/lib/shortcuts";

const key = (k: string, extra: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });

describe("shortcut defaults", () => {
  it("binds refresh to F5 and diff navigation to F7", () => {
    expect(SHORTCUTS.refresh).toEqual([{ key: "F5" }]);
    expect(SHORTCUTS.nextDiff).toEqual([{ key: "F7" }]);
    expect(SHORTCUTS.previousDiff).toEqual([{ key: "F7", shift: true }]);
  });
});

describe("shortcut overrides", () => {
  it("ignores damaged data and entries equal to the default", () => {
    expect(normalizeShortcutOverrides(null)).toEqual({});
    expect(normalizeShortcutOverrides("x")).toEqual({});
    expect(
      normalizeShortcutOverrides({
        refresh: [{ key: "F5" }],
        nextDiff: [{ key: "F8" }, { key: "F8" }, { key: "Shift" }, 5],
        nope: [{ key: "a" }],
        push: "bad",
        fetch: [],
      }),
    ).toEqual({ nextDiff: [{ key: "F8" }], fetch: [] });
  });

  it("applies overrides over the defaults", () => {
    const table = effectiveShortcuts({ refresh: [{ key: "r", mod: true, alt: true }], fetch: [] });
    expect(table.refresh).toEqual([{ key: "r", mod: true, alt: true }]);
    expect(table.fetch).toEqual([]);
    expect(table.pull).toEqual(SHORTCUTS.pull);
  });

  it("drops the override when a command goes back to its default", () => {
    const changed = withShortcut({}, "refresh", [{ key: "F6" }]);
    expect(changed).toEqual({ refresh: [{ key: "F6" }] });
    expect(withShortcut(changed, "refresh", SHORTCUTS.refresh)).toEqual({});
  });

  it("finds conflicts and moves a binding from the other command", () => {
    const table = effectiveShortcuts({});
    expect(findConflict(table, "nextDiff", { key: "F5" })).toBe("refresh");
    expect(findConflict(table, "refresh", { key: "F5" })).toBeNull();
    expect(findConflict(table, "refresh", { key: "F9" })).toBeNull();
    const moved = withShortcutMoved({}, "nextDiff", { key: "F5" });
    expect(moved).toEqual({ nextDiff: [{ key: "F5" }], refresh: [] });
  });
});

describe("recording a binding", () => {
  it("accepts function keys and modified keys", () => {
    expect(recordCombo(key("F6"), false)).toEqual({ combo: { key: "F6" } });
    expect(recordCombo(key("K", { ctrlKey: true, shiftKey: true }), false)).toEqual({ combo: { key: "k", mod: true, shift: true } });
    expect(recordCombo(key("x", { altKey: true }), false)).toEqual({ combo: { key: "x", alt: true } });
  });

  it("rejects bare modifiers, unmodified letters and keys the WebView keeps", () => {
    expect(recordCombo(key("Control", { ctrlKey: true }), false)).toEqual({ error: "modifierOnly" });
    expect(recordCombo(key("a"), false)).toEqual({ error: "needsModifier" });
    expect(recordCombo(key("f", { ctrlKey: true }), false)).toEqual({ error: "reserved" });
    expect(recordCombo(key("F3"), false)).toEqual({ error: "reserved" });
  });
});
