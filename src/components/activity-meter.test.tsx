// @vitest-environment jsdom
import { listen } from "@tauri-apps/api/event";
import { workspaceApi } from "@/lib/workspace";
import { WorkspaceProvider } from "@/state/workspace-context";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { setLanguagePreference } from "@/i18n";
import { activityApi } from "@/lib/activity";
import { gitApi } from "@/lib/git";
import { defaultPrefs } from "@/lib/prefs";
import { GitProvider, useGitPick } from "@/state/git-context";
import { ActivityMeter } from "./activity-meter";
import { TooltipProvider } from "./ui/tooltip";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

const tabId = "p4:/workspace";
const otherTabId = "p4:/other";
function useModel() {
  return useGitPick(["activeTabId", "setActiveTab", "runActivity", "beginActivity", "endActivity"]);
}

function button(label: string) {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("cancels only the chosen activity, offers a retry, and keeps pending state on reopening", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLanguagePreference("en");
  vi.spyOn(activityApi, "reserve").mockResolvedValue({close: vi.fn(async () => {})});
  vi.spyOn(workspaceApi, "getPrefs").mockResolvedValue(defaultPrefs);
  vi.spyOn(workspaceApi, "listRecents").mockResolvedValue([]);
  vi.spyOn(workspaceApi, "loadSession").mockResolvedValue({
    openPaths: [],
    openRepos: [{ path: "/workspace", vcs: "perforce" }, { path: "/other", vcs: "perforce" }],
    active: tabId,
  });
  vi.spyOn(workspaceApi, "saveSession").mockResolvedValue();
  vi.spyOn(gitApi, "gitExecutables").mockResolvedValue({ pathGit: "/bin/git", active: "/bin/git" });
  const cancel = vi.spyOn(activityApi, "cancel").mockResolvedValueOnce(false).mockResolvedValue(true);
  let model!: ReturnType<typeof useModel>;
  function Harness() {
    const value = useModel();
    useLayoutEffect(() => { model = value; }, [value]);
    return <TooltipProvider><ActivityMeter /></TooltipProvider>;
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkspaceProvider><GitProvider><Harness /></GitProvider></WorkspaceProvider>));
    expect(model.activeTabId).toBe(tabId);

    const ids = new Map<string, string>();
    const finishes: (() => void)[] = [];
    let refresh!: string;
    const start = (label: string, tabId: string) => model.runActivity(label, undefined, id => {
      ids.set(label, id);
      return new Promise<void>(resolve => { finishes.push(resolve); });
    }, true, tabId);
    await act(async () => {
      void start("Getting latest", tabId);
      void start("Getting revision", tabId);
      void start("Another workspace", otherTabId);
      refresh = model.beginActivity("Refreshing", undefined, undefined, tabId);
    });
    const trigger = button("3 operations running")!;
    const progress = vi.mocked(listen).mock.calls.find(([name]) => name === "activity-progress")![1];
    const send = (value: number | null) => progress({
      event: "activity-progress", id: 1,
      payload: { id: ids.get("Getting latest"), line: "//depot/file#2 - updating /work/file", progress: value },
    });
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await act(async () => { send(0); await frame(); });
    expect(trigger.textContent).toBe("0%");
    await act(async () => { send(45); await frame(); });
    expect(trigger.textContent).toBe("45%");
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("Getting latest45%");
    await act(async () => { send(null); await frame(); });
    expect(trigger.textContent).toBe("");
    expect(button("Cancel Refreshing")).toBeNull();
    expect(button("Cancel Another workspace")).toBeNull();

    await act(async () => button("Cancel Getting latest")!.click());
    expect(cancel).toHaveBeenCalledExactlyOnceWith(ids.get("Getting latest"));
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith("Could not cancel the operation. Try again.");
    expect(button("Cancel Getting latest")?.disabled).toBe(false);

    await act(async () => {
      const stop = button("Cancel Getting latest")!;
      stop.click();
      stop.click();
    });
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(button("Cancelling: Getting latest")?.disabled).toBe(true);
    expect(button("Cancel Getting revision")?.disabled).toBe(false);
    await act(async () => trigger.click());
    await act(async () => trigger.click());
    expect(button("Cancelling: Getting latest")?.disabled).toBe(true);

    await act(async () => model.setActiveTab(otherTabId));
    expect(button("3 operations running")).toBeNull();
    await act(async () => button("Another workspace")!.click());
    expect(button("Cancel Getting revision")).toBeNull();
    expect(button("Cancel Another workspace")?.disabled).toBe(false);
    await act(async () => {
      finishes.forEach(finish => finish());
      model.endActivity(refresh);
    });
    expect(button("Another workspace")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
