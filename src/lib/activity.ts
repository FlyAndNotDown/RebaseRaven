import { Resource, invoke } from "@tauri-apps/api/core";

export const activityApi = {
  reserve: async (id: string): Promise<Pick<Resource, "close">> => new Resource(await invoke<number>("reserve_activity", {id})),
  cancel: (id: string) => invoke<boolean>("cancel_activity", {id}),
};

export async function withActivityReservation<T>(id: string | null, run: () => Promise<T>): Promise<T> {
  if (id === null) return run();
  const reservation = await activityApi.reserve(id);
  try {
    return await run();
  } finally {
    // The command has already settled. A closed native handle must not turn
    // an accepted write into a retry or hide the original command error.
    try { await reservation.close(); } catch { /* Already released or disconnected. */ }
  }
}

/** Link an existing native activity to the lifetime of its caller. */
export async function runAbortableActivity<T>(signal: AbortSignal, id: string, read: () => Promise<T>) {
  signal.throwIfAborted();
  const abort = () => { void activityApi.cancel(id).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await read();
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Reserve before dispatch so cancellation can win even while the worker is queued. */
export async function withCancellableRead<T>(signal: AbortSignal, read: (id: string) => Promise<T>) {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  try {
    return await withActivityReservation(id, () => runAbortableActivity(signal, id, () => read(id)));
  } finally {
    // Late failures can trigger interactive retries even after the view has closed.
    signal.throwIfAborted();
  }
}
