use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use crate::error::AppResult;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelLayouts {
    #[serde(default)]
    pub history_shell: HashMap<String, f64>,
    #[serde(default)]
    pub history: HashMap<String, f64>,
    #[serde(default)]
    pub history_details: HashMap<String, f64>,
    #[serde(default)]
    pub changes: HashMap<String, f64>,
    #[serde(default)]
    pub stash: HashMap<String, f64>,
    #[serde(default)]
    pub stash_details: HashMap<String, f64>,
    #[serde(default)]
    pub files: HashMap<String, f64>,
    #[serde(default)]
    pub file_history: HashMap<String, f64>,
}

/// One key binding, as the frontend records it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct KeyCombo {
    pub key: String,
    #[serde(default, rename = "mod", skip_serializing_if = "is_false")]
    pub mod_key: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub shift: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub alt: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPrefs {
    #[serde(default)]
    pub language: LanguagePreference,
    #[serde(default = "default_analytics_enabled")]
    pub analytics_enabled: bool,
    #[serde(default)]
    pub http_proxy: crate::network::HttpProxy,
    #[serde(default)]
    pub git_avatar_provider: GitAvatarProvider,
    #[serde(default)]
    pub p4_avatar_provider: P4AvatarProvider,
    #[serde(default = "default_terminal_id")]
    pub terminal_id: String,
    #[serde(default = "default_editor_id")]
    pub editor_id: String,
    #[serde(default = "default_sidebar_order")]
    pub sidebar_order: Vec<String>,
    #[serde(default = "default_p4_sidebar_order")]
    pub p4_sidebar_order: Vec<String>,
    #[serde(default)]
    pub panel_layouts: PanelLayouts,
    #[serde(default)]
    pub pull_rebase: bool,
    #[serde(default)]
    pub changes_tree: bool,
    #[serde(default)]
    pub diff_split: bool,
    #[serde(default)]
    pub diff_ignore_whitespace: bool,
    #[serde(default)]
    pub diff_ignore_line_endings: bool,
    #[serde(default)]
    pub diff_full_context: bool,
    /// Key bindings the user changed, by command id. Commands not listed use their defaults.
    #[serde(default)]
    pub shortcut_overrides: HashMap<String, Vec<KeyCombo>>,
    /// Minutes between background fetches; 0 turns them off.
    #[serde(default = "default_auto_fetch_minutes")]
    pub auto_fetch_minutes: u32,
    #[serde(default)]
    pub fetch_prune: bool,
    /// Empty uses the `git` executable on PATH.
    #[serde(default)]
    pub git_path: String,
    /// User-added executables. The PATH entry is not stored here.
    #[serde(default)]
    pub extra_git_paths: Vec<String>,
    /// Empty uses the `p4` executable on PATH.
    #[serde(default)]
    pub p4_path: String,
    /// External P4 merge tool id or executable path; empty discovers P4Merge.
    #[serde(default)]
    pub p4_merge_tool: String,
    #[serde(default)]
    pub p4_diff_tool: String,
    #[serde(default)]
    pub p4_auto_resolve_after_sync: bool,
    /// User-added p4 executables. The PATH entry is not stored here.
    #[serde(default)]
    pub extra_p4_paths: Vec<String>,
    /// Default server for a new Perforce workspace.
    #[serde(default)]
    pub p4_port: String,
    /// Default user for a new Perforce workspace.
    #[serde(default)]
    pub p4_user: String,
    /// Empty leaves charset unset. Otherwise a value such as `utf8`.
    #[serde(default)]
    pub p4_charset: String,
    /// Minutes between background refreshes of an open Perforce workspace; 0 turns them off.
    #[serde(default = "default_p4_refresh_minutes")]
    pub p4_refresh_minutes: u32,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum AvatarProvider {
    #[default]
    Builtin,
    Github,
    Gitlab,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum GitAvatarProvider {
    #[default]
    Auto,
    Builtin,
    Github,
    Gitlab,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum P4AvatarProvider {
    #[default]
    Builtin,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
pub enum LanguagePreference {
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-CN")]
    SimplifiedChinese,
    #[default]
    #[serde(rename = "system", other)]
    System,
}

fn default_p4_refresh_minutes() -> u32 {
    60
}

fn default_auto_fetch_minutes() -> u32 {
    60
}

fn default_terminal_id() -> String {
    "auto".to_string()
}

fn default_editor_id() -> String {
    "system".to_string()
}

fn default_sidebar_order() -> Vec<String> {
    vec![
        "changes".to_string(),
        "history".to_string(),
        "stash".to_string(),
        "files".to_string(),
    ]
}

fn default_p4_sidebar_order() -> Vec<String> {
    ["pending", "submitted", "shelves", "workspace"]
        .into_iter()
        .map(String::from)
        .collect()
}

impl Default for AppPrefs {
    fn default() -> Self {
        Self {
            language: LanguagePreference::default(),
            analytics_enabled: default_analytics_enabled(),
            http_proxy: crate::network::HttpProxy::default(),
            git_avatar_provider: GitAvatarProvider::default(),
            p4_avatar_provider: P4AvatarProvider::default(),
            terminal_id: default_terminal_id(),
            editor_id: default_editor_id(),
            sidebar_order: default_sidebar_order(),
            p4_sidebar_order: default_p4_sidebar_order(),
            panel_layouts: PanelLayouts::default(),
            pull_rebase: false,
            changes_tree: false,
            diff_split: false,
            diff_ignore_whitespace: false,
            diff_ignore_line_endings: false,
            diff_full_context: false,
            shortcut_overrides: HashMap::new(),
            auto_fetch_minutes: default_auto_fetch_minutes(),
            fetch_prune: false,
            git_path: String::new(),
            extra_git_paths: Vec::new(),
            p4_path: String::new(),
            p4_merge_tool: String::new(),
            p4_diff_tool: String::new(),
            p4_auto_resolve_after_sync: false,
            extra_p4_paths: Vec::new(),
            p4_port: String::new(),
            p4_user: String::new(),
            p4_charset: String::new(),
            p4_refresh_minutes: default_p4_refresh_minutes(),
        }
    }
}

fn default_analytics_enabled() -> bool {
    true
}

fn prefs_path(app: &AppHandle) -> AppResult<PathBuf> {
    let dir = app.path().app_data_dir().map_err(|err| {
        crate::error::AppError::msg(format!("Could not resolve app data directory: {err}"))
    })?;
    fs::create_dir_all(&dir)?;
    Ok(dir.join("prefs.json"))
}

pub fn load_prefs(app: &AppHandle) -> AppResult<AppPrefs> {
    let path = prefs_path(app)?;
    load_prefs_file(&path)
}

fn load_prefs_file(path: &Path) -> AppResult<AppPrefs> {
    let data = match fs::read_to_string(path) {
        Ok(data) => data,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppPrefs::default())
        }
        Err(error) => return Err(error.into()),
    };
    Ok(serde_json::from_str(&data).unwrap_or_else(|_| AppPrefs {
        // Corrupt saved data cannot establish that an earlier opt-out is absent.
        analytics_enabled: false,
        ..AppPrefs::default()
    }))
}

pub fn save_prefs(app: &AppHandle, mut prefs: AppPrefs) -> AppResult<AppPrefs> {
    prefs.http_proxy = crate::network::normalize_proxy(prefs.http_proxy)?;
    let path = prefs_path(app)?;
    crate::fsutil::write_atomic(
        &path,
        serde_json::to_string_pretty(&prefs)
            .unwrap_or_else(|_| "{}".into())
            .as_bytes(),
    )?;
    Ok(prefs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_orders_are_saved_independently_and_missing_perforce_order_uses_defaults() {
        let mut prefs: AppPrefs =
            serde_json::from_str(r#"{"sidebarOrder":["files","history","changes","stash"]}"#)
                .unwrap();
        assert_eq!(prefs.p4_sidebar_order, default_p4_sidebar_order());
        prefs.p4_sidebar_order.reverse();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("prefs.json");
        fs::write(&path, serde_json::to_vec(&prefs).unwrap()).unwrap();
        let restored = load_prefs_file(&path).unwrap();
        assert_eq!(
            restored.sidebar_order,
            ["files", "history", "changes", "stash"]
        );
        assert_eq!(restored.p4_sidebar_order, prefs.p4_sidebar_order);
    }

    #[test]
    fn avatar_preferences_are_separate_and_default_to_auto_git_and_builtin_perforce() {
        let prefs: AppPrefs = serde_json::from_str("{}").unwrap();
        assert_eq!(prefs.git_avatar_provider, GitAvatarProvider::Auto);
        assert_eq!(prefs.p4_avatar_provider, P4AvatarProvider::Builtin);
        let prefs: AppPrefs =
            serde_json::from_str(r#"{"gitAvatarProvider":"gitlab","p4AvatarProvider":"builtin"}"#)
                .unwrap();
        assert_eq!(prefs.git_avatar_provider, GitAvatarProvider::Gitlab);
        assert_eq!(prefs.p4_avatar_provider, P4AvatarProvider::Builtin);
        assert!(serde_json::from_str::<AppPrefs>(r#"{"p4AvatarProvider":"github"}"#).is_err());
    }

    #[test]
    fn analytics_defaults_on_and_preserves_an_explicit_opt_out() {
        let older: AppPrefs = serde_json::from_str(r#"{"autoFetchMinutes":15}"#).unwrap();
        assert!(older.analytics_enabled);
        assert_eq!(older.auto_fetch_minutes, 15);
        let disabled: AppPrefs = serde_json::from_str(r#"{"analyticsEnabled":false}"#).unwrap();
        assert!(!disabled.analytics_enabled);
        assert_eq!(
            serde_json::to_value(disabled).unwrap()["analyticsEnabled"],
            false
        );
    }

    #[test]
    fn saved_preferences_distinguish_first_launch_from_corrupt_data() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("prefs.json");
        assert!(load_prefs_file(&path).unwrap().analytics_enabled);

        for data in [
            r#"{"autoFetchMinutes":15}"#,
            r#"{"analyticsEnabled":true,"autoFetchMinutes":15}"#,
        ] {
            fs::write(&path, data).unwrap();
            let prefs = load_prefs_file(&path).unwrap();
            assert!(prefs.analytics_enabled);
            assert_eq!(prefs.auto_fetch_minutes, 15);
        }
        fs::write(&path, r#"{"analyticsEnabled":false,"autoFetchMinutes":15}"#).unwrap();
        let disabled = load_prefs_file(&path).unwrap();
        assert!(!disabled.analytics_enabled);
        assert_eq!(disabled.auto_fetch_minutes, 15);

        for data in [
            "",
            "{",
            "null",
            r#"{"analyticsEnabled":false,"autoFetchMinutes":"invalid"}"#,
        ] {
            fs::write(&path, data).unwrap();
            let recovered = load_prefs_file(&path).unwrap();
            assert!(!recovered.analytics_enabled);
            assert_eq!(recovered.auto_fetch_minutes, default_auto_fetch_minutes());
            assert_eq!(recovered.language, LanguagePreference::System);
        }
    }

    #[test]
    fn unreadable_saved_preferences_are_not_treated_as_a_first_launch() {
        let directory = tempfile::tempdir().unwrap();
        assert!(load_prefs_file(directory.path()).is_err());
        let path = directory.path().join("prefs.json");
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert!(load_prefs_file(&path).is_err());
    }

    #[test]
    fn language_defaults_preserve_older_and_unknown_preferences() {
        for text in [
            r#"{"autoFetchMinutes":15}"#,
            r#"{"language":"fr","autoFetchMinutes":15}"#,
        ] {
            let prefs: AppPrefs = serde_json::from_str(text).unwrap();
            assert_eq!(prefs.language, LanguagePreference::System);
            assert_eq!(prefs.auto_fetch_minutes, 15);
        }
        let prefs: AppPrefs = serde_json::from_str(r#"{"language":"zh-CN"}"#).unwrap();
        assert_eq!(prefs.language, LanguagePreference::SimplifiedChinese);
        assert_eq!(serde_json::to_value(prefs).unwrap()["language"], "zh-CN");
    }
}
