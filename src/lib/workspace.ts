import { Channel, invoke } from "@tauri-apps/api/core";
import { reportGitError, reportP4Error } from "./executable-availability";
import type { AppPrefs, AppSession, PanelLayouts, RecentRepo, VcsKind } from "@/types/git";
import type { P4Connection } from "@/types/p4";

export type RepoDetection =
  | { kind: "git"; path: string }
  | { kind: "perforce"; connection: P4Connection }
  | { kind: "ambiguous"; path: string; gitPath: string; connection: P4Connection }
  | { kind: "none"; path: string };

function call<T>(command: string, args?: Record<string, unknown>) {
  return invoke<T>(command, args).catch(reportGitError);
}

export const workspaceApi = {
  detectRepository: (path: string) => invoke<RepoDetection>("detect_repository", { path }).catch(reportP4Error),
  listRecents: () => call<RecentRepo[]>("list_recents"),
  forgetRecent: (path: string, vcs: VcsKind) => call<RecentRepo[]>("forget_recent", { path, vcs }),
  loadSession: () => call<AppSession>("load_session"),
  saveSession: (session: AppSession) => call<void>("save_session", { session }),
  getPrefs: () => call<AppPrefs>("get_prefs"),
  savePanelLayouts: (layouts: PanelLayouts) => call<void>("save_panel_layouts", { layouts }),
  setPrefs: (prefs: AppPrefs) => new Promise<AppPrefs>((resolve, reject) => {
    const completed = new Channel<{ Ok: AppPrefs } | { Err: unknown }>(result => {
      if ("Ok" in result) resolve(result.Ok);
      else reject(result.Err);
    });
    void invoke<void>("set_prefs", { prefs, completed }).catch(reject);
  }).catch(reportGitError),
};
