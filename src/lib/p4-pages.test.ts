import { expect, it } from "vitest";
import type { P4Changelist } from "@/types/p4";
import { mergeChangePage } from "./p4-pages";

const change = (id: string): P4Changelist => ({
  id, user: "alice", client: "work", status: "submitted", description: id, time: 1, shelved: false, files: [],
});

it("advances through empty scans, deduplicates within and between pages and stops on a stalled cursor", () => {
  const first = [change("42")];
  const empty = mergeChangePage(first, { changes: [], scannedThrough: 30, hasMore: true }, 42);
  expect(empty).toEqual({ changes: first, scannedThrough: 30, hasMore: true });
  const next = mergeChangePage(empty.changes, { changes: ["42", "25", "25"].map(change), scannedThrough: 20, hasMore: true }, 30);
  expect(next.changes.map(c => c.id)).toEqual(["42", "25"]);
  expect(mergeChangePage(next.changes, next, 20).hasMore).toBe(false);
  expect(first).toHaveLength(1);
});
