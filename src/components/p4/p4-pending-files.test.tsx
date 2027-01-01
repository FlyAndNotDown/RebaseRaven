// @vitest-environment jsdom
import { stubResizeObserver } from "@/test/resize-observer";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ContextMenuContent, ContextMenuItem } from "@/components/ui/context-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { PendingDragFile } from "@/state/p4-mutations";
import { changeFilePaths } from "./p4-path-labels";
import { PendingFiles, indexPendingRows, rowKey, type PendingFile } from "./p4-pending-files";

const files: PendingFile[] = ["edit", "add", "delete"].map((action, index) => ({
  action, rev: String(index + 1), depotPath: `//depot/file-${index}`, status: "", detail: "", shelved: false,
}));
const changeId = "52";
const drag = (entry: PendingFile): PendingDragFile => ({ path: entry.depotPath, change: changeId, shelved: entry.shelved });

it("prefixes repeated file names with the shortest distinct path", () => {
  const paths = ["ui/index.ts", "renderer/index.ts", "lib/ui/index.ts", "ui/panel.ts"]
    .map(name => ({ depotPath: "//main/" + name }));
  const labels = changeFilePaths(paths);
  expect(paths.map(file => labels.get(file.depotPath))).toEqual(["main/ui/index.ts", "renderer/index.ts", "lib/ui/index.ts", undefined]);
});

it.each([["52", 1000, 0], ["default", 4096, 2]] as const)("windows change %s and selects its last file", async (id, size, action) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  stubResizeObserver();
  const viewport = document.createElement("div");
  const host = document.createElement("div");
  viewport.append(host);
  document.body.append(viewport);
  Object.defineProperty(viewport, "clientHeight", { value: 240 });
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this === viewport ? 0 : 64 - viewport.scrollTop, 400, 240);
  });
  const root = createRoot(host);
  const many = Array.from({ length: size }, (_, index) => ({ ...files[action], depotPath: `//depot/file-${index}` }));
  const select = vi.fn();
  try {
    await act(async () => root.render(<TooltipProvider><PendingFiles
      viewport={viewport} changeId={id} files={many} picked={new Set()}
      selectedPath={null} selectedShelved={false} className="" onSelect={select} onPointerDown={() => {}}
    /></TooltipProvider>));
    expect(host.querySelectorAll("button").length).toBeLessThan(100);
    expect(host.textContent).not.toContain("file-" + (size - 1));
    await act(async () => {
      viewport.scrollTop = 24 * (size - 10) + 64;
      viewport.dispatchEvent(new Event("scroll"));
    });
    const last = [...host.querySelectorAll("button")].find(button => button.textContent === "file-" + (size - 1));
    expect(last).toBeDefined();
    await act(async () => last!.click());
    expect(select).toHaveBeenCalledWith(expect.anything(), "//depot/file-" + (size - 1));
  } finally {
    await act(async () => root.unmount());
    viewport.remove();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("creates a file's context menu only when opened and preserves its multi-file selection", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const picked = new Set([rowKey(drag(files[0])), rowKey(drag(files[1]))]);
  const { openedSelection } = indexPendingRows([{ id: changeId, files }]);
  const apply = vi.fn();
  const menu = vi.fn((entry: PendingFile, target: PendingDragFile) => {
    const targets = openedSelection(picked, target, entry);
    return <ContextMenuContent><ContextMenuItem onSelect={() => apply(targets)}>Apply</ContextMenuItem></ContextMenuContent>;
  });
  try {
    await act(async () => root.render(<TooltipProvider><PendingFiles changeId={changeId} files={files} picked={picked}
      selectedPath={null} selectedShelved={false} className="" onSelect={() => {}} onPointerDown={() => {}} menu={menu} /></TooltipProvider>));
    expect(menu).not.toHaveBeenCalled();
    await act(async () => { host.querySelectorAll("button")[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    expect(menu.mock.calls.length).toBeGreaterThan(0);
    expect(menu.mock.calls.every(([entry]) => entry === files[1])).toBe(true);
    const item = document.querySelector<HTMLElement>('[role="menuitem"]');
    expect(item).not.toBeNull();
    await act(async () => item!.click());
    expect(apply).toHaveBeenCalledWith([
      { change: changeId, path: files[0].depotPath, action: "edit", rev: "1" },
      { change: changeId, path: files[1].depotPath, action: "add", rev: "2" },
    ]);
    expect(openedSelection(picked, drag(files[2]), files[2]))
      .toEqual([{ change: changeId, path: files[2].depotPath, action: "delete", rev: "3" }]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("shares a single viewport budget across 100 expanded groups of 79 files", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect = disconnect; });
  const viewport = document.createElement("div");
  const host = document.createElement("div");
  viewport.append(host);
  Object.defineProperty(viewport, "clientHeight", { value: 240 });
  const root = createRoot(host);
  const stride = 79 * 24 + 32;
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const group = Number(this.parentElement?.dataset.group ?? 0);
    return new DOMRect(0, this === viewport ? 0 : group * stride + 32 - viewport.scrollTop, 400, 240);
  });
  try {
    await act(async () => root.render(<TooltipProvider>{Array.from({ length: 100 }, (_, group) =>
      <div key={group} data-group={group}><PendingFiles viewport={viewport} changeId={String(group)}
        files={Array.from({ length: 79 }, (_, i) => ({ ...files[0], depotPath: "//depot/" + group + "-" + i }))}
        picked={new Set()} selectedPath={null} selectedShelved={false} className="" onSelect={vi.fn()} onPointerDown={vi.fn()} /></div>
    )}</TooltipProvider>));
    expect(host.textContent).toContain("0-0");
    expect(host.querySelectorAll("button").length).toBeLessThanOrEqual(34);
    await act(async () => {
      viewport.scrollTop = stride * 100 - 240;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(host.textContent).toContain("99-78");
    expect(host.querySelectorAll("button").length).toBeLessThanOrEqual(34);
  } finally {
    await act(async () => root.unmount());
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalledOnce();
});
