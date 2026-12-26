// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitApi } from "@/lib/git";
import { defaultPrefs } from "@/lib/prefs";
import { workspaceApi } from "@/lib/workspace";
import { useP4PendingExpansion } from "./use-p4-pending-expansion";
import { useWorkspaceSelect, WorkspaceProvider } from "./workspace-context";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const project = "/work/project";
const stored = project + "/";
let root: Root;
let model: ReturnType<typeof useModel>;

function useModel() {
  const workspace = useWorkspaceSelect(state => state);
  const pending = useP4PendingExpansion(project, "default");
  return { ...workspace, pending };
}

function Probe() {
  const value = useModel();
  useLayoutEffect(() => { model = value; });
  return null;
}

async function mount() {
  await act(async () => root.render(<WorkspaceProvider><Probe /></WorkspaceProvider>));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  vi.spyOn(workspaceApi, "getPrefs").mockResolvedValue(defaultPrefs);
  vi.spyOn(workspaceApi, "listRecents").mockResolvedValue([]);
  vi.spyOn(workspaceApi, "loadSession").mockResolvedValue({
    openPaths: [project], active: project,
    historyRevs: { [stored]: ["main"] },
    historyExpanded: { [stored]: [] },
    p4PendingExpanded: { [stored]: ["change:42", "shelf:42"] },
  });
  vi.spyOn(workspaceApi, "saveSession").mockResolvedValue();
  vi.spyOn(gitApi, "gitExecutables").mockResolvedValue({ active: "git", pathGit: "git" });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps Git filters and a collapsed tree under one saved key across equivalent paths", async () => {
  await mount();
  expect(model.savedHistory(project)).toEqual({ revs: ["main"], expanded: [] });
  model.saveHistory(project, "revs", ["topic"]);
  expect(model.savedHistory(stored)).toEqual({ revs: ["topic"], expanded: [] });
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    historyRevs: { [stored]: ["topic"] },
  }));
});

it("keeps shelf expansion when updating changes through a different spelling of the root", async () => {
  await mount();
  expect([...model.pending.openChanges]).toEqual(["42"]);
  expect([...model.pending.shelvedOpen]).toEqual(["42"]);
  await act(async () => model.pending.setExpanded(() => new Set()));
  expect([...model.pending.openChanges]).toEqual([]);
  expect([...model.pending.shelvedOpen]).toEqual(["42"]);
  expect(workspaceApi.saveSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    p4PendingExpanded: { [stored]: ["shelf:42"] },
  }));
});
