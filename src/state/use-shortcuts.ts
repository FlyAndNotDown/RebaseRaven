import { useMemo } from "react";
import { effectiveShortcuts } from "@/lib/shortcut-config";
import { useGitSelect } from "@/state/git-context";

/** The key bindings in effect: defaults with the user's changes applied. */
export function useShortcuts() {
  const overrides = useGitSelect((state) => state.prefs.shortcutOverrides);
  return useMemo(() => effectiveShortcuts(overrides), [overrides]);
}
