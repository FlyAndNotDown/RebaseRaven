import { useLayoutEffect, useRef, useState } from "react";
import { createP4PreviewGate, p4DisplayError } from "@/lib/p4-operation-preview";

/** Reject repeat clicks synchronously and ignore results from a previous dialog or workspace. */
export function useDialogAction<K extends string>(key: string, disabled: boolean) {
  const [busy, setBusy] = useState<K | null>(null);
  const running = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [key]);
  const blocked = disabled || busy !== null;

  async function run<T>(kind: K, task: () => Promise<T>, done: (value: T) => void, fail: (error: unknown) => void) {
    if (blocked || running.current) return;
    const owner = generation.current;
    running.current = true;
    setBusy(kind);
    try {
      const result = await task();
      if (owner === generation.current) done(result);
    } catch (error) {
      if (owner === generation.current) fail(error);
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  return { busy, blocked, run };
}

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
  const { busy, blocked, run } = useDialogAction<"browse" | "preview" | "apply">(key, disabled);
  const [gate] = useState(createP4PreviewGate);
  const [result, setResult] = useState<{ key: string; value: T } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string; apply: boolean } | null>(null);
  useLayoutEffect(() => () => gate.invalidate(), [gate, key]);
  const preview = result?.key === key ? result.value : null;
  const approved = !!preview && preview.files?.length !== 0 && gate.accepts(key, preview.fingerprint);
  const error = failure?.key === key ? failure.message : null;

  function edit(update: () => void) {
    gate.invalidate();
    setResult(null);
    setFailure(null);
    update();
  }

  function close() {
    if (busy === "apply") return;
    gate.invalidate();
    options.close();
  }

  function fail(caught: unknown, apply = false) {
    setFailure({ key, message: formatError(caught), apply });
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
      if (gate.complete(request, value.fingerprint)) setResult({ key, value });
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
