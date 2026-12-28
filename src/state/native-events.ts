import { listen } from "@tauri-apps/api/event";
import { reportError } from "./repository-error";

/** Stop delivery immediately even when native registration is still pending. */
export function subscribeNativeEvent<T>(name: string, receive: (payload: T) => void) {
  let disposed = false;
  const registration = listen<T>(name, ({ payload }) => {
    if (!disposed) receive(payload);
  }).catch(error => {
    if (!disposed) reportError(error);
  });
  return () => {
    if (disposed) return;
    disposed = true;
    // The native window may already be gone during teardown.
    void registration.then(unlisten => unlisten?.()).catch(() => {});
  };
}
