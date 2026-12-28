// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "@/test/deferred";
import { useOperationPreview } from "./use-operation-preview";

const value = { fingerprint: "reviewed", files: ["//depot/main/file"] };
const preview = vi.fn(async () => value);
const apply = vi.fn(async (_approved: typeof value) => {});
const close = vi.fn();
let actions: ReturnType<typeof useOperationPreview<typeof value>>;
let root: Root;

function Form({ workspace, valid }: { workspace: string; valid: boolean }) {
  const current = useOperationPreview({ key: workspace, valid, disabled: false, preview, apply, close });
  useLayoutEffect(() => { actions = current; });
  return null;
}
async function show(workspace: string, valid = true) {
  await act(() => root.render(<Form workspace={workspace} valid={valid} />));
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
  await show("one");
});
afterEach(async () => { await act(() => root.unmount()); });

it.each(["approved", "pending"])("revokes the %s preview if the target becomes unavailable", async state => {
  const result = deferred<typeof value>();
  preview.mockReturnValueOnce(result.promise);
  let pending: Promise<void> | undefined;
  await act(async () => { pending = actions.inspect(); });
  if (state === "approved") {
    await act(async () => { result.resolve(value); await pending; });
    expect(actions.approved).toBe(true);
  }
  await show("one", false);
  await show("one");
  await act(async () => { result.resolve(value); await pending; });
  expect(actions.approved).toBe(false);
  expect(actions.preview).toBeNull();
  await act(async () => { await actions.apply(); });
  expect(apply).not.toHaveBeenCalled();
});

it("does not restore finished results or errors when returning to an earlier workspace", async () => {
  await act(async () => { await actions.inspect(); });
  await show("two");
  await show("one");
  expect(actions.preview).toBeNull();
  preview.mockRejectedValueOnce(new Error("Read failed"));
  await act(async () => { await actions.inspect(); });
  expect(actions.error).toBe("Read failed");
  await show("two");
  await show("one");
  expect(actions.error).toBeNull();
});

it("blocks dismissal immediately after applying, before the next render", async () => {
  await act(async () => { await actions.inspect(); });
  const result = deferred<void>();
  apply.mockReturnValueOnce(result.promise);
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = actions.apply();
    actions.close();
  });
  expect(close).not.toHaveBeenCalled();
  await act(async () => { result.resolve(); await pending; });
  expect(close).toHaveBeenCalledOnce();
});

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
