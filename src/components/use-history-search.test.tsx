// @vitest-environment jsdom
import { Resource } from "@tauri-apps/api/core";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { gitApi } from "@/lib/git";
import { COMMIT_PAGE } from "@/state/session";
import { snapshot } from "@/state/snapshot-fixture";
import type { CommitSummary } from "@/types/git";
import { useHistorySearch } from "./use-history-search";

let root: Root;
let search: ReturnType<typeof useHistorySearch>;
const close = vi.fn(async () => {});
function Probe({ tip = "a" }: { tip?: string }) {
  const branches = snapshot().branches;
  branches.tags = [{ name: "latest", oid: tip }];
  const state = useHistorySearch("/repo", [], branches, "head");
  useLayoutEffect(() => { search = state; });
  return null;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  close.mockClear();
  vi.spyOn(gitApi, "openHistorySearch").mockResolvedValue(Object.assign(new Resource(1), { close }));
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("allows repeating failed queries and reloads only for real ref changes", async () => {
  const read = vi.spyOn(gitApi, "getCommits").mockRejectedValueOnce(new Error("Read failed")).mockResolvedValue([]);
  await act(async () => search.setApplied("fix"));
  expect(search.searchError).toBe("Read failed");
  await act(async () => search.setApplied("fix"));
  expect(search.searchError).toBeUndefined();
  expect(search.results).toEqual([]);
  await act(async () => root.render(<Probe />));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => root.render(<Probe tip="b" />));
  expect(read).toHaveBeenCalledTimes(3);
  expect(close).toHaveBeenCalledTimes(2);
});

it("keeps earlier pages and retries a failed next page at its original offset", async () => {
  const items = Array.from({ length: COMMIT_PAGE }, (_, i) => ({ id: String(i) } as CommitSummary));
  const read = vi.spyOn(gitApi, "getCommits").mockResolvedValueOnce(items)
    .mockRejectedValueOnce(new Error("Page failed")).mockResolvedValueOnce([items[0]]);
  await act(async () => search.setApplied("topic"));
  await act(async () => search.loadMoreSearch());
  expect(search.searchError).toBe("Page failed");
  expect(search.results).toEqual(items);
  await act(async () => search.loadMoreSearch());
  expect(read.mock.calls.map(call => call[2])).toEqual([0, COMMIT_PAGE, COMMIT_PAGE]);
  expect(search.searchError).toBeUndefined();
  expect(search.results).toHaveLength(COMMIT_PAGE + 1);
});

it("discards late failures from a replaced reader", async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(gitApi, "getCommits").mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }))
    .mockResolvedValue([]);
  await act(async () => search.setApplied("old"));
  await act(async () => search.setApplied("new"));
  await act(async () => reject(new Error("Old query")));
  expect(close).toHaveBeenCalledOnce();
  expect(search.searchError).toBeUndefined();
  expect(search.results).toEqual([]);
});

it("asks for a corrected filter instead of offering to retry conflicting arguments", async () => {
  vi.spyOn(gitApi, "getCommits").mockRejectedValueOnce({ code: "conflictingHistoryFilters", message: "Invalid" });
  await act(async () => search.setApplied("regex:fix content:bug"));
  expect(search.searchError).toBe(t("git.ui.conflicting_history_filters"));
  expect(search.retry).toBeUndefined();
  await act(async () => search.setApplied(""));
  expect(search.searchingMode).toBe(false);
  expect(search.results).toBeNull();
  expect(close).toHaveBeenCalledOnce();
});
