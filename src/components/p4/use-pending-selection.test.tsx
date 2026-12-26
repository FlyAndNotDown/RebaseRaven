// @vitest-environment jsdom
import { act, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { usePendingSelection } from "./use-pending-selection";
import { rowKey } from "./p4-pending-files";

it("drops collapsed files from menus, range anchors and subsequent selections", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement("div"));
  const pending = ["1", "2"].map(id => ({
    id, status: "pending", user: "alice", client: "main", description: "", time: 0, shelved: false,
    files: ["a", "b"].map(name => ({
      depotPath: "//depot/" + id + name, localPath: "", action: "edit", rev: "1", status: "edit",
      binary: false, detail: "", shelved: false,
    })),
  }));
  const model = { pending, busy: false, pendingShelves: {}, placeFiles: vi.fn() };
  let selection!: ReturnType<typeof usePendingSelection>;
  function Probe({ expanded }: { expanded: string[] }) {
    selection = usePendingSelection(model, {
      openChanges: new Set(expanded), shelvedOpen: new Set(), setExpanded: vi.fn(), setShelvedOpen: vi.fn(),
    }, vi.fn());
    return null;
  }
  const render = (...expanded: string[]) => act(async () => root.render(<Probe expanded={expanded} />));
  const row = (change: string, name: string) => ({ change, path: "//depot/" + change + name, shelved: false });
  const first = row("1", "a"), second = row("2", "b");
  try {
    await render("1", "2");
    await act(async () => selection.pickFile({} as MouseEvent, first));
    await act(async () => selection.pickFile({ ctrlKey: true } as MouseEvent, second));
    expect(selection.openedSelection(selection.picked, first, "edit")).toHaveLength(2);
    await render("1");
    expect(selection.openedSelection(selection.picked, first, "edit")).toEqual([
      { change: "1", path: first.path, action: "edit" },
    ]);
    await render("1", "2");
    expect([...selection.picked]).toEqual([rowKey(first)]);
    await act(async () => selection.pickFile({ shiftKey: true } as MouseEvent, first));
    expect([...selection.picked]).toEqual([rowKey(first)]);
  } finally {
    await act(async () => root.unmount());
  }
});
