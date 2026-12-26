// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { button, click, dialog, input } from "@/test/dialog";
import { deferred } from "@/test/deferred";
import { fillText, pressKey } from "@/test/input";
import { stubResizeObserver } from "@/test/resize-observer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { P4Connection } from "@/types/p4";
import { P4OperationDialog } from "./p4-operation-dialog";
import { P4IntegrationDialog } from "./p4-integration-dialog";
import { P4StreamDialog } from "./p4-stream-dialog";

const connection: P4Connection = {
  root: "/sample", client: "project", user: "alice", port: "example.invalid:1666", stream: null, charset: "", server: "",
};
const change = { id: "42", client: connection.client, user: connection.user };
const file = { path: "/sample/name ", depotPath: "//depot/main/name ", action: "edit" };
const review = { fingerprint: "reviewed", files: [file] };
const single = { fingerprint: "single", output: "1 change", target: file.path };
const close = vi.fn();
const browse = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: browse }));
vi.mock("@/state/p4-context", () => ({ useP4Pick: () => p4 }));

function workspace() {
  return {
    connection, selectedChange: change.id, pending: [change], busy: false, setView: vi.fn(),
    specs: { list: vi.fn().mockResolvedValue({ items: [], truncated: false }) },
    listStreams: vi.fn().mockResolvedValue([
      { path: "//depot/main", parent: "none", kind: "mainline" },
      { path: "//depot/dev", parent: "//depot/main", kind: "development" },
      { path: "//depot/topic", parent: "//depot/dev", kind: "development" },
    ]),
    previewStream: vi.fn().mockResolvedValue(review), applyStream: vi.fn(),
    previewIntegration: vi.fn().mockResolvedValue(review), applyIntegration: vi.fn(),
    previewIntegrate: vi.fn().mockResolvedValue(single), applyIntegrate: vi.fn(),
    previewUndo: vi.fn().mockResolvedValue(single), applyUndo: vi.fn(),
  };
}

let p4: ReturnType<typeof workspace>;
let root: Root;
const undo = () => <P4OperationDialog operation="undo" path={file.path} depot={false} onClose={close} />;
const integration = () => <P4IntegrationDialog initial={{ source: "//depot/main/..." }} onClose={close} />;
const stream = () => <P4StreamDialog onClose={close} />;
async function show(form: ReactNode) {
  await act(async () => root.render(<TooltipProvider>{form}</TooltipProvider>));
}
async function enter(suffix: string, value: string) {
  await fillText(dialog().querySelector<HTMLInputElement>(`input[id$="-${suffix}"]`)!, value);
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubResizeObserver();
  setLanguagePreference("en");
  vi.clearAllMocks();
  p4 = workspace();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["Integrate", integration],
  ["Merge down", stream],
  ["Open undo changes", undo],
] as const)("requires a fresh preview after losing access to a changelist for %s", async (label, form) => {
  if (form === stream) p4.connection = { ...connection, stream: "//depot/dev" };
  await show(form());
  if (form === undo) await enter("revision", "3");
  await click("Preview");
  const submit = () => [...dialog().querySelectorAll("button")].filter(item => item.textContent === label).at(-1)!;
  expect(submit().disabled).toBe(false);
  p4.pending = [{ ...change, client: "other" }];
  await show(form());
  expect(button("Preview").disabled).toBe(true);
  expect(submit().disabled).toBe(true);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("no longer available");
  p4.pending = [change];
  await show(form());
  expect(button("Preview").disabled).toBe(false);
  expect(submit().disabled).toBe(true);
});

it("validates exact revision ranges and rejects values outside the native unsigned range", async () => {
  await show(undo());
  await click("Revision range");
  await enter("from", "9007199254740993");
  await enter("to", "9007199254740992");
  expect(button("Preview").disabled).toBe(true);
  await enter("to", "18446744073709551616");
  expect(button("Preview").disabled).toBe(true);
  await enter("to", "18446744073709551615");
  await click("Preview");
  expect(p4.previewUndo).toHaveBeenCalledExactlyOnceWith({
    changeId: "42", path: file.path, selector: { mode: "range", from: "9007199254740993", to: "18446744073709551615" },
  });
  await click("Changelist");
  expect(button("Open undo changes").disabled).toBe(true);
  await enter("revision", " 91 ");
  await click("Preview");
  await click("Open undo changes");
  expect(p4.applyUndo).toHaveBeenCalledExactlyOnceWith({
    changeId: "42", path: file.path, selector: { mode: "changelist", change: "91" },
  }, single);
  expect(close).toHaveBeenCalledOnce();
});

