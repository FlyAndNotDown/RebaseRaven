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
