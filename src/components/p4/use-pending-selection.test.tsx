// @vitest-environment jsdom
import { act, useLayoutEffect, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePendingSelection } from "./use-pending-selection";
import { rowKey } from "./p4-pending-files";

const row = (change: string, name: string) => ({ change, path: "//depot/" + change + name, shelved: false });
const first = row("1", "a"), second = row("2", "b");
const pending = ["1", "2"].map(id => ({
  id, status: "pending", user: "alice", client: "main", description: "", time: 0, shelved: false,
  files: ["a", "b"].map(name => ({
    depotPath: "//depot/" + id + name, localPath: "", action: "edit", rev: "1", status: "edit",
    binary: false, detail: "", shelved: false,
  })),
}));
const model = { pending, busy: false, pendingShelves: {}, placeFiles: vi.fn() };
const chooseFile = vi.fn();
let selection: ReturnType<typeof usePendingSelection>;
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let zone: HTMLDivElement;

function Probe({ expanded }: { expanded: string[] }) {
  const state = usePendingSelection({ ...model }, {
    openChanges: new Set(expanded), shelvedOpen: new Set(), setExpanded: vi.fn(), setShelvedOpen: vi.fn(),
  }, chooseFile);
  useLayoutEffect(() => { selection = state; });
  return <button onPointerDown={event => state.beginPointer(event, first)} />;
}

const render = (...expanded: string[]) => act(async () => root.render(<Probe expanded={expanded} />));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  model.busy = false;
  host = document.createElement("div");
  root = createRoot(host);
  zone = document.createElement("div");
  zone.dataset.drop = "open";
  zone.dataset.change = "2";
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => zone });
});

afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(document, "elementFromPoint");
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("drops collapsed files from menus, range anchors and subsequent selections", async () => {
  await render("1", "2");
  await act(async () => selection.pickFile({} as MouseEvent, first));
  await act(async () => selection.pickFile({ ctrlKey: true } as MouseEvent, second));
  expect(selection.openedSelection(selection.picked, first, pending[0].files[0])).toHaveLength(2);
  await render("1");
  expect(selection.openedSelection(selection.picked, first, pending[0].files[0])).toEqual([
    { change: "1", path: first.path, action: "edit", rev: "1" },
  ]);
  await render("1", "2");
  expect([...selection.picked]).toEqual([rowKey(first)]);
  await act(async () => selection.pickFile({ shiftKey: true } as MouseEvent, first));
  expect([...selection.picked]).toEqual([rowKey(first)]);
});

async function pointer(type: string, pointerId = 1, clientX = 20, buttons = 1) {
  const target = type === "pointerdown" ? host.querySelector("button")! : window;
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId, pointerType: "mouse", clientX, buttons, button: 0,
    }));
  });
}

async function drag() {
  await render("1", "2");
  await pointer("pointerdown", 1, 0);
  await pointer("pointermove");
  expect(selection.dragKind).toBe("open");
  expect(selection.dropTarget).toBe("open:2");
}

it.each(["blur", "pointercancel", "lost button"])("does not place files after %s", async (reason) => {
  document.body.style.cursor = "crosshair";
  document.body.style.userSelect = "text";
  await drag();
  if (reason === "blur") await act(async () => { window.dispatchEvent(new Event("blur")); });
  else if (reason === "lost button") await pointer("pointermove", 1, 40, 0);
  else await pointer("pointercancel");
  await pointer("pointerup");
  expect(model.placeFiles).not.toHaveBeenCalled();
  expect(selection.dragKind).toBeNull();
  expect(selection.dropTarget).toBeNull();
  expect(selection.didDrag.current).toBe(false);
  expect(document.body.style.cursor).toBe("crosshair");
  expect(document.body.style.userSelect).toBe("text");
});

it("keeps the initiating pointer in control and issues one placement on release", async () => {
  await drag();
  await pointer("pointerdown", 2, 0);
  await pointer("pointerup", 2);
  expect(model.placeFiles).not.toHaveBeenCalled();
  expect(selection.dragKind).toBe("open");
  await pointer("pointerup");
  await pointer("pointerup");
  expect(model.placeFiles).toHaveBeenCalledExactlyOnceWith([first], "2", false);
});

it("keeps the click guard scoped to the completed drag", async () => {
  vi.useFakeTimers();
  try {
    await drag();
    await pointer("pointerup");
    await act(async () => selection.pickFile({} as MouseEvent, second));
    expect(chooseFile).not.toHaveBeenCalled();
    await pointer("pointerdown", 1, 0);
    await pointer("pointermove");
    await act(async () => vi.runOnlyPendingTimers());
    expect(selection.didDrag.current).toBe(true);
    await pointer("pointercancel");
    await act(async () => selection.pickFile({} as MouseEvent, second));
    expect(chooseFile).toHaveBeenCalledExactlyOnceWith(second.change, second.path, second.shelved);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["busy", "collapsed", "removed target"])("ignores outdated drops when %s", async (reason) => {
  await drag();
  model.busy = reason === "busy";
  if (reason === "removed target") zone.dataset.change = "12";
  if (reason === "collapsed") await render("2");
  else await render("1", "2");
  await pointer("pointerup");
  expect(model.placeFiles).not.toHaveBeenCalled();
  expect(selection.dragKind).toBeNull();
});

it("leaves existing cursor and selection styles untouched on a click or unmount", async () => {
  document.body.style.cursor = "progress";
  document.body.style.userSelect = "text";
  await render("1", "2");
  await pointer("pointerdown", 1, 0);
  await pointer("pointermove", 1, 3);
  await pointer("pointerup");
  expect(document.body.style.cursor).toBe("progress");
  expect(document.body.style.userSelect).toBe("text");
  await drag();
  await act(async () => root.render(null));
  await pointer("pointerup");
  expect(model.placeFiles).not.toHaveBeenCalled();
  expect(document.body.style.cursor).toBe("progress");
  expect(document.body.style.userSelect).toBe("text");
});

it("does not overwrite styles changed by another control during a drag", async () => {
  await drag();
  document.body.style.cursor = "wait";
  document.body.style.userSelect = "all";
  await pointer("pointercancel");
  expect(document.body.style.cursor).toBe("wait");
  expect(document.body.style.userSelect).toBe("all");
});
