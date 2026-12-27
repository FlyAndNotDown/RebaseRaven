// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "@/test/deferred";
import { useDialogAction } from "./use-dialog-action";

let actions: ReturnType<typeof useDialogAction<"read" | "write">>;
let root: Root;
function Probe({ context, disabled }: { context: string; disabled: boolean }) {
  const current = useDialogAction<"read" | "write">(context, disabled);
  useLayoutEffect(() => { actions = current; });
  return null;
}
async function show(context: string, disabled = false) {
  await act(async () => root.render(<Probe context={context} disabled={disabled} />));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  await show("first");
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("invalidates a pending action between steps even when returning to the same context", async () => {
  const selection = deferred<string>();
  const write = vi.fn(), done = vi.fn(), failed = vi.fn();
  let pending!: Promise<void>;
  await act(async () => {
    pending = actions.run("read", async isCurrent => {
      const path = await selection.promise;
      if (isCurrent()) write(path);
    }, done, failed);
    await actions.run("write", write, done, failed);
  });
  expect(actions.busy).toBe("read");
  await show("second");
  await show("first");
  await act(async () => { selection.resolve("chosen"); await pending; });
  expect(write).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  expect(actions.blocked).toBe(false);
});

it("ignores disabled actions and releases the lock after a failure", async () => {
  const attempt = vi.fn().mockRejectedValueOnce("failed").mockResolvedValueOnce("ok");
  const done = vi.fn(), failed = vi.fn();
  await show("first", true);
  await act(async () => actions.run("write", attempt, done, failed));
  expect(attempt).not.toHaveBeenCalled();
  await show("first");
  await act(async () => actions.run("write", attempt, done, failed));
  expect(failed).toHaveBeenCalledExactlyOnceWith("failed");
  await act(async () => actions.run("write", attempt, done, failed));
  expect(done).toHaveBeenCalledExactlyOnceWith("ok");
});
