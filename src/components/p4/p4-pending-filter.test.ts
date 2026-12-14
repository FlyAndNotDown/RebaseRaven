import { describe, expect, it } from "vitest";
import {
  estimatePendingMatchOffset,
  matchesDepotPath,
  PENDING_ROW_HEIGHTS,
  searchPendingChanges,
  type PendingMatch,
} from "./p4-pending-filter";
import type { PendingShelf } from "@/state/p4-session";
import type { P4Changelist, P4File } from "@/types/p4";

function file(depotPath: string, shelved = false): P4File {
  return { depotPath, localPath: "", action: "edit", rev: "1", shelved, binary: false, status: "", detail: "" };
}

function change(id: string, files: P4File[], shelved = false): P4Changelist {
  return { id, user: "u", client: "c", status: "pending", description: id, time: 0, shelved, files };
}

const readyShelf = (files: P4File[]): PendingShelf => ({ status: "ready", detail: change("x", files) });

describe("matchesDepotPath", () => {
  it("matches substrings case-insensitively by default", () => {
    expect(matchesDepotPath("//depot/HTNTask_QuickMelee.cpp", "quickmelee", false)).toBe(true);
    expect(matchesDepotPath("//depot/HTNTask_QuickMelee.cpp", "QUICKMELEE", false)).toBe(true);
    expect(matchesDepotPath("//depot/HTNTask_QuickMelee.cpp", "other", false)).toBe(false);
  });

  it("honors match case", () => {
    expect(matchesDepotPath("//depot/HTNTask_QuickMelee.cpp", "quickmelee", true)).toBe(false);
    expect(matchesDepotPath("//depot/HTNTask_QuickMelee.cpp", "QuickMelee", true)).toBe(true);
  });
});

describe("searchPendingChanges", () => {
  const pending = [
    change("1", [file("//depot/src/Alpha.cpp"), file("//depot/src/Beta.cpp")]),
    change("2", [file("//depot/src/QuickMelee.cpp")], true),
    change("3", [file("//depot/docs/readme.md")]),
  ];
  const shelves: Record<string, PendingShelf> = {
    "2": readyShelf([file("//depot/src/QuickMelee.cpp", true), file("//depot/src/ShelvedOnly.h", true)]),
  };

  it("is inactive for an empty or whitespace query", () => {
    const view = searchPendingChanges(pending, shelves, "   ", false);
    expect(view.active).toBe(false);
    expect(view.changes).toEqual([]);
    expect(view.matches).toEqual([]);
  });

  it("keeps only changelists with matching opened files", () => {
    const view = searchPendingChanges(pending, shelves, "alpha", false);
    expect(view.active).toBe(true);
    expect(view.changes.map((entry) => entry.change.id)).toEqual(["1"]);
    expect(view.matches).toEqual([{ change: "1", path: "//depot/src/Alpha.cpp", shelved: false }]);
  });

  it("matches shelved files from loaded shelf details", () => {
    const view = searchPendingChanges(pending, shelves, "shelvedonly", false);
    expect(view.changes.map((entry) => entry.change.id)).toEqual(["2"]);
    const entry = view.changes[0];
    expect(entry.opened).toEqual([]);
    expect(entry.shelved.map((item) => item.depotPath)).toEqual(["//depot/src/ShelvedOnly.h"]);
    expect(entry.showShelf).toBe(true);
    expect(view.matches).toEqual([{ change: "2", path: "//depot/src/ShelvedOnly.h", shelved: true }]);
  });

  it("keeps shelved changelists whose shelf is still loading", () => {
    const view = searchPendingChanges(pending, {}, "anything", false);
    const entry = view.changes.find((item) => item.change.id === "2");
    expect(entry).toBeDefined();
    expect(entry!.shelfPending).toBe(true);
    expect(entry!.showShelf).toBe(true);
  });

  it("orders matches opened first then shelved, changelist by changelist", () => {
    const view = searchPendingChanges(pending, shelves, "quickmelee", false);
    expect(view.matches).toEqual([
      { change: "2", path: "//depot/src/QuickMelee.cpp", shelved: false },
      { change: "2", path: "//depot/src/QuickMelee.cpp", shelved: true },
    ]);
  });

  it("drops changelists without any match", () => {
    const view = searchPendingChanges(pending, shelves, "nomatch", false);
    expect(view.changes).toEqual([]);
    expect(view.matches).toEqual([]);
  });
});

describe("estimatePendingMatchOffset", () => {
  const heights = PENDING_ROW_HEIGHTS;
  const pending = [
    change("1", [file("//depot/a.cpp"), file("//depot/b.cpp")]),
    change("2", [file("//depot/c.cpp")], true),
  ];
  const shelves: Record<string, PendingShelf> = { "2": readyShelf([file("//depot/d.cpp", true)]) };

  it("offsets by the rendered rows of preceding changelists", () => {
    const view = searchPendingChanges(pending, shelves, "cpp", false);
    const target: PendingMatch = { change: "2", path: "//depot/d.cpp", shelved: true };
    expect(estimatePendingMatchOffset(view, target)).toBe(
      heights.listPadding
        + heights.change + 2 * heights.file
        + heights.change + heights.file + heights.shelfHeader,
    );
  });

  it("offsets within a changelist by the opened rows before the file", () => {
    const view = searchPendingChanges(pending, shelves, "cpp", false);
    const target: PendingMatch = { change: "1", path: "//depot/b.cpp", shelved: false };
    expect(estimatePendingMatchOffset(view, target)).toBe(heights.listPadding + heights.change + heights.file);
  });

  it("accounts for an opened stream row", () => {
    const streamPending = [{ ...pending[0], stream: { path: "//depot/main", baseChange: "1" } }, pending[1]];
    const view = searchPendingChanges(streamPending, shelves, "cpp", false);
    const target: PendingMatch = { change: "2", path: "//depot/d.cpp", shelved: true };
    expect(estimatePendingMatchOffset(view, target)).toBe(
      heights.listPadding
        + heights.change + heights.stream + 2 * heights.file
        + heights.change + heights.file + heights.shelfHeader,
    );
  });
});
