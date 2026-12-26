import { useLayoutEffect, useMemo, useState } from "react";
import { createP4PreviewGate, p4DisplayError } from "@/lib/p4-operation-preview";
import { useDialogAction } from "../use-dialog-action";

interface PreviewOptions<T> {
  key: string;
  disabled: boolean;
  valid: boolean;
  preview: () => Promise<T>;
  apply: (value: T) => Promise<unknown>;
  close: () => void;
  formatError?: (error: unknown) => string;
}

export function useOperationPreview<T extends { fingerprint: string; files?: unknown[] }>(options: PreviewOptions<T>) {
  const { key, disabled, valid, formatError = p4DisplayError } = options;
  // Returning to a previously valid selection still requires a fresh review.
  const scope = useMemo(() => ({ key, valid }), [key, valid]);
  const { busy, blocked, run, isRunning } = useDialogAction<"browse" | "preview" | "apply">(scope, disabled);
  const [gate] = useState(createP4PreviewGate);
  const [result, setResult] = useState<{ scope: typeof scope; value: T } | null>(null);
  const [failure, setFailure] = useState<{ scope: typeof scope; message: string; apply: boolean } | null>(null);
  useLayoutEffect(() => () => gate.invalidate(), [gate, scope]);
  const preview = result?.scope === scope ? result.value : null;
  const approved = !!preview && preview.files?.length !== 0 && gate.accepts(key, preview.fingerprint);
  const error = failure?.scope === scope ? failure.message : null;

  function edit(update: () => void) {
    gate.invalidate();
    setResult(null);
    setFailure(null);
    update();
  }

  function close() {
    if (isRunning("apply")) return;
    gate.invalidate();
    options.close();
  }

  function fail(caught: unknown, apply = false) {
    setFailure({ scope, message: formatError(caught), apply });
  }

  function browse(select: () => Promise<string | null>, update: (path: string) => void) {
    return run("browse", select, path => { if (path) edit(() => update(path)); }, fail);
  }

  function inspect() {
    if (!valid) return;
    return run("preview", async () => {
      setFailure(null);
      setResult(null);
      const request = gate.begin(key);
      return { request, value: await options.preview() };
    }, ({ request, value }) => {
      if (gate.complete(request, value.fingerprint)) setResult({ scope, value });
    }, fail);
  }

  function apply() {
    if (!valid || !approved || !preview || !gate.accepts(key, preview.fingerprint)) return;
    return run("apply", () => {
      gate.invalidate();
      setFailure(null);
      return options.apply(preview);
    }, () => options.close(), caught => {
      if (preview.files) setResult(null);
      fail(caught, true);
    });
  }

  return { busy, blocked, error, applyFailed: !!error && failure?.apply, preview, approved, edit, close, browse, inspect, apply };
}
