export type TaskResult<T> = { value: T } | { error: string };

/** One owner per job so cancellation can interrupt synchronous worker code. */
export function runWorkerTask<Input, Output>(
  create: () => Worker,
  input: Input,
  fallback: (input: Input) => Output,
  signal?: AbortSignal,
): Promise<Output> {
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let finished = false;
    function dispose() {
      finished = true;
      signal?.removeEventListener("abort", abort);
      worker?.terminate();
    }
    function abort() {
      dispose();
      reject(new DOMException("Cancelled", "AbortError"));
    }
    function local() {
      if (finished) return;
      dispose();
      try { resolve(fallback(input)); }
      catch (error) { reject(error); }
    }
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      worker = create();
      if (finished) {
        worker.terminate();
        return;
      }
      worker.onmessage = ({ data }: MessageEvent<TaskResult<Output>>) => {
        if (finished) return;
        // Treat an invalid reply like a deserialization error. Throwing in
        // this event callback would leave the caller's promise pending.
        if (!data || typeof data !== "object" || !("value" in data || "error" in data)) return local();
        dispose();
        if ("error" in data) reject(new Error(data.error));
        else resolve(data.value);
      };
      // Some embedded webviews cannot load module workers.
      worker.onerror = worker.onmessageerror = local;
      worker.postMessage(input);
    } catch {
      local();
    }
  });
}
