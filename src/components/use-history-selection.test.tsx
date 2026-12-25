// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useHistorySelection } from "./use-history-selection";

it("avoids walking the history for individual picks and scopes ranges to the branch filter", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement("div"));
  const read = vi.fn();
  const commits = ["a", "b", "c", "d"].map(id => ({ get id() { read(); return id; } }));
  const select = vi.fn(async () => {});
  const main = ["main"];
  let model!: ReturnType<typeof useHistorySelection>;
  function Probe({ revs, count }: { revs: string[]; count: number }) {
    model = useHistorySelection(commits.slice(0, count), revs, null, select);
    return null;
  }
  try {
    await act(async () => root.render(<Probe revs={main} count={3} />));
    await act(async () => model.selectRows("a", "single"));
    await act(async () => model.selectRows("c", "toggle"));
    expect(model.effectiveSelection).toEqual(["a", "c"]);
    expect(read).not.toHaveBeenCalled();
    await act(async () => root.render(<Probe revs={main} count={4} />));
    await act(async () => model.selectRows("a", "range"));
    expect(model.effectiveSelection).toEqual(["a", "b", "c"]);
    await act(async () => model.selectRows("d", "range"));
    expect(model.selectedCommits().map(commit => commit.id)).toEqual(["c", "d"]);
    await act(async () => root.render(<Probe revs={["other"]} count={4} />));
    expect(model.effectiveSelection).toEqual([]);
    await act(async () => model.selectRows("b", "range"));
    expect(model.effectiveSelection).toEqual(["b"]);
    expect(select.mock.calls).toEqual([["a"], ["b"]]);
  } finally {
    await act(async () => root.unmount());
  }
});
