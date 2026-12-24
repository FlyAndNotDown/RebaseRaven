// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOperationPreview } from "./use-operation-preview";

const value = { fingerprint: "reviewed", files: ["//depot/main/file"] };
const preview = vi.fn(async () => value);
const apply = vi.fn(async (_approved: typeof value) => {});
const close = vi.fn();
let actions: ReturnType<typeof useOperationPreview<typeof value>>;
let root: Root;

function Form({ workspace }: { workspace: string }) {
  const current = useOperationPreview({ key: workspace, valid: true, disabled: false, preview, apply, close });
  useLayoutEffect(() => { actions = current; });
  return null;
}
async function show(workspace: string) {
  await act(() => root.render(<Form workspace={workspace} />));
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
  await show("one");
});
afterEach(async () => { await act(() => root.unmount()); });

it("ignores a late response even after switching back to the original workspace", async () => {
  let resolve!: (result: typeof value) => void;
  preview.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = actions.inspect();
    await actions.inspect();
  });
  expect(preview).toHaveBeenCalledOnce();
  await show("two");
  await show("one");
  await act(async () => { resolve(value); await pending; });
  expect(actions.preview).toBeNull();
  expect(actions.busy).toBeNull();
  await act(async () => { await actions.apply(); });
  expect(apply).not.toHaveBeenCalled();
});

it("requires a fresh nonempty preview after failure and accepts a single retry", async () => {
  preview.mockResolvedValueOnce({ ...value, files: [] });
  await act(async () => { await actions.inspect(); });
  expect(actions.approved).toBe(false);
  await act(async () => { await actions.inspect(); });
  apply.mockRejectedValueOnce(new Error("Workspace changed"));
  await act(async () => { await Promise.all([actions.apply(), actions.apply()]); });
  expect(apply).toHaveBeenCalledExactlyOnceWith(value);
  expect(actions.error).toBe("Workspace changed");
  expect(actions.approved).toBe(false);
  await act(async () => { await actions.apply(); });
  expect(apply).toHaveBeenCalledOnce();
  await act(async () => { await actions.inspect(); });
  expect(actions.applyFailed).toBe(false);
  await act(async () => { await actions.apply(); });
  expect(close).toHaveBeenCalledOnce();
});

it("does not close a replacement dialog when the old apply finishes", async () => {
  await act(async () => { await actions.inspect(); });
  let finish!: () => void;
  apply.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  let pending: Promise<void> | undefined;
  await act(async () => { pending = actions.apply(); });
  actions.close();
  expect(close).not.toHaveBeenCalled();
  await act(() => root.render(null));
  await show("two");
  await act(async () => { finish(); await pending; });
  expect(close).not.toHaveBeenCalled();
});