it("uses a browsed file target and invalidates the exact preview on edits and stale writes", async () => {
  await show(<P4OperationDialog operation="integrate" path={file.depotPath} depot onClose={close} />);
  expect(button("Preview").disabled).toBe(true);
  browse.mockResolvedValueOnce(file.path);
  await click("Browse");
  await click("Preview");
  expect(p4.previewIntegrate).toHaveBeenCalledExactlyOnceWith({
    source: file.depotPath, target: file.path, changeId: "42", range: null,
  });
  await enter("target", file.path.trim());
  expect(button("Integrate file").disabled).toBe(true);
  await click("Preview");
  p4.applyIntegrate.mockRejectedValueOnce({ code: "staleReview", message: "Stale" });
  await click("Integrate file");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("workspace changed");
  expect(button("Integrate file").disabled).toBe(true);
  expect(close).not.toHaveBeenCalled();
});

it("counts zero, one and multiple files in the integration preview", async () => {
  await show(integration());
  const heading = () => [...dialog().querySelectorAll("p")].find(item => item.textContent.startsWith("Preview ·"))?.textContent;
  expect(heading()).toBe("Preview · 0 files");
  await click("Preview");
  expect(heading()).toBe("Preview · 1 file");
  p4.previewIntegration.mockResolvedValueOnce({ ...review, files: [file, { ...file, path: "/sample/second" }] });
  await click("Preview");
  expect(heading()).toBe("Preview · 2 files");
});

it("offers recovery even when integration fails without diagnostics", async () => {
  await show(integration());
  await click("Preview");
  p4.applyIntegration.mockRejectedValueOnce(new Error(""));
  await click("Integrate");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Perforce command failed");
  expect(button("Review pending files").disabled).toBe(false);
  expect(button("Integrate").disabled).toBe(true);
});

it("opens pending files for review after a partially failed integration", async () => {
  await show(integration());
  await input("p4-integration-source", "//depot/dev/...");
  await click("Preview");
  p4.applyIntegration.mockRejectedValueOnce(new Error("Partial integration"));
  await click("Integrate");
  expect(p4.applyIntegration).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    source: "//depot/dev/...", target: "//project/...", changeId: "42",
  }), review);
  expect(button("Integrate").disabled).toBe(true);
  await click("Review pending files");
  expect(p4.setView).toHaveBeenCalledExactlyOnceWith("pending");
  expect(close).toHaveBeenCalledOnce();
});

it("offers only owned targets and requires review after changing the destination", async () => {
  p4.pending = [change, { ...change, id: "43" }, { ...change, id: "44", user: "other" }, change];
  await show(integration());
  await click("Preview");
  expect(button("Integrate").disabled).toBe(false);
  await pressKey(button("Open changes in pending changelist"), "Enter");
  const options = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(options.map(item => item.textContent)).toEqual(["Default changelist", "42", "43"]);
  await act(async () => options[2].click());
  expect(button("Integrate").disabled).toBe(true);
  await click("Preview");
  expect(p4.previewIntegration).toHaveBeenLastCalledWith(expect.objectContaining({ changeId: "43" }));
});

async function searchMappings() {
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
}
const filter = () => document.querySelector<HTMLInputElement>('input[aria-label="Filter by name"]')!;
const mappingItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

it("clears failed branch searches when the same filter succeeds after a retry", async () => {
  vi.useFakeTimers();
  p4.specs.list.mockRejectedValueOnce(new Error("Search failed"))
    .mockResolvedValueOnce({ items: [{ name: "release" }], truncated: true });
  await show(integration());
  await click("Branch mappings");
  await searchMappings();
  await pressKey(button("Branch mapping"), "Enter");
  expect(document.body.textContent).toContain("Search failed");
  await fillText(filter(), "s");
  await fillText(filter(), "");
  await searchMappings();
  expect(p4.specs.list).toHaveBeenCalledTimes(2);
  expect(p4.specs.list).toHaveBeenLastCalledWith("branch", "", "");
  expect(mappingItems().map(item => item.textContent)).toEqual(["release"]);
  expect(document.body.textContent).not.toContain("Search failed");
  expect(document.body.textContent).toContain("Showing the first 200 results");
  await act(async () => mappingItems()[0].click());
  await act(async () => dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  await click("Preview");
  expect(p4.previewIntegration).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    method: "branch", branch: "release", reverse: true,
  }));
});

it("hides prior mapping results during repeated searches and discards late responses", async () => {
  vi.useFakeTimers();
  const late = deferred<unknown>();
  p4.specs.list.mockResolvedValueOnce({ items: [{ name: "old" }], truncated: false })
    .mockReturnValueOnce(late.promise);
  await show(integration());
  await click("Branch mappings");
  await searchMappings();
  await pressKey(button("Branch mapping"), "Enter");
  expect(mappingItems().map(item => item.textContent)).toEqual(["old"]);
  await fillText(filter(), "new");
  await searchMappings();
  await fillText(filter(), "");
  expect(mappingItems()).toHaveLength(0);
  await searchMappings();
  await act(async () => late.reject(new Error("Late failure")));
  expect(document.body.textContent).toContain("No matching objects");
  expect(document.body.textContent).not.toContain("Late failure");
});
