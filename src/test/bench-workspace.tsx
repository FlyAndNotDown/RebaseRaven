// Browser-only workload. No desktop entry point imports this module.
import { mockIPC } from "@tauri-apps/api/mocks";
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PendingFiles } from "@/components/p4/p4-pending-files";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Workspace } from "@/components/workspace";
import { defaultPrefs } from "@/lib/prefs";
import { GitProvider, useGitPick } from "@/state/git-context";
import { snapshot } from "@/state/snapshot-fixture";
import { WorkspaceProvider } from "@/state/workspace-context";
import { WorkspaceNavigationProvider } from "@/state/workspace-navigation";
import type { CommitSummary, FileSource } from "@/types/git";
import "@/index.css";

const paths = ["/sample/first", "/sample/second"];
const files = Array.from({ length: 10_000 }, (_, i) => ({
  path: `item-${i}.txt`, oldPath: null, kind: "modified" as const, staged: false,
}));
const pending = files.map(file => ({
  depotPath: "//project/" + file.path, rev: "1", action: "edit", status: "edit", detail: "", shelved: false,
}));
const lines = Array.from({ length: 4000 }, (_, i) => ({
  kind: "add", content: `Sample line ${i}`, oldLineno: null, newLineno: i + 1,
}));
const commits: CommitSummary[] = Array.from({ length: 100_000 }, (_, i) => ({
  id: String(i), shortId: String(i), summary: `Revision ${i}`, body: "", authorName: "Example",
  authorEmail: "dev@example.invalid", timestamp: 1_600_000_000 - i,
  parents: i < 99_999 ? [String(i + 1)] : [], refs: [], onCurrentBranch: true, onTrackingBranch: false,
}));

mockIPC((command, args) => {
  const { path } = (args ?? {}) as { path?: string };
  switch (command) {
    case "get_prefs": return { ...defaultPrefs, analyticsEnabled: false, autoFetchMinutes: 0, gitAvatarProvider: "builtin" };
    case "list_submodules":
    case "list_worktrees":
    case "list_recents": return [];
    case "load_session": return { openPaths: paths, active: paths[0] };
    case "git_executables": return { active: "git" };
    case "open_repository": {
      const data = snapshot({ status: { staged: [], unstaged: files } });
      data.repo.path = path!;
      return data;
    }
    case "open_git_reader": return 1;
    case "get_git_diff": {
      const { source } = args as { source: FileSource };
      return {
        path: source.path, oldPath: null, binary: false, truncated: true,
        lines: [{ ...lines[0], content: `Preview of ${source.path}` }, ...lines.slice(1)],
      };
    }
    case "get_branches": return snapshot().branches;
    case "get_commits": return commits;
  }
}, { shouldMockEvents: true });

function Workload() {
  const { activeTabId, setActiveTab, selectChange, setView } = useGitPick([
    "activeTabId", "setActiveTab", "selectChange", "setView",
  ]);
  const [showPending, setPending] = useState(false);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [selected, select] = useState<string | null>(null);
  useLayoutEffect(() => {
    controls = {
      switchTo: index => setActiveTab("repo:" + paths[index]),
      preview: index => selectChange(files[index].path, false),
      history: () => setView("history"),
      pending: () => setPending(true),
    };
  });
  if (!showPending) return <div className="h-full" data-tab={activeTabId}><Workspace key={activeTabId} /></div>;
  return <div className="h-full overflow-auto" ref={setViewport}>
    <PendingFiles changeId="default" files={pending} viewport={viewport} picked={new Set()}
      selectedPath={selected} selectedShelved={false} className="" onPointerDown={() => {}}
      onSelect={(_, path) => select(path)} />
  </div>;
}

let controls: {
  switchTo: (index: number) => void;
  preview: (index: number) => Promise<void>;
  history: () => void;
  pending: () => void;
};
const host = document.getElementById("root")!;
const root = createRoot(host);
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const results: Record<string, number> = {};
function sampleHeap(label: string) {
  const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  if (heap) console.info(label, heap.usedJSHeapSize, "JS heap bytes");
}
async function measure(name: string, start: () => void, ready: () => boolean) {
  const time = performance.now();
  start();
  while (!ready()) {
    if (performance.now() - time > 15_000) throw new Error(`Timed out waiting for ${name}`);
    await frame();
  }
  await frame();
  results[name] = Math.round(performance.measure(name, { start: time }).duration);
}

async function run() {
  const changesReady = () => !!host.querySelector("textarea") && host.textContent?.includes(files[0].path) === true;
  await measure("Mount 10k changes", () => root.render(
    <TooltipProvider><WorkspaceProvider><GitProvider><WorkspaceNavigationProvider><Workload /></WorkspaceNavigationProvider></GitProvider></WorkspaceProvider></TooltipProvider>,
  ), changesReady);
  sampleHeap("After mount");
  for (const index of [1, 0]) {
    await measure(index ? "Switch to unopened tab" : "Return to loaded tab", () => controls.switchTo(index),
      () => host.firstElementChild?.getAttribute("data-tab") === "repo:" + paths[index] && changesReady());
  }
  await measure("Show 4k diff lines", () => void controls.preview(0), () => !!host.textContent?.includes(`Preview of ${files[0].path}`));
  await measure("Switch files 20 times", () => {
    for (let i = 1; i <= 20; i++) void controls.preview(i);
  }, () => !!host.textContent?.includes(`Preview of ${files[20].path}`));
  sampleHeap("After file switches");
  await measure("Show 100k preloaded commits", controls.history, () => !!host.querySelector('[title="Revision 0"]'));
  const list = host.querySelector('[title="Revision 0"]')!.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const intervals: number[] = [];
  let last = await frame();
  const scrollStart = last;
  for (let i = 1; i <= 60; i++) {
    list.scrollTop = (list.scrollHeight - list.clientHeight) * i / 60;
    const now = await frame();
    intervals.push(now - last);
    last = now;
  }
  performance.measure("Scroll history", { start: scrollStart, end: last });
  await measure("Settle on last commit", () => { list.scrollTop = list.scrollHeight; },
    () => !!host.querySelector('[title="Revision 99999"]'));
  sampleHeap("After history scroll");
  results["Scroll frame interval p95"] = Math.round(intervals.sort((a, b) => a - b)[56]);
  await measure("Show 10k pending files", controls.pending, () => !!host.querySelector("button.cursor-grab"));
  await measure("Select pending file", () => host.querySelector<HTMLButtonElement>("button.cursor-grab")!.click(),
    () => !!host.querySelector("button.cursor-grab.bg-muted"));
  sampleHeap("After pending selection");
  console.table(results);
  root.unmount();
  const output = document.createElement("pre");
  output.textContent = Object.entries(results).map(([name, ms]) => `${name}  ${ms} ms`).join("\n");
  host.append(output);
}

void run().catch(error => {
  console.error(error);
  root.unmount();
  host.textContent = String(error);
});
