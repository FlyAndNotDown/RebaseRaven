// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { deferred } from "@/test/deferred";
import { fillText } from "@/test/input";
import { P4RevisionPicker } from "./p4-revision-picker";

const actions = vi.hoisted(() => ({
  connection: { client: "studio", user: "alice" },
  api: { submitted: vi.fn(), listSpecs: vi.fn(), listClients: vi.fn() },
  select: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => actions }));
vi.mock("@/lib/p4", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/p4")>(),
  p4Api: actions.api,
}));

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  actions.connection = { client: "studio", user: "alice" };
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function page(numbers: number[], cursor: number | null = null) {
  return {
    changes: numbers.map(id => ({ id: String(id), description: `Change ${id}\nMore details` })),
    scannedThrough: cursor,
    hasMore: cursor !== null,
  };
}

async function render(kind: "changelist" | "label" | "workspace" = "changelist") {
  await act(async () => root.render(<P4RevisionPicker kind={kind} onSelect={actions.select} onClose={actions.close} />));
}

async function search(query: string) {
  await fillText(document.querySelector("input")!, query);
}

async function advance() {
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
}

function button(label: string) {
  return [...document.querySelectorAll("button")].find(node => node.textContent === label);
}

async function click(label: string) {
  const node = button(label);
  expect(node, `Missing button ${label}`).toBeDefined();
  await act(async () => node!.click());
}

it("drops previous paging controls before a new search can use the wrong cursor", async () => {
  actions.api.submitted.mockResolvedValueOnce(page([120], 100)).mockResolvedValueOnce(page([150]));
  await render();
  await advance();
  expect(button("Load more")).toBeDefined();
  await search("150");
  expect(button("Load more")).toBeUndefined();
  expect(document.body.textContent).not.toContain("No matches");
  await advance();
  expect(actions.api.submitted).toHaveBeenLastCalledWith(actions.connection, null,
    { user: "", client: "", query: "150", before: null, limit: 50, scanLimit: 500 }, expect.any(AbortSignal));
  await click("#150Change 150");
  expect(actions.select).toHaveBeenCalledExactlyOnceWith("150");
  expect(actions.close).toHaveBeenCalledOnce();
});

it("ignores overlap and stops when the server repeats a scan cursor", async () => {
  actions.api.submitted.mockResolvedValueOnce(page([120, 100], 100))
    .mockResolvedValueOnce(page([100, 90, 90], 100));
  await render();
  await advance();
  await click("Load more");
  expect(button("Load more")?.disabled).toBe(true);
  await advance();
  expect(button("Load more")).toBeUndefined();
  expect(document.body.textContent?.match(/#\d+/g)).toEqual(["#120", "#100", "#90"]);
});

it("retains matches and retries the same page after a failed scan", async () => {
  actions.api.submitted.mockResolvedValueOnce(page([70], 65))
    .mockRejectedValueOnce(new Error("Lookup failed")).mockResolvedValueOnce(page([61]));
  await render();
  await advance();
  await click("Load more");
  await advance();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Lookup failed");
  expect(button("#70Change 70")).toBeDefined();
  await click("Retry");
  await advance();
  expect(actions.api.submitted.mock.calls.map(args => args[2].before)).toEqual([null, 65, 65]);
  expect(document.body.textContent?.match(/#\d+/g)).toEqual(["#70", "#61"]);
});

it("ignores an older response even when returning to the original filter", async () => {
  const old = deferred<ReturnType<typeof page>>();
  actions.api.submitted.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([22]));
  await render();
  await advance();
  const signal = actions.api.submitted.mock.calls[0][3];
  expect(signal.aborted).toBe(false);
  await search("test");
  expect(signal.aborted).toBe(true);
  await search("");
  await advance();
  await act(async () => old.resolve(page([11], 10)));
  expect(button("#22Change 22")).toBeDefined();
  expect(button("#11Change 11")).toBeUndefined();
  expect(actions.api.submitted).toHaveBeenCalledTimes(2);
});

it("never offers a stale selection from another connection or revision kind", async () => {
  actions.api.submitted.mockResolvedValueOnce(page([30], 20)).mockResolvedValueOnce(page([50]));
  actions.api.listSpecs.mockResolvedValueOnce({ items: [{ name: "release", description: "\nShipped\nFull notes" }] });
  await render();
  await advance();
  actions.connection = { client: "next", user: "alice" };
  await render();
  expect(button("#30Change 30")).toBeUndefined();
  await advance();
  expect(button("#50Change 50")).toBeDefined();
  await render("label");
  expect(document.body.textContent).not.toContain("Change 50");
  await advance();
  await click("releaseShipped");
  expect(actions.select).toHaveBeenCalledExactlyOnceWith("release");
});

it("filters the connected user's workspaces locally and keeps the selected spelling", async () => {
  const clients = deferred<string[]>();
  actions.api.listClients.mockReturnValueOnce(clients.promise);
  await render("workspace");
  await advance();
  await search("ART");
  await advance();
  expect(actions.api.listClients).toHaveBeenCalledExactlyOnceWith(actions.connection, "alice");
  await act(async () => clients.resolve(["Artist", "Code"]));
  expect(button("Code")).toBeUndefined();
  await search("unmatched");
  expect(document.body.textContent).toContain("No matches");
  await search("art");
  await advance();
  expect(actions.api.listClients).toHaveBeenCalledOnce();
  expect(button("Code")).toBeUndefined();
  await click("Artist");
  expect(actions.select).toHaveBeenCalledExactlyOnceWith("Artist");
});

it("bounds large workspace lists and keeps keyboard entry points as results change", async () => {
  actions.api.listClients.mockResolvedValue(Array.from({ length: 5000 }, (_, i) => `item-${i}`));
  await render("workspace");
  await advance();
  const viewport = button("item-0")!.parentElement!;
  expect(viewport.querySelectorAll("button").length).toBeLessThan(50);
  expect(button("item-4999")).toBeDefined();
  expect(button("item-4998")).toBeUndefined();
  await act(async () => {
    viewport.scrollTop = 4996 * 32;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(button("item-0")).toBeDefined();
  expect(button("item-4998")).toBeDefined();
  await search("item-1234");
  expect(button("item-4999")).toBeUndefined();
  await click("item-1234");
  expect(actions.select).toHaveBeenCalledExactlyOnceWith("item-1234");
});

it("retries workspace lookup and reloads names when the owner changes", async () => {
  actions.api.listClients.mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(["Artist"]).mockResolvedValueOnce(["Engineer"]);
  await render("workspace");
  await advance();
  await click("Retry");
  await advance();
  expect(button("Artist")).toBeDefined();
  actions.connection = { ...actions.connection, user: "bob" };
  await render("workspace");
  expect(button("Artist")).toBeUndefined();
  await advance();
  expect(actions.api.listClients).toHaveBeenLastCalledWith(actions.connection, "bob");
  expect(button("Engineer")).toBeDefined();
});
