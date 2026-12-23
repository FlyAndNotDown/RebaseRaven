// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { P4ChangePage } from "@/types/p4";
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
  await render("alice");
  expect(results.searching).toBe(false);
  await act(async () => finish({ changes: [], hasMore: true, scannedThrough: 10 }));
  expect(results.page).toBeNull();
});
