// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { P4Provider, useP4 } from "./p4-context";
import { p4Api } from "@/lib/p4";
import { defaultPrefs } from "@/lib/prefs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setLanguagePreference } from "@/i18n";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/components/p4/p4-connection-dialog", () => ({ P4ConnectionDialog: () => null }));
const tab = { id: "p4:/workspace", kind: "repo", vcs: "perforce", path: "/workspace", name: "example" };
const model = {
  activeTab: tab, tabs: [tab], beginActivity: vi.fn(() => "activity"), endActivity: vi.fn(),
  runActivity: vi.fn(async (_label: string, _detail: string, run: (id: string) => Promise<unknown>) => run("activity")),
  setTabMeta: vi.fn(), retargetRepoTab: vi.fn(), refreshRecents: vi.fn(), prefs: { ...defaultPrefs, p4RefreshMinutes: 0 },
};
vi.mock("@/state/activity-context", () => ({ useActivityActions: () => model }));
vi.mock("@/state/workspace-context", () => ({ useWorkspacePick: () => model }));

let state: ReturnType<typeof useP4>, root: Root, host: HTMLDivElement;
const paths = ["//project/main/a.cpp", "//project/main/b.cpp"];
const order: string[] = [];

function Capture() {
  const value = useP4();
  useLayoutEffect(() => { state = value; });
  return null;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLanguagePreference("en");
  order.length = 0;
  const connection = { root: "/workspace", client: "example", port: "perforce.example.com:1666", user: "alice", charset: "", stream: "//project/main", server: "" };
  vi.spyOn(p4Api, "open").mockImplementation(async () => ({ status: "ready", connection: { ...connection }, pending: [] }));
  vi.spyOn(p4Api, "refreshPending").mockResolvedValue([]);
  vi.spyOn(p4Api, "listStreams").mockResolvedValue([]);
  vi.spyOn(p4Api, "newChange").mockImplementation(async () => { order.push("newChange"); return "501"; });
  vi.spyOn(p4Api, "reopen").mockImplementation(async () => { order.push("reopen"); });
  vi.spyOn(p4Api, "submit").mockImplementation(async () => { order.push("submit"); });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><P4Provider><Capture /></P4Provider></TooltipProvider>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("submits only the chosen files by moving them into a new changelist first", async () => {
  let done = false;
  await act(async () => { done = await state.submitFiles(paths, "Fix the crash"); });
  expect(done).toBe(true);
  expect(order).toEqual(["newChange", "reopen", "submit"]);
  expect(p4Api.newChange).toHaveBeenCalledWith(expect.anything(), "Fix the crash");
  expect(p4Api.reopen).toHaveBeenCalledWith(expect.anything(), "501", paths);
  expect(p4Api.submit).toHaveBeenCalledWith(expect.anything(), "501", "Fix the crash");
});

it("keeps the files in the new changelist and reports failure when the submit is rejected", async () => {
  vi.mocked(p4Api.submit).mockRejectedValueOnce(new Error("Merges pending."));
  let done = true;
  await act(async () => { done = await state.submitFiles(paths, "Fix the crash"); });
  expect(done).toBe(false);
  expect(order).toEqual(["newChange", "reopen"]);
  expect(p4Api.refreshPending).toHaveBeenCalled();
});

it("does not submit anything when the move into the new changelist fails", async () => {
  vi.mocked(p4Api.reopen).mockRejectedValueOnce(new Error("File is locked."));
  let done = true;
  await act(async () => { done = await state.submitFiles(paths, "Fix the crash"); });
  expect(done).toBe(false);
  expect(p4Api.submit).not.toHaveBeenCalled();
});

it("moves files into a new changelist without submitting", async () => {
  let done = false;
  await act(async () => { done = await state.placeInNewChange(paths, "Work in progress"); });
  expect(done).toBe(true);
  expect(order).toEqual(["newChange", "reopen"]);
  expect(p4Api.reopen).toHaveBeenCalledWith(expect.anything(), "501", paths);
});

it("ignores an empty selection or a blank description", async () => {
  await act(async () => {
    expect(await state.submitFiles([], "Fix")).toBe(false);
    expect(await state.submitFiles(paths, "   ")).toBe(false);
    expect(await state.placeInNewChange(paths, "")).toBe(false);
  });
  expect(p4Api.newChange).not.toHaveBeenCalled();
});
