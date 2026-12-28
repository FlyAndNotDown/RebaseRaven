import { disambiguateRepoLabels, displayPath } from "@/lib/format";
import { asVcs, repoTabId } from "@/state/session";
import type { RecentRepo } from "@/types/git";

/** A Git repository and a Perforce client can share a directory. */
export function recentRepositories(recents: readonly RecentRepo[]) {
  const items = recents.map(repo => {
    const vcs = asVcs(repo.vcs);
    return {
      ...repo,
      id: repoTabId(repo.path, vcs),
      vcs,
      openAs: repo.vcs ? vcs : undefined,
      displayPath: displayPath(repo.path),
    };
  });
  const labels = disambiguateRepoLabels(items);
  return items.map(item => ({
    ...item,
    label: item.vcs === "perforce" ? item.name : labels.get(item.id) ?? item.name,
  }));
}
