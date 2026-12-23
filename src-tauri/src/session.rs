use serde::{Deserialize, Serialize};
use std::collections::HashMap;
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

pub(crate) fn normalize_vcs(vcs: &str) -> String {
    if vcs == "perforce" {
        "perforce".to_string()
    } else {
        "git".to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSession {
    pub open_paths: Vec<String>,
    /// Which system each open folder belongs to. Empty for sessions saved
    /// before Perforce support; those paths are Git repositories.
    #[serde(default)]
    pub open_repos: Vec<OpenRepo>,
    pub active: String,
    #[serde(default)]
    pub history_revs: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub history_expanded: HashMap<String, Vec<String>>,
    #[serde(default)]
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
    session.open_repos = normalize_open_repos(session.open_repos, &session.open_paths);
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

fn normalize_open_repos(repos: Vec<OpenRepo>, paths: &[String]) -> Vec<OpenRepo> {
    let mut source = repos;
    if source.is_empty() {
        source = paths
            .iter()
            .map(|path| OpenRepo {
                path: path.clone(),
                vcs: default_vcs(),
            })
            .collect();
    }
    let mut kept = Vec::new();
    for repo in source {
        let path = strip_verbatim_prefix(&repo.path);
        if path.is_empty() {
            continue;
        }
        let vcs = normalize_vcs(&repo.vcs);
        if kept
            .iter()
            .any(|item: &OpenRepo| item.path == path && item.vcs == vcs)
        {
            continue;
        }
        kept.push(OpenRepo { path, vcs });
    }
    kept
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
