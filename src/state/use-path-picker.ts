import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { open, save, type OpenDialogOptions } from "@tauri-apps/plugin-dialog";
import { reportError } from "./repository-error";

type PathOptions = Pick<OpenDialogOptions, "title" | "defaultPath" | "filters">;

/** One native picker per owner. A closed form cannot receive its selection or errors. */
function useNativePicker(onPendingChange?: (pending: boolean) => void) {
  const pending = useRef<(() => boolean) | null>(null);
  useLayoutEffect(() => () => { pending.current = null; }, []);

  const pickPath = useCallback(async (
    kind: "folder" | "file" | "save",
    options: PathOptions,
    ownsSession?: () => boolean,
  ) => {
    // A tab may have closed and reopened while the system dialog was open.
    if (pending.current?.()) return null;
    const current = (): boolean => pending.current === current && (!ownsSession || ownsSession());
    pending.current = current;
    onPendingChange?.(true);
    try {
      const selected = kind === "save"
        ? await save(options)
        : await open({ ...options, multiple: false, directory: kind === "folder" });
      return current() && typeof selected === "string" ? selected : null;
    } catch (error) {
      if (current()) reportError(error);
      return null;
    } finally {
      if (pending.current === current) {
        pending.current = null;
        onPendingChange?.(false);
      }
    }
  }, [onPendingChange]);
  return { pickPath, isPicking: () => pending.current?.() ?? false };
}

export function usePathPicker() {
  return useNativePicker().pickPath;
}

/** Forms also check isPicking at submit time, before disabled controls have rendered. */
export function useFolderPicker() {
  const [picking, setPicking] = useState(false);
  const { pickPath, isPicking } = useNativePicker(setPicking);
  return { picking, isPicking, pickFolder: (options: PathOptions) => pickPath("folder", options) };
}
