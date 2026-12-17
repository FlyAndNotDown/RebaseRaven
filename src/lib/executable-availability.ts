import { errorCode } from "./native-error";

const GIT_MISSING_EVENT = "rebaseraven-git-missing";

export function reportGitError(error: unknown): never {
  if (typeof window !== "undefined" && errorCode(error) === "gitMissing") {
    window.dispatchEvent(new Event(GIT_MISSING_EVENT));
  }
  throw error;
}

export function subscribeGitMissing(listener: () => void) {
  const onMissing = () => listener();
  window.addEventListener(GIT_MISSING_EVENT, onMissing);
  return () => window.removeEventListener(GIT_MISSING_EVENT, onMissing);
}

let missingP4 = false;
const availabilityListeners = new Set<() => void>();

export function reportP4Availability(available: boolean) {
  if (missingP4 === !available) return;
  missingP4 = !available;
  for (const listener of availabilityListeners) listener();
}

export function isP4Missing() {
  return missingP4;
}

export function subscribeP4Availability(listener: () => void) {
  availabilityListeners.add(listener);
  return () => { availabilityListeners.delete(listener); };
}

export function reportP4Error(error: unknown): never {
  if (errorCode(error) === "p4Missing") reportP4Availability(false);
  throw error;
}
