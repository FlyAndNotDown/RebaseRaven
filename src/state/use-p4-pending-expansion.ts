import { useMemo } from "react";
import { useWorkspacePick } from "@/state/workspace-context";
import { lookupPathList } from "./session";

export function pendingGroups(saved: readonly string[] | undefined, selected: string, section: "change" | "shelf") {
  if (!saved) return new Set(section === "change" && selected ? [selected] : []);
  return new Set(saved.filter(id => id.startsWith(`${section}:`)).map(id => id.slice(section.length + 1)));
}

export function updatePendingGroups(saved: readonly string[] | undefined, selected: string, section: "change" | "shelf", update: (current: Set<string>) => Set<string>) {
  const other = section === "change" ? "shelf" : "change";
  return [...update(pendingGroups(saved, selected, section))].map(id => `${section}:${id}`)
    .concat([...pendingGroups(saved, selected, other)].map(id => `${other}:${id}`));
}

export function useP4PendingExpansion(path: string, selected: string) {
  const {p4PendingExpanded, setP4PendingExpanded} = useWorkspacePick(["p4PendingExpanded", "setP4PendingExpanded"]);
  const saved = lookupPathList(p4PendingExpanded, path) ?? undefined;
  const initial = saved ? "" : selected;
  return {
    openChanges: useMemo(() => pendingGroups(saved, initial, "change"), [saved, initial]),
    shelvedOpen: useMemo(() => pendingGroups(saved, initial, "shelf"), [saved, initial]),
    setExpanded: (update: (current:Set<string>) => Set<string>) => setP4PendingExpanded(path, current => updatePendingGroups(current, selected, "change", update)),
    setShelvedOpen: (update: (current:Set<string>) => Set<string>) => setP4PendingExpanded(path, current => updatePendingGroups(current, selected, "shelf", update)),
  };
}
