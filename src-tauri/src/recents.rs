use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

use crate::error::AppResult;
use crate::git::strip_verbatim_prefix;
use crate::session::{default_vcs, normalize_vcs};

const MAX_RECENTS: usize = 12;

/// Opening and forgetting run on background threads; this keeps two
/// read-modify-write cycles from dropping each other's change.
fn recents_lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|err| err.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    pub name: String,
    pub last_opened: i64,
    /// `git` or `perforce`. Older lists omit this and are Git repositories.
    #[serde(default = "default_vcs")]
    pub vcs: String,
}

pub fn load_recents(app: &AppHandle) -> AppResult<Vec<RecentRepo>> {
    let _guard = recents_lock();
    read_recents(app)
}

fn read_recents(app: &AppHandle) -> AppResult<Vec<RecentRepo>> {
    let path = crate::persistence::data_file(app, "recents.json")?;
    let mut recents: Vec<RecentRepo> = crate::persistence::read_json(&path, Vec::new)?;
    let mut changed = false;
    for item in &mut recents {
        let normalized = strip_verbatim_prefix(&item.path);
        if normalized != item.path {
            item.path = normalized;
            changed = true;
        }
    }
    if changed {
        let _ = save_recents(app, &recents);
    }
    Ok(recents)
}

fn save_recents(app: &AppHandle, recents: &[RecentRepo]) -> AppResult<()> {
    let path = crate::persistence::data_file(app, "recents.json")?;
    crate::persistence::write_json(&path, recents)
}

pub fn remember_repo(
    app: &AppHandle,
    path: &str,
    name: &str,
    vcs: &str,
) -> AppResult<Vec<RecentRepo>> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let path = strip_verbatim_prefix(path);
    let _guard = recents_lock();
    let mut recents = read_recents(app)?;
    remember_entry(
        &mut recents,
        RecentRepo {
            path,
            name: name.to_string(),
            last_opened: now,
            vcs: normalize_vcs(vcs).to_owned(),
        },
    );
    save_recents(app, &recents)?;
    Ok(recents)
}

pub fn forget_repo(app: &AppHandle, path: &str, vcs: Option<&str>) -> AppResult<Vec<RecentRepo>> {
    let path = strip_verbatim_prefix(path);
    let _guard = recents_lock();
    let mut recents = read_recents(app)?;
    forget_entries(&mut recents, &path, vcs);
    save_recents(app, &recents)?;
    Ok(recents)
}

fn remember_entry(recents: &mut Vec<RecentRepo>, entry: RecentRepo) {
    forget_entries(recents, &entry.path, Some(&entry.vcs));
    recents.insert(0, entry);
    recents.truncate(MAX_RECENTS);
}

fn same_path(left: &str, right: &str) -> bool {
    if cfg!(windows) {
        Path::new(&left.to_lowercase()) == Path::new(&right.to_lowercase())
    } else {
        Path::new(left) == Path::new(right)
    }
}

fn forget_entries(recents: &mut Vec<RecentRepo>, path: &str, vcs: Option<&str>) {
    // Older callers only supplied a path. Newer callers identify one row.
    let system = vcs.map(normalize_vcs);
    recents.retain(|item| {
        system.is_some_and(|kind| normalize_vcs(&item.vcs) != kind) || !same_path(&item.path, path)
    });
}

/// Relocation preserves ordering and timestamps, and does not add unopened folders.
pub fn relocate_repo(app: &AppHandle, previous: &str, path: &str) -> AppResult<Vec<RecentRepo>> {
    let _guard = recents_lock();
    let mut recents = read_recents(app)?;
    relocate_entries(&mut recents, previous, path);
    save_recents(app, &recents)?;
    Ok(recents)
}

