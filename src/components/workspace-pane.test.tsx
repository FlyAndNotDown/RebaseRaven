// @vitest-environment jsdom
import { act, Component, StrictMode, useState, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workspacePane } from "./workspace-pane";

vi.mock("./skeletons", () => ({ WorkspaceSkeleton: () => <span>Loading</span> }));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Counter() {
  const [value, setValue] = useState(0);
  return <button onClick={() => setValue(value + 1)}>{value}</button>;
}

it("shares a lazy import across tabs without sharing the mounted pane state", async () => {
  let finish!: (view: ComponentType) => void;
  const load = vi.fn(() => new Promise<ComponentType>(resolve => { finish = resolve; }));
  const Pane = workspacePane(load);
  expect(load).not.toHaveBeenCalled();
  await act(async () => root.render(<StrictMode><Pane /><Pane /></StrictMode>));
  expect(host.textContent).toBe("LoadingLoading");
  expect(load).toHaveBeenCalledOnce();
  await act(async () => finish(Counter));
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toBe("10");
  await act(async () => root.render(null));
  await act(async () => root.render(<Pane />));
  expect(host.textContent).toBe("0");
  expect(load).toHaveBeenCalledOnce();
});

it("does not mount an obsolete pane if its import completes after a switch", async () => {
  let finish!: (view: ComponentType) => void;
  const Pane = workspacePane(() => new Promise(resolve => { finish = resolve; }));
  const view = vi.fn(() => <span>History</span>);
  await act(async () => root.render(<Pane />));
  await act(async () => root.render(<span>Files</span>));
  await act(async () => finish(view));
  expect(view).not.toHaveBeenCalled();
  expect(host.textContent).toBe("Files");
  await act(async () => root.render(<Pane />));
  expect(host.textContent).toBe("History");
});

class Boundary extends Component<{ children: ReactNode }> {
  state = { message: "" };
  static getDerivedStateFromError(error: Error) { return { message: error.message }; }
  render() { return this.state.message || this.props.children; }
}

it("reports a failed import to the error boundary and retries on a later mount", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi.fn<() => Promise<ComponentType>>()
    .mockRejectedValueOnce(new Error("Import failed"))
    .mockResolvedValueOnce(Counter);
  const Pane = workspacePane(load);
  await act(async () => root.render(<Boundary><Pane /></Boundary>));
  expect(host.textContent).toBe("Import failed");
  await act(async () => root.render(<Boundary key="retry"><Pane /></Boundary>));
  expect(host.textContent).toBe("0");
  expect(load).toHaveBeenCalledTimes(2);
});
