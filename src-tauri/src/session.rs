use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use tauri::AppHandle;

use crate::error::AppResult;
use crate::git::strip_verbatim_prefix;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRepo {
    pub path: String,
    #[serde(default = "default_vcs")]
    pub vcs: String,
}

pub(crate) fn default_vcs() -> String {
    "git".to_string()
}

pub(crate) fn normalize_vcs(vcs: &str) -> &'static str {
    if vcs == "perforce" {
        "perforce"
    } else {
        "git"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSession {
    pub open_paths: Vec<String>,
    /// Which system each open folder belongs to. Empty for sessions saved
    /// before Perforce support; those paths are Git repositories.
    pub open_repos: Vec<OpenRepo>,
    pub active: String,
    pub history_revs: HashMap<String, Vec<String>>,
    pub history_expanded: HashMap<String, Vec<String>>,
    pub p4_pending_expanded: HashMap<String, Vec<String>>,
}

impl Default for AppSession {
    fn default() -> Self {
        Self {
            open_paths: Vec::new(),
            open_repos: Vec::new(),
            active: "welcome".to_string(),
            history_revs: HashMap::new(),
            history_expanded: HashMap::new(),
            p4_pending_expanded: HashMap::new(),
        }
    }
}

pub fn load_session(app: &AppHandle) -> AppResult<AppSession> {
    let path = crate::persistence::data_file(app, "session.json")?;
    if !path.exists() {
        return Ok(AppSession::default());
    }
    let data = fs::read_to_string(&path)?;
    Ok(normalize_session(
        serde_json::from_str(&data).unwrap_or_default(),
    ))
}

fn normalize_session(mut session: AppSession) -> AppSession {
    session.open_repos = normalize_open_repos(session.open_repos, session.open_paths);
    session.open_paths = session
        .open_repos
        .iter()
        .map(|repo| repo.path.clone())
        .collect();
    session.active = strip_verbatim_prefix(&session.active);
    if session.active.is_empty() {
        session.active = "welcome".to_string();
    }
    session.history_revs = normalize_path_lists(session.history_revs);
    session.history_expanded = normalize_path_lists(session.history_expanded);
    session.p4_pending_expanded = normalize_path_lists(session.p4_pending_expanded);
    session
}

fn normalize_open_repos(mut repos: Vec<OpenRepo>, paths: Vec<String>) -> Vec<OpenRepo> {
    if repos.is_empty() {
        repos = paths
            .into_iter()
            .map(|path| OpenRepo {
                path,
                vcs: default_vcs(),
            })
            .collect();
    }
    let mut seen = HashSet::with_capacity(repos.len());
    repos.retain_mut(|repo| {
        if cfg!(windows) {
            repo.path = strip_verbatim_prefix(&repo.path);
        }
        let vcs = normalize_vcs(&repo.vcs);
        if repo.vcs != vcs {
            repo.vcs = vcs.to_owned();
        }
        !repo.path.is_empty() && seen.insert((repo.path.clone(), vcs))
    });
    repos
}

fn normalize_path_lists(map: HashMap<String, Vec<String>>) -> HashMap<String, Vec<String>> {
    map.into_iter()
        .filter_map(|(path, revs)| {
            let path = strip_verbatim_prefix(&path);
            if path.is_empty() {
                return None;
            }
            let revs = revs
                .into_iter()
                .map(|rev| rev.trim().to_string())
                .filter(|rev| !rev.is_empty())
                .collect();
            Some((path, revs))
        })
        .collect()
}

pub fn save_session(app: &AppHandle, session: AppSession) -> AppResult<()> {
    let session = normalize_session(session);
    let path = crate::persistence::data_file(app, "session.json")?;
    crate::fsutil::write_atomic(
        &path,
        serde_json::to_string_pretty(&session)
            .unwrap_or_else(|_| "{}".into())
            .as_bytes(),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "measures tab normalization with repeated entries and mixed version control systems"]
    fn bench_session_tabs() {
        for count in [12, 100, 1_000, 5_000] {
            let tabs: Vec<_> = (0..count)
                .map(|i| OpenRepo {
                    path: format!("projects/folder-{:05}", i / 2),
                    vcs: if i % 2 == 0 { "git" } else { "perforce" }.into(),
                })
                .collect();
            let mut input = tabs.clone();
            input.extend(tabs.iter().step_by(4).cloned());
            for _ in 0..5 {
                let session = AppSession {
                    open_repos: input.clone(),
                    ..AppSession::default()
                };
                let start = std::time::Instant::now();
                let result = normalize_session(session);
                let elapsed = start.elapsed();
                assert_eq!(result.open_repos.len(), count);
                assert_eq!(result.open_paths.len(), count);
                println!("{count} tabs: {elapsed:?}");
            }
        }
    }

    #[test]
    fn keeps_first_occurrence_per_system_and_treats_unknown_systems_as_git() {
        let repos = [
            ("", "perforce"),
            ("second", "git"),
            ("first", "other"),
            ("first", "perforce"),
            ("second", "perforce"),
            ("first", "git"),
            ("second", "other"),
        ]
        .into_iter()
        .map(|(path, vcs)| OpenRepo {
            path: path.into(),
            vcs: vcs.into(),
        })
        .collect();
        let session = normalize_session(AppSession {
            open_repos: repos,
            open_paths: vec!["legacy".into()],
            active: "p4:first".into(),
            ..AppSession::default()
        });
        assert_eq!(session.active, "p4:first");
        assert_eq!(session.open_paths, ["second", "first", "first", "second"]);
        let systems: Vec<_> = session
            .open_repos
            .iter()
            .map(|repo| repo.vcs.as_str())
            .collect();
        assert_eq!(systems, ["git", "git", "perforce", "perforce"]);
    }

    #[test]
    fn restores_partial_sessions_without_losing_tabs_and_history() {
        let stored = r#"{
            "openRepos":[{"path":"shared"},{"path":"shared","vcs":"perforce"}],
            "active":"p4:shared",
            "historyRevs":{"shared":["main"]},
            "p4PendingExpanded":{"shared":["default"]}
        }"#;
        let restored = normalize_session(serde_json::from_str(stored).unwrap());
        assert_eq!(restored.active, "p4:shared");
        assert_eq!(restored.open_paths, ["shared", "shared"]);
        assert_eq!(restored.open_repos[0].vcs, "git");
        assert_eq!(restored.open_repos[1].vcs, "perforce");
        assert_eq!(restored.history_revs["shared"], ["main"]);
        assert_eq!(restored.p4_pending_expanded["shared"], ["default"]);

        let legacy = r#"{"openPaths":["project"],"historyExpanded":{"project":["heads"]}}"#;
        let restored = normalize_session(serde_json::from_str(legacy).unwrap());
        assert_eq!(restored.active, "welcome");
        assert_eq!(restored.open_repos[0].path, "project");
        assert_eq!(restored.history_expanded["project"], ["heads"]);
    }

    #[test]
    fn migrates_legacy_paths_and_keeps_both_systems_at_the_same_root() {
        let old: AppSession =
            serde_json::from_str(r#"{"openPaths":["project","","project"],"active":""}"#).unwrap();
        let mut session = normalize_session(old);
        assert_eq!(session.active, "welcome");
        assert_eq!(session.open_paths, ["project"]);
        assert_eq!(session.open_repos[0].vcs, "git");
        session.open_repos.push(OpenRepo {
            path: "project".into(),
            vcs: "perforce".into(),
        });
        session
            .history_revs
            .insert("project".into(), vec![" main ".into(), "".into()]);
        let session = normalize_session(session);
        assert_eq!(session.open_repos.len(), 2);
        assert_eq!(session.history_revs["project"], ["main"]);
        let serialized = serde_json::to_string(&session).unwrap();
        let restored = normalize_session(serde_json::from_str(&serialized).unwrap());
        assert_eq!(serde_json::to_string(&restored).unwrap(), serialized);
    }
}
