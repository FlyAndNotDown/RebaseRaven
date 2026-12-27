use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::Serialize;

#[cfg(test)]
use crate::activity::{cancel_activity, with_cancel};
use crate::diff::{DiffLine, FileDiff};
use crate::error::{AppError, AppResult};

// Submodules share this module's imports and helpers through `use super::*`.
pub(crate) mod browse_commands;
mod change_review;
mod changes;
mod cli;
mod config;
mod config_file;
mod conflicts;
mod diff;
mod external;
mod file_history;
mod file_search;
mod files;
mod history;
mod identity;
mod images;
mod initialize;
mod lfs;
mod log_stream;
mod objects;
mod operations;
mod partial;
mod push_urls;
mod reflog;
mod refs;
mod remote;
mod repo;
mod repository_settings;
mod sparse;
mod stash;
mod status;
mod structure;
mod worktrees;
pub use worktrees::{
    change_worktree, preview_worktree_change, WorktreeChange, WorktreePreview, WorktreeRequest,
};
mod submodules;
#[cfg(test)]
mod tests;
mod tools;

pub use change_review::ReviewedChanges;
pub use changes::*;
use cli::*;
pub use cli::{
    active_git, check_git_executable, git_on_path, prepare_git_prefs, set_git_executable,
    with_background,
};
pub use conflicts::*;
pub use diff::*;
pub use external::editor_file;
pub use file_history::FileHistory;
pub use file_search::{FileSearchIndex, FileSearchResume};
pub use files::*;
pub use history::*;
pub use identity::*;
pub use images::*;
pub use initialize::initialize_repository;
pub use lfs::*;
pub use log_stream::*;
pub use operations::*;
pub use partial::*;
pub use push_urls::*;
pub use reflog::*;
pub use refs::*;
pub use remote::*;
pub use repository_settings::*;
pub use sparse::*;
pub use stash::*;
pub use status::*;
pub use structure::*;
pub use submodules::*;
pub use tools::*;

use config::{config_get, Config};
#[cfg(test)]
use config::{config_get_local, config_set_local};
pub(crate) use repo::open_for_detection;
use repo::{
    commit_info, head_oid, index_matches_head, object_exists, peel_commit, ref_exists,
    remote_names, rev_parse, symbolic_branch, CommitInfo,
};
pub use repo::{discover, ignored_queries, open_at, Repository};

