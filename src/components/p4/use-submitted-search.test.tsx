// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { P4ChangePage } from "@/types/p4";
import { deferred } from "@/test/deferred";
import { useP4FilterOptions } from "./use-p4-filter-options";
import { useSubmittedSearch } from "./use-submitted-search";

const api = vi.hoisted(() => ({ listClients: vi.fn(), searchSubmitted: vi.fn() }));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => api }));
let root: Root;
let options: ReturnType<typeof useP4FilterOptions>;
let results: ReturnType<typeof useSubmittedSearch>;
function View({ user, query }: { user: string; query: string }) {
  const filters = useP4FilterOptions(user);
  const search = useSubmittedSearch(query, "project", {
    submittedUser: user, submittedClient: "", searchSubmitted: api.searchSubmitted,
  });
  useLayoutEffect(() => { options = filters; results = search; });
  return null;
}
async function render(user: string, query = "") {
  await act(() => root.render(<View user={user} query={query} />));
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.resetAllMocks();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(() => root.unmount()); vi.useRealTimers(); });

it("never replaces the selected user's clients with a slower response", async () => {
  let finish!: (clients: string[]) => void;
  api.listClients.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(["studio"]);
  await render("alice");
  options.ensureClients();
  await render("bob");
  await act(async () => options.ensureClients());
  await act(async () => finish(["other"]));
  expect(options.clients).toEqual(["studio"]);
  options.ensureClients();
  expect(api.listClients).toHaveBeenCalledTimes(2);
});

it("releases search busy state immediately and ignores an old page after clearing the query", async () => {
  let finish!: (page: P4ChangePage) => void;
  api.searchSubmitted.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render("alice", "file");
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(results.searching).toBe(true);
  const signal = api.searchSubmitted.mock.calls[0][4];
  expect(signal.aborted).toBe(false);
  await render("alice");
  expect(signal.aborted).toBe(true);
  expect(results.searching).toBe(false);
  await act(async () => finish({ changes: [], hasMore: true, scannedThrough: 10 }));
  expect(results.page).toBeNull();
});

it("stops sparse paging on filter replacement without cancelling the new search", async () => {
  const next = deferred<P4ChangePage>();
  api.searchSubmitted.mockResolvedValueOnce({ changes: [], hasMore: true, scannedThrough: 80 })
    .mockReturnValueOnce(next.promise).mockResolvedValue({ changes: [], hasMore: false, scannedThrough: 30 });
  await render("alice", "term");
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  const first = api.searchSubmitted.mock.calls[0][4];
  await act(async () => { void results.loadMore(); void results.loadMore(); });
  expect(api.searchSubmitted).toHaveBeenCalledTimes(2);
  expect(api.searchSubmitted).toHaveBeenLastCalledWith("term", 80, 40, 400, first);
  await render("bob", "term");
  expect(first.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  await act(async () => next.resolve({ changes: [], hasMore: true, scannedThrough: 57 }));
  expect(api.searchSubmitted).toHaveBeenCalledTimes(3);
  expect(api.searchSubmitted.mock.calls[2][4].aborted).toBe(false);
  expect(results.page?.scannedThrough).toBe(30);
  expect(results.searching).toBe(false);
});

it("retries only the failed search cursor after advancing through sparse matches", async () => {
  api.searchSubmitted.mockResolvedValueOnce({ changes: [], hasMore: true, scannedThrough: 100 })
    .mockResolvedValueOnce({ changes: [], hasMore: true, scannedThrough: 65 })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ changes: [], hasMore: false, scannedThrough: 1 });
  await render("alice", "term");
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  await act(async () => results.loadMore());
  expect(results.page?.scannedThrough).toBe(65);
  expect(results.failure?.error).toMatchObject({ message: "Offline" });
  expect(results.searching).toBe(false);
  await act(async () => results.failure!.retry());
  expect(api.searchSubmitted.mock.calls.map(([, before]) => before)).toEqual([null, 100, 65, 65]);
  expect(results.page?.hasMore).toBe(false);
  expect(results.failure).toBeNull();
});