fn relocate_entries(recents: &mut Vec<RecentRepo>, previous: &str, path: &str) {
    let previous = strip_verbatim_prefix(previous);
    let path = strip_verbatim_prefix(path);
    if same_path(&previous, &path)
        || !recents
            .iter()
            .any(|entry| entry.vcs == "git" && same_path(&entry.path, &previous))
    {
        return;
    }
    let newest = recents
        .iter()
        .filter(|entry| {
            entry.vcs == "git"
                && (same_path(&entry.path, &previous) || same_path(&entry.path, &path))
        })
        .map(|entry| entry.last_opened)
        .max()
        .unwrap_or(0);
    let name = Path::new(&path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    for entry in recents
        .iter_mut()
        .filter(|entry| entry.vcs == "git" && same_path(&entry.path, &previous))
    {
        entry.path = path.clone();
    }
    let mut retained = false;
    recents.retain_mut(|entry| {
        if entry.vcs != "git" || !same_path(&entry.path, &path) {
            return true;
        }
        if retained {
            return false;
        }
        retained = true;
        entry.name = name.clone();
        entry.last_opened = newest;
        true
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn entry(path: &str, vcs: &str, time: i64) -> RecentRepo {
        RecentRepo {
            path: path.into(),
            name: "Original".into(),
            last_opened: time,
            vcs: vcs.into(),
        }
    }

    #[test]
    fn reopens_only_the_matching_system_and_keeps_the_latest_path_spelling() {
        let mut recents = vec![
            entry("shared", "git", 4),
            entry("other", "git", 3),
            entry("shared/", "perforce", 2),
        ];
        remember_entry(&mut recents, entry("shared", "perforce", 5));
        assert_eq!(recents.len(), 3);
        assert_eq!(recents[0].path, "shared");
        assert_eq!(recents[0].last_opened, 5);
        assert_eq!(recents[1].vcs, "git");
        assert_eq!(recents[1].path, "shared");
        assert_eq!(recents[2].path, "other");
        forget_entries(&mut recents, "shared", Some("perforce"));
        assert_eq!(recents.len(), 2);
        assert_eq!(recents[0].vcs, "git");
        assert_eq!(recents[0].last_opened, 4);
    }

    #[test]
    fn old_entries_and_unknown_systems_follow_the_git_fallback() {
        let old = r#"[{"path":"work","name":"project","lastOpened":1}]"#;
        let mut recents: Vec<RecentRepo> = serde_json::from_str(old).unwrap();
        recents.push(entry("work", "perforce", 2));
        recents.push(entry("work", "unknown", 3));
        forget_entries(&mut recents, "work", Some("git"));
        assert_eq!(recents.len(), 1);
        assert_eq!(recents[0].vcs, "perforce");
        forget_entries(&mut recents, "work", None);
        assert!(recents.is_empty());
    }

    #[test]
    fn reopening_moves_one_entry_to_the_top_without_evicting_another() {
        let mut recents: Vec<_> = (0..MAX_RECENTS)
            .map(|i| entry(&format!("work/{i}"), "git", 1))
            .collect();
        remember_entry(&mut recents, entry("work/2", "git", 2));
        assert_eq!(recents.len(), MAX_RECENTS);
        assert_eq!(recents[0].path, "work/2");
        assert_eq!(recents[1].path, "work/0");
        remember_entry(&mut recents, entry("work/2", "perforce", 3));
        assert_eq!(recents.len(), MAX_RECENTS);
        assert_eq!(recents[0].vcs, "perforce");
        assert_eq!(recents[1].path, "work/2");
        assert_eq!(recents[1].vcs, "git");
    }

    #[test]
    fn worktree_relocation_preserves_recent_order_times_and_dual_vcs_entries() {
        let mut recents = vec![
            entry("/work/other", "git", 9),
            entry("/work/old", "git", 7),
            entry("/work/old", "perforce", 6),
            entry("/work/new", "git", 5),
        ];
        relocate_entries(&mut recents, "/work/old", "/work/new");
        assert_eq!(recents.len(), 3);
        assert_eq!(recents[0].path, "/work/other");
        assert_eq!(recents[1].path, "/work/new");
        assert_eq!(recents[1].name, "new");
        assert_eq!(recents[1].last_opened, 7);
        assert_eq!(recents[2].path, "/work/old");
        assert_eq!(recents[2].vcs, "perforce");
    }
    #[test]
    fn relocating_an_unopened_worktree_does_not_change_recent_repositories() {
        let mut recents = vec![entry("/work/other", "git", 9)];
        relocate_entries(&mut recents, "/work/old", "/work/new");
        assert_eq!(recents.len(), 1);
        assert_eq!(recents[0].path, "/work/other");
    }
    #[test]
    fn relocation_follows_platform_case_rules_for_unicode_paths() {
        let mut recents = vec![entry("/work/Üpper", "git", 4)];
        relocate_entries(&mut recents, "/work/üpper", "/work/new");
        assert_eq!(
            recents[0].path,
            if cfg!(windows) {
                "/work/new"
            } else {
                "/work/Üpper"
            }
        );
    }
    #[test]
    fn an_already_opened_destination_keeps_its_newer_recent_position() {
        let mut recents = vec![
            entry("/work/new", "git", 10),
            entry("/work/other", "git", 9),
            entry("/work/old", "git", 7),
        ];
        relocate_entries(&mut recents, "/work/old", "/work/new");
        assert_eq!(recents.len(), 2);
        assert_eq!(recents[0].path, "/work/new");
        assert_eq!(recents[0].name, "new");
        assert_eq!(recents[0].last_opened, 10);
        assert_eq!(recents[1].path, "/work/other");
    }
}