const MAX_TEXT_BYTES: u64 = 2_000_000;
const MAX_DIFF_LINES: usize = 4000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
    pub current_branch: Option<String>,
    pub head_id: Option<String>,
    pub is_detached: bool,
    pub ahead: Option<usize>,
    pub behind: Option<usize>,
    pub upstream: Option<String>,
    pub rebase: Option<RebaseProgress>,
    pub operation: Option<GitOperation>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOperation {
    pub kind: String,
    pub head_name: Option<String>,
    pub onto: Option<String>,
    pub step: Option<u32>,
    pub total: Option<u32>,
    /// The message git prepared for the commit that finishes this step.
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseProgress {
    pub onto: Option<String>,
    pub head_name: Option<String>,
    pub step: Option<u32>,
    pub total: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseCommit {
    pub message: String,
    pub id: String,
    pub short_id: String,
    pub summary: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseStep {
    pub id: String,
    pub action: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub path: String,
    pub old_path: Option<String>,
    pub kind: String,
    pub staged: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSnapshot {
    pub staged: Vec<FileStatus>,
    pub unstaged: Vec<FileStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitSummary {
    pub id: String,
    pub short_id: String,
    pub summary: String,
    pub body: String,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub parents: Vec<String>,
    pub refs: Vec<CommitRefLabel>,
    pub on_current_branch: bool,
    pub on_tracking_branch: bool,
    /// The file's name at this commit, set only by per-file history.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitRefLabel {
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    pub path: String,
    pub old_path: Option<String>,
    pub kind: String,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub commit: CommitSummary,
    pub message: String,
    pub files: Vec<CommitFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub full_ref: String,
    pub name: String,
    pub oid: String,
    pub is_head: bool,
    pub is_remote: bool,
    pub upstream: Option<String>,
    pub upstream_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    pub name: String,
    pub oid: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchList {
    pub current: Option<String>,
    pub is_detached: bool,
    pub local: Vec<BranchInfo>,
    pub remote: Vec<BranchInfo>,
    pub tags: Vec<TagInfo>,
    pub remote_loaded: bool,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitIdentity {
    pub name: String,
    pub email: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub repo: RepoInfo,
    pub status: StatusSnapshot,
    pub branches: BranchList,
    pub remotes: Vec<RemoteInfo>,
    pub stashes: Vec<StashInfo>,
    pub head_commit: Option<CommitSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub url: Option<String>,
    pub push_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashInfo {
    pub index: usize,
    pub message: String,
    pub id: String,
    pub entry_id: String,
}

pub use crate::fsutil::strip_verbatim_prefix;

const INVALID_GIT_PATH: &str = "A Git repository path is not valid UTF-8.";

// These strings can come back from the UI as command targets. A replacement
// character could redirect the command to a different, existing directory.
fn git_path_string(path: &Path) -> AppResult<String> {
    path.to_str()
        .map(strip_verbatim_prefix)
        .ok_or_else(|| AppError::msg(INVALID_GIT_PATH))
}

// A selected symlink can resolve to an unrepresentable directory. Check the
// existing part before Git creates files or registers a new worktree.
fn check_git_destination(path: &Path) -> AppResult<()> {
    for ancestor in path.ancestors() {
        match ancestor.canonicalize() {
            Ok(resolved) => return git_path_string(&resolved).map(drop),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

fn to_git_path(path: &str) -> String {
    if cfg!(windows) {
        path.trim_matches(['/', '\\']).replace('\\', "/")
    } else {
        path.trim_matches('/').to_owned()
    }
}

fn looks_binary_path(path: &str) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "bmp"
            | "pdf"
            | "zip"
            | "7z"
            | "rar"
            | "gz"
            | "tar"
            | "exe"
            | "dll"
            | "pdb"
            | "so"
            | "dylib"
            | "uasset"
            | "umap"
            | "ubulk"
            | "uexp"
            | "locres"
            | "archive"
            | "bin"
            | "dat"
            | "wasm"
            | "ttf"
            | "otf"
            | "woff"
            | "woff2"
            | "mp3"
            | "mp4"
            | "wav"
            | "ogg"
    )
}

fn workdir(repo: &Repository) -> AppResult<&Path> {
    Ok(repo.workdir())
}

fn workdir_owned(repo: &Repository) -> AppResult<PathBuf> {
    Ok(workdir(repo)?.to_path_buf())
}

fn ensure_inside_workdir(repo: &Repository, relative: &str) -> AppResult<PathBuf> {
    let root = workdir_owned(repo)?.canonicalize()?;
    let relative = safe_repo_path(relative)?;
    let candidate = root.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
    let mut ancestor = candidate.as_path();
    loop {
        match fs::symlink_metadata(ancestor) {
            Ok(_) => {
                let canonical = ancestor.canonicalize()?;
                if !canonical.starts_with(&root) {
                    return Err(AppError::msg("Path is outside the repository"));
                }
                return Ok(if ancestor == candidate {
                    canonical
                } else {
                    candidate
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor
                    .parent()
                    .ok_or_else(|| AppError::msg("Path is outside the repository"))?;
            }
            Err(error) => return Err(error.into()),
        }
    }
}

fn safe_repo_path(path: &str) -> AppResult<String> {
    let path = to_git_path(path);
    if path.is_empty() {
        return Ok(path);
    }
    let invalid_part = |part: &str| {
        part.is_empty() || part == "." || part == ".." || (cfg!(windows) && part.contains(':'))
    };
    if path.contains('\0') || path.split('/').any(invalid_part) || Path::new(&path).has_root() {
        return Err(AppError::msg("Path is invalid"));
    }
    Ok(path)
}

// An empty list can mean "all changes". Never silently drop an invalid entry.
fn selected_repo_paths(paths: &[String]) -> AppResult<Vec<String>> {
    paths
        .iter()
        .map(|path| {
            let path = safe_repo_path(path)?;
            if path.is_empty() {
                return Err(AppError::msg("Path is invalid"));
            }
            Ok(path)
        })
        .collect()
}

fn is_full_oid(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn short_id(id: &str) -> String {
    id.chars().take(7).collect()
}

pub fn open_in_file_manager(path: &str) -> AppResult<()> {
    crate::platform::open_path(Path::new(&strip_verbatim_prefix(path)))
}

/// Opens the file manager with the final path entry selected.
pub fn reveal_in_file_manager(path: &str) -> AppResult<()> {
    crate::platform::reveal_path(Path::new(&strip_verbatim_prefix(path)))
}

#[cfg(test)]
mod native_path_tests {
    use super::*;

    #[test]
    fn preserves_spaces_in_repository_file_names() {
        let name = " leading and trailing spaces ";
        assert_eq!(safe_repo_path(name).unwrap(), name);
        assert_eq!(to_git_path(name), name);
        assert_eq!(strip_verbatim_prefix(name), name);
    }

    #[cfg(unix)]
    #[test]
    fn preserves_backslashes_in_posix_file_names() {
        let name = r"folder/with\backslash.txt";
        assert_eq!(safe_repo_path(name).unwrap(), name);
        assert_eq!(to_git_path(name), name);
        assert_eq!(strip_verbatim_prefix(r"\\?\literal"), r"\\?\literal");
    }
}
