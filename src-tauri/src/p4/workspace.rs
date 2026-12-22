//! Perforce workspace commands.
//!
//! A workspace is a client: a server, a user, and a view mapped onto a local
//! root. History lives on the server, so reads go through `p4` rather than a
//! local commit graph.

mod browse;
pub(super) use browse::annotate_pending;
use browse::{
    annotate_ignored, annotate_paths, clear_versioned_ignores, generated_dir,
    include_search_parents, local_path_key, plain_dir,
};
pub use browse::{cancel_depot_search, list_depot, list_dir, listing_status, search_depot};
mod submitted;
pub use submitted::{
    describe, filelog, path_history, revision_diff, search_submitted, submitted, P4HistoryCursor,
    P4RevisionPage,
};
mod opened_diff;
pub use opened_diff::{opened_diff, P4OpenedDiff};
mod resolve;
pub(super) use resolve::resolve_file_versions;
pub use resolve::{
    manual_resolve_apply, manual_resolve_external, manual_resolve_view, resolve_accept,
    resolve_view, P4ManualResolve, P4ResolveView,
};
mod sync;
use sync::file_at;
pub use sync::{get_revision, revision_targets, sync, P4GetRevision, P4SyncResult, RevisionOutput};
mod search;
pub use search::WorkspaceSearch;

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::diff::FileDiff;
use crate::error::{AppError, AppResult};
use crate::fsutil::{existing_dir, strip_verbatim_prefix};
use crate::p4::cli::{self, P4Env};
use crate::p4::parse::{
    blank_change_spec, classic_client_spec, created_change_id, file_type_is_binary, indexed_groups,
    known_p4_value, normalize_charset, parse_p4_set, parse_p4config, parse_ztag, path_is_within,
    read_description, set_description, set_spec_field, spec_field, valid_client_name,
    valid_depot_path, ZtagRecord,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4Auth {
    pub port: String,
    pub user: String,
    pub password: String,
    pub charset: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4ClientOption {
    pub name: String,
    pub root: String,
    pub stream: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4StreamOption {
    pub parent: String,
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4DepotEntry {
    pub path: String,
    pub dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4CheckedConnection {
    pub server: String,
    pub clients: Vec<P4ClientOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4Connection {
    pub root: String,
    pub port: String,
    pub user: String,
    pub client: String,
    pub charset: String,
    pub stream: Option<String>,
    pub server: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4File {
    pub depot_path: String,
    pub local_path: String,
    pub action: String,
    pub rev: String,
    pub shelved: bool,
    pub binary: bool,
    /// Workspace icon state: current, stale, conflict, edit, clean, add, delete, integrate, other, local.
    pub status: String,
    /// Sentence shown in the file tooltip.
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4StreamChange {
    pub path: String,
    pub base_change: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4Changelist {
    pub id: String,
    pub user: String,
    pub client: String,
    pub status: String,
    pub description: String,
    pub time: i64,
    pub shelved: bool,
    pub files: Vec<P4File>,
    pub stream: Option<P4StreamChange>,
    pub shelved_stream: Option<P4StreamChange>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum P4Open {
    Ready {
        connection: P4Connection,
        pending: Vec<P4Changelist>,
    },
    Login {
        connection: P4Connection,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4ChangePage {
    pub changes: Vec<P4Changelist>,
    pub has_more: bool,
    /// Oldest change number this page already considered. The next page starts before it.
    pub scanned_through: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4PathHistoryRequest {
    pub user: String,
    pub client: String,
    pub query: String,
    pub before: Option<i64>,
    pub limit: usize,
    pub scan_limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4FileSearch {
    pub hits: Vec<P4DirEntry>,
    pub truncated: bool,
    /// Depot search tells the user which path was scanned. Empty for a workspace search.
    pub scope: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4Describe {
    pub change: P4Changelist,
    pub diffs: Vec<FileDiff>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4Revision {
    pub depot_path: String,
    pub rev: String,
    pub change: String,
    pub action: String,
    pub user: String,
    pub time: i64,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4DirEntry {
    pub ignored: bool,
    pub name: String,
    pub path: String,
    pub dir: bool,
    /// Empty, or current, stale, edit, add, delete, integrate, other, local.
    pub status: String,
    /// Sentence shown when the file icon is hovered.
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4EntryStatus {
    pub path: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4CreateRequest {
    pub port: String,
    pub user: String,
    pub password: String,
    pub client: String,
    pub root: String,
    pub stream: String,
    pub depot_path: String,
    pub charset: String,
}

struct ConfigFile {
    directory: PathBuf,
    filename: String,
    values: BTreeMap<String, String>,
}

pub(crate) fn probe_workspace(start: &Path) -> AppResult<Option<P4Connection>> {
    let deadline = Instant::now() + Duration::from_millis(1_500);
    p4_connection_with(
        start,
        find_config(start),
        cli::active_p4().is_some(),
        |env, args| cli::run_p4_probe(env, args, deadline),
    )
}

pub fn open_workspace(
    path: &str,
    preview: impl FnOnce(&P4Connection, &[P4Changelist]),
) -> AppResult<P4Open> {
    let start = existing_dir(path)?;
    let Some(connection) = p4_connection(&start)? else {
        return Err(AppError::msg(format!(
            "No Perforce workspace found at {}",
            start.to_string_lossy()
        )));
    };
    match refresh_pending(
        &connection,
        |pending| preview(&connection, pending),
        |_, _| {},
    ) {
        Ok(pending) => Ok(P4Open::Ready {
            connection,
            pending,
        }),
        Err(AppError::P4Login) => Ok(P4Open::Login { connection }),
        Err(err) => Err(err),
    }
}

pub fn refresh_pending(
    connection: &P4Connection,
    preview: impl FnOnce(&[P4Changelist]),
    progress: impl FnMut(&str, Option<u8>),
) -> AppResult<Vec<P4Changelist>> {
    let mut changes = load_pending_summary(connection)?;
    preview(&changes);
    annotate_pending(connection, &mut changes, progress);
    Ok(changes)
}

#[derive(Serialize)]
pub struct OpenedFile {
    change: String,
    file: P4File,
}

/// An exact-path refresh after a file mutation. Changelist and stream mutations
/// use the full summary because they can affect paths outside the selection.
pub fn pending_files(connection: &P4Connection, paths: &[String]) -> AppResult<Vec<OpenedFile>> {
    if paths.is_empty()
        || paths.iter().any(|path| {
            !valid_depot_path(path) || path.contains("...") || path.contains(['*', '@', '#'])
        })
    {
        return Err(AppError::msg("Choose individual depot files."));
    }
    let env = env_for(connection);
    let mut rows = Vec::new();
    for chunk in cli::file_batches(paths) {
        let stdout = cli::run_p4_ok_files(&env, &["-ztag", "opened"], chunk)?;
        for record in parse_ztag(&stdout) {
            if !record.contains_key("depotFile") {
                continue;
            }
            rows.push(OpenedFile {
                change: field(&record, "change"),
                file: file_from_opened(connection, &record),
            });
        }
    }
    browse::annotate_open_files(
        connection,
        rows.iter_mut().map(|row| &mut row.file).collect(),
        |_, _| {},
    );
    Ok(rows)
}

pub fn shelf_diff(
    connection: &P4Connection,
    depot_path: &str,
    change_id: &str,
    ignore_whitespace: bool,
) -> AppResult<FileDiff> {
    let id = require_numbered(change_id)?;
    if !depot_path.starts_with("//") {
        return Err(AppError::msg("Shelf diff needs a depot path."));
    }
    let env = env_for(connection);

    let shelf = format!("{depot_path}@={id}");
    let meta = run_ok(&env, &["-ztag", "files", &shelf], None)?;
    let record = parse_ztag(&meta).into_iter().next().unwrap_or_default();
    let base = field(&record, "rev");
    let have = format!("{depot_path}#{base}");
    let action = field(&record, "action");
    let deleted = action == "delete" || action == "move/delete";
    if deleted || action == "add" || action == "move/add" {
        let spec = if deleted { &have } else { &shelf };
        return printed_file_diff(
            &env,
            depot_path,
            spec,
            file_type_is_binary(&field(&record, "type")),
            deleted,
        );
    }
    cli::preview_diff(
        &env,
        &["diff2", cli::unified_diff(ignore_whitespace), &have, &shelf],
        depot_path,
    )
}

fn workspace_directory(root: &Path, directory: &str) -> AppResult<PathBuf> {
    let directory = PathBuf::from(strip_verbatim_prefix(directory.trim()));
    workspace_directory_path(root, directory)
}

pub(super) fn workspace_directory_path(root: &Path, directory: PathBuf) -> AppResult<PathBuf> {
    let dir = if directory.as_os_str().is_empty() {
        root.to_path_buf()
    } else if directory.is_absolute() {
        directory
    } else {
        root.join(directory)
    };
    if !path_is_within(root, &dir) {
        return Err(AppError::msg("Path is outside the workspace."));
    }
    if !dir.is_dir() {
        return Err(AppError::msg("Folder not found."));
    }
    if !path_is_within(&fs::canonicalize(root)?, &fs::canonicalize(&dir)?) {
        return Err(AppError::msg("Path is outside the workspace."));
    }
    Ok(dir)
}

pub fn submit(connection: &P4Connection, change_id: &str, description: &str) -> AppResult<()> {
    require_description(description)?;
    let env = env_for(connection);
    let (spec, fix_statuses) = change_spec(&env, change_id)?;
    let spec = set_description(&spec, description);
    let args: &[&str] = if fix_statuses {
        &["submit", "-s", "-i"]
    } else {
        &["submit", "-i"]
    };
    run_ok(&env, args, Some(&spec))?;
    Ok(())
}

pub fn save_change(
    connection: &P4Connection,
    change_id: &str,
    description: &str,
) -> AppResult<String> {
    require_description(description)?;
    let env = env_for(connection);
    let (spec, fix_statuses) = change_spec(&env, change_id)?;
    let spec = set_description(&spec, description);
    let args: &[&str] = if fix_statuses {
        &["change", "-s", "-i"]
    } else {
        &["change", "-i"]
    };
    let output = run_ok(&env, args, Some(&spec))?;
    Ok(created_change_id(&output).unwrap_or_else(|| change_id.to_string()))
}

pub fn new_change(connection: &P4Connection, description: &str) -> AppResult<String> {
    require_description(description)?;
    let env = env_for(connection);
    let spec = blank_change_spec(&connection.client, &connection.user, description);
    let output = run_ok(&env, &["change", "-i"], Some(&spec))?;
    created_change_id(&output).ok_or_else(|| AppError::msg(output.trim().to_string()))
}

pub fn delete_change(connection: &P4Connection, change_id: &str) -> AppResult<()> {
    let env = env_for(connection);
    delete_change_with(connection, change_id, |args| run_ok(&env, args, None))
}

fn delete_change_with(
    connection: &P4Connection,
    change_id: &str,
    mut run: impl FnMut(&[&str]) -> AppResult<String>,
) -> AppResult<()> {
    let id = require_numbered(change_id)?;
    if id.parse::<i64>().unwrap_or(0) <= 0 {
        return Err(AppError::msg("Choose a numbered changelist."));
    }
    let spec = run(&["change", "-o", &id])?;
    if spec_field(&spec, "Status") != "pending"
        || spec_field(&spec, "Client") != connection.client
        || spec_field(&spec, "User") != connection.user
    {
        return Err(AppError::msg(
            "Choose your own pending changelist in this workspace.",
        ));
    }
    if !spec_field(&spec, "Stream").is_empty() {
        return Err(AppError::msg(
            "Submit or revert the opened stream definition first.",
        ));
    }
    // The server atomically refuses a changelist with opened files or a shelf.
    run(&["change", "-d", &id])?;
    Ok(())
}

pub fn reopen(connection: &P4Connection, change_id: &str, files: &[String]) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let target = if change_id == "default" {
        "default"
    } else {
        change_id
    };
    let env = env_for(connection);
    let mut args = vec!["reopen".to_string(), "-c".into(), target.into()];
    args.extend(
        files
            .iter()
            .map(|path| workspace_file_spec(&connection.root, path)),
    );
    run_owned(&env, &args, None)?;
    Ok(())
}

pub fn revert(connection: &P4Connection, files: &[String], wipe: &[String]) -> AppResult<()> {
    if files.is_empty() && wipe.is_empty() {
        return Err(AppError::msg("Choose a file to revert."));
    }
    let env = env_for(connection);
    revert_with(&env, files, false)?;
    revert_with(&env, wipe, true)?;
    Ok(())
}

fn revert_with(env: &P4Env, files: &[String], wipe: bool) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut args = vec!["revert".to_string()];
    if wipe {
        args.push("-w".into());
    }
    args.extend(
        files
            .iter()
            .map(|path| workspace_file_spec(&env.cwd.to_string_lossy(), path)),
    );
    run_owned(env, &args, None)?;
    Ok(())
}

pub fn revert_unchanged(
    connection: &P4Connection,
    change_id: Option<&str>,
    paths: &[String],
) -> AppResult<()> {
    let env = env_for(connection);
    let args = revert_unchanged_args(connection, change_id, paths)?;
    run_owned(&env, &args, None)?;
    Ok(())
}

fn revert_unchanged_args(
    connection: &P4Connection,
    change_id: Option<&str>,
    paths: &[String],
) -> AppResult<Vec<String>> {
    let mut args = vec!["revert".into(), "-a".into()];
    if let Some(change) = change_id {
        let id = if change == "default" {
            change.to_string()
        } else {
            require_numbered(change)?
        };
        args.extend(["-c".into(), id]);
    }
    if paths.is_empty() {
        if !valid_client_name(&connection.client) {
            return Err(AppError::msg("Choose a workspace."));
        }
        args.push(format!("//{}/...", connection.client));
    } else {
        if paths.iter().any(|path| path.trim().is_empty()) {
            return Err(AppError::msg("Choose files to revert."));
        }
        args.extend(
            paths
                .iter()
                .map(|path| workspace_file_spec(&connection.root, path)),
        );
    }
    Ok(args)
}

pub fn submit_shelf(
    connection: &P4Connection,
    change_id: &str,
    description: &str,
) -> AppResult<()> {
    require_description(description)?;
    let id = require_numbered(change_id)?;
    let pending = load_pending_summary(connection)?;
    let change = pending
        .iter()
        .find(|change| change.id == id)
        .ok_or_else(|| {
            AppError::msg("Choose your own pending shelved changelist in this workspace.")
        })?;
    validate_shelf_submission(connection, change)?;
    save_change(connection, &id, description)?;
    run_ok(&env_for(connection), &["submit", "-e", &id], None)?;
    Ok(())
}

fn validate_shelf_submission(connection: &P4Connection, change: &P4Changelist) -> AppResult<()> {
    if change.user != connection.user
        || change.client != connection.client
        || change.status != "pending"
        || !change.shelved
    {
        return Err(AppError::msg(
            "Choose your own pending shelved changelist in this workspace.",
        ));
    }
    if change.files.iter().any(|file| !file.shelved) || change.stream.is_some() {
        return Err(AppError::msg(
            "Move or revert the opened changes in this changelist before submitting its shelf.",
        ));
    }
    Ok(())
}

pub fn shelve(connection: &P4Connection, change_id: &str, files: &[String]) -> AppResult<()> {
    let id = require_numbered(change_id)?;
    let env = env_for(connection);
    let mut args = vec!["shelve".to_string(), "-f".into(), "-c".into(), id];
    args.extend(
        files
            .iter()
            .map(|path| workspace_file_spec(&connection.root, path)),
    );
    run_owned(&env, &args, None)?;
    Ok(())
}

pub fn delete_shelf(connection: &P4Connection, change_id: &str) -> AppResult<()> {
    let id = require_numbered(change_id)?;
    let env = env_for(connection);
    run_ok(&env, &["shelve", "-d", "-c", &id], None)?;
    Ok(())
}

fn empty_diff(path: &str) -> FileDiff {
    FileDiff {
        path: path.to_string(),
        old_path: None,
        binary: false,
        truncated: false,
        lines: Vec::new(),
    }
}

pub(super) fn workspace_file_spec(root: &str, path: &str) -> String {
    file_spec(&workspace_cli_path(root, path))
}

pub(super) fn revision_file_spec(
    root: &str,
    path: &str,
    recursive: bool,
    suffix: &str,
) -> AppResult<String> {
    let path = workspace_cli_path(root, path);
    if !path.starts_with("//") && !Path::new(&path).is_absolute() {
        return Err(AppError::msg("Choose a file or folder."));
    }
    if !recursive {
        return Ok(file_at(&path, suffix));
    }
    let spec = file_spec(&path);
    if spec == "//" {
        return Ok(format!("//...{suffix}"));
    }
    let (directory, separator) = if cfg!(windows) && !spec.starts_with("//") {
        let separator = if spec.contains('\\') { '\\' } else { '/' };
        (spec.trim_end_matches(['/', '\\']), separator)
    } else {
        (spec.trim_end_matches('/'), '/')
    };
    Ok(format!("{directory}{separator}...{suffix}"))
}

fn workspace_cli_path(root: &str, path: &str) -> String {
    let path = strip_verbatim_prefix(path);
    if cfg!(windows) {
        if let Some(local) = local_unc_path(root, &path) {
            return local;
        }
    }
    path
}

/// A forward-slash UNC path inside this workspace is local, even though it begins with //.
fn local_unc_path(root: &str, path: &str) -> Option<String> {
    let normalize = |value: &str| {
        let value = value.replace('\\', "/");
        if let Some(rest) = value.strip_prefix("//?/UNC/") {
            format!("//{rest}")
        } else {
            value
        }
    };
    let root = normalize(root);
    let path = normalize(path);
    if !root.starts_with("//") || !path.starts_with("//") {
        return None;
    }
    let root = root.trim_end_matches('/');
    let prefix = path.get(..root.len())?;
    if !prefix.eq_ignore_ascii_case(root)
        || (path.len() != root.len() && path.as_bytes().get(root.len()) != Some(&b'/'))
    {
        return None;
    }
    Some(path.replace('/', "\\"))
}

/// Depot/client paths returned by p4 already contain filespec escapes; local paths do not.
fn file_spec(path: &str) -> String {
    if path.starts_with("//") {
        path.to_string()
    } else {
        escape_p4_path(path)
    }
}

fn escape_p4_path(path: &str) -> String {
    path.replace('%', "%25")
        .replace('#', "%23")
        .replace('@', "%40")
        .replace('*', "%2A")
}

fn unescape_p4_path(path: &str) -> String {
    path.replace("%40", "@")
        .replace("%23", "#")
        .replace("%2A", "*")
        .replace("%2a", "*")
        .replace("%25", "%")
}

pub fn file_action(
    connection: &P4Connection,
    action: &str,
    paths: &[String],
    change_id: Option<&str>,
) -> AppResult<()> {
    let args = file_action_args(connection, action, paths, change_id)?;
    run_owned(&env_for(connection), &args, None)?;
    Ok(())
}

fn file_action_args(
    connection: &P4Connection,
    action: &str,
    paths: &[String],
    change_id: Option<&str>,
) -> AppResult<Vec<String>> {
    let command = match action {
        "edit" | "add" | "delete" | "lock" | "unlock" => action,
        _ => return Err(AppError::msg("Unsupported file action.")),
    };
    if paths.is_empty() {
        return Err(AppError::msg("Choose a file."));
    }
    let mut args = vec![command.to_string()];
    if matches!(command, "lock" | "unlock") {
        let id = change_id.map(str::trim).unwrap_or_default();
        if id != "default"
            && (id.is_empty()
                || !id.bytes().all(|byte| byte.is_ascii_digit())
                || id.parse::<i64>().unwrap_or(0) <= 0)
        {
            return Err(AppError::msg(
                "Choose a pending changelist to lock or unlock files.",
            ));
        }
        for path in paths {
            let depot = path.starts_with("//") && local_unc_path(&connection.root, path).is_none();
            if path.is_empty()
                || path.chars().any(|ch| matches!(ch, '\0' | '\n' | '\r'))
                || path.contains("...")
                || (depot && path.contains(['*', '#', '@']))
                || (!depot && !Path::new(path).is_absolute())
            {
                return Err(AppError::msg(
                    "Choose explicit opened files to lock or unlock.",
                ));
            }
        }
        // Numbered changelists need -c, especially for unlock. Always include
        // the selected files; omitting them would affect the whole changelist.
        args.extend(["-c".to_string(), id.to_string()]);
    }
    if command == "add" {
        // Unlike other commands, add -f needs literal filenames, including wildcards.
        args.push("-f".into());
        args.extend(
            paths
                .iter()
                .map(|path| workspace_cli_path(&connection.root, path)),
        );
    } else {
        args.extend(
            paths
                .iter()
                .map(|path| workspace_file_spec(&connection.root, path)),
        );
    }
    Ok(args)
}

pub fn move_file(connection: &P4Connection, source: &str, destination: &str) -> AppResult<()> {
    let env = env_for(connection);
    move_file_with(connection, source, destination, |args| {
        run_ok(&env, args, None)
    })
}

fn move_file_with(
    connection: &P4Connection,
    source: &str,
    destination: &str,
    mut run: impl FnMut(&[&str]) -> AppResult<String>,
) -> AppResult<()> {
    let (source, target) = move_file_paths(Path::new(&connection.root), source, destination)?;
    let from = workspace_file_spec(&connection.root, &source.to_string_lossy());
    let to = workspace_file_spec(&connection.root, &target.to_string_lossy());
    let meta = run(&["-ztag", "fstat", "-T", "depotFile,action", &from])?;
    let record = parse_ztag(&meta).into_iter().next().unwrap_or_default();
    if field(&record, "depotFile").is_empty() {
        return Err(AppError::msg("Choose a versioned workspace file."));
    }
    let action = field(&record, "action");
    match action.as_str() {
        "" => {
            run(&["edit", &from])?;
        }
        "edit" | "add" | "move/add" => {}
        _ => {
            return Err(AppError::msg(
                "Resolve or revert this file's pending action before moving it.",
            ))
        }
    }
    // Never force an overwrite or undo an edit after failure: local content must survive.
    run(&["move", &from, &to])?;
    Ok(())
}

fn move_file_paths(root: &Path, source: &str, destination: &str) -> AppResult<(PathBuf, PathBuf)> {
    let source = PathBuf::from(strip_verbatim_prefix(source));
    if !source.is_absolute() {
        return Err(AppError::msg("Choose a local workspace file."));
    }
    let parent = source
        .parent()
        .ok_or_else(|| AppError::msg("Choose a file."))?;
    let source_parent = workspace_directory_path(root, parent.to_path_buf())?;
    let source = fs::canonicalize(source_parent)?.join(
        source
            .file_name()
            .ok_or_else(|| AppError::msg("Choose a file."))?,
    );
    if !fs::symlink_metadata(&source)?.file_type().is_file() {
        return Err(AppError::msg("Choose a regular workspace file."));
    }
    let relative = if cfg!(windows) {
        destination.replace('\\', "/")
    } else {
        destination.to_string()
    };
    if relative.is_empty()
        || relative.contains('\0')
        || relative.starts_with('/')
        || relative.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || part.contains(':')
                || part.contains("...")
        })
        || Path::new(&relative).has_root()
    {
        return Err(AppError::msg(
            "Enter a relative destination inside this workspace.",
        ));
    }
    let relative = Path::new(&relative);
    let parent = relative.parent().unwrap_or_else(|| Path::new(""));
    let target_parent = workspace_directory_path(root, parent.to_path_buf())?;
    let target = fs::canonicalize(target_parent)?.join(
        relative
            .file_name()
            .ok_or_else(|| AppError::msg("Enter a file name."))?,
    );
    match fs::symlink_metadata(&target) {
        Ok(_) => {
            return Err(AppError::msg(
                "The destination already exists. Choose another file name.",
            ))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    Ok((source, target))
}

pub fn login(connection: &P4Connection, password: &str) -> AppResult<()> {
    cli::login(&env_for(connection), password)
}

pub fn create_workspace(
    request: P4CreateRequest,
    mut progress: impl FnMut(&str, Option<u8>),
) -> AppResult<P4Connection> {
    let port = request.port.trim().to_string();
    let user = request.user.trim().to_string();
    let client = request.client.trim().to_string();
    let stream = request.stream.trim().to_string();
    let depot_path = request.depot_path.trim().to_string();
    let charset = normalize_charset(&request.charset);
    if port.is_empty() || port.contains(char::is_whitespace) {
        return Err(AppError::msg(
            "Enter a server address, for example ssl:perforce.example.com:1666.",
        ));
    }
    if user.is_empty() || user.contains(char::is_whitespace) {
        return Err(AppError::msg("Enter a Perforce user."));
    }
    if !valid_client_name(&client) {
        return Err(AppError::msg(
            "Client name can use letters, numbers, dots, hyphens, and underscores.",
        ));
    }
    if stream.is_empty() && depot_path.is_empty() {
        return Err(AppError::msg("Enter a stream or a depot path."));
    }
    if !stream.is_empty() && !depot_path.is_empty() {
        return Err(AppError::msg("Enter a stream or a depot path, not both."));
    }
    if !stream.is_empty() && !valid_depot_path(&stream) {
        return Err(AppError::msg("Stream should look like //depot/main."));
    }
    if !depot_path.is_empty() && !valid_depot_path(&depot_path) {
        return Err(AppError::msg(
            "Depot path should look like //depot/project.",
        ));
    }
    let root = PathBuf::from(strip_verbatim_prefix(request.root.trim()));
    if !root.is_absolute() {
        return Err(AppError::msg(
            "Choose an absolute folder for the workspace.",
        ));
    }
    fs::create_dir_all(&root)?;
    let env = P4Env {
        cwd: root.clone(),
        port: port.clone(),
        user: user.clone(),
        client: client.clone(),
        charset: charset.clone(),
    };
    if !request.password.is_empty() {
        cli::login(&env, request.password.trim())?;
    }
    if client_exists(&env, &client)? {
        return Err(AppError::msg(format!("Client '{client}' already exists.")));
    }
    let spec = if stream.is_empty() {
        classic_client_spec(&client, &user, &root.to_string_lossy(), &depot_path)
    } else {
        let current = run_ok(&env, &["client", "-S", &stream, "-o", &client], None)?;
        set_spec_field(&current, "Root", &root.to_string_lossy())
    };
    run_ok(&env, &["client", "-i"], Some(&spec))?;
    write_config(&root, &env)?;
    let connection = connection_after_create(&env, &root, &stream)?;
    if let Err(err) = sync(&connection, &[], false, &mut progress) {
        return Err(AppError::msg(format!(
            "Workspace '{client}' was created, but sync failed: {err}"
        )));
    }
    Ok(connection)
}

pub fn check_connection(auth: &P4Auth) -> AppResult<P4CheckedConnection> {
    let env = prepare_auth(auth)?;
    let info = run_ok(&env, &["-ztag", "info"], None)?;
    let record = parse_ztag(&info).into_iter().next().unwrap_or_default();
    let server = record
        .get("serverAddress")
        .filter(|value| known_p4_value(value))
        .cloned()
        .unwrap_or_else(|| env.port.clone());
    Ok(P4CheckedConnection {
        server,
        clients: list_clients(&env)?,
    })
}

pub fn list_streams(auth: &P4Auth) -> AppResult<Vec<P4StreamOption>> {
    let env = prepare_auth(auth)?;
    let stdout = run_ok(&env, &["-ztag", "streams", "-m", "2000"], None)?;
    let mut streams = Vec::new();
    for record in parse_ztag(&stdout) {
        let path = field(&record, "Stream");
        if !valid_depot_path(&path) {
            continue;
        }
        streams.push(P4StreamOption {
            path,
            kind: field(&record, "Type"),
            parent: field(&record, "Parent"),
        });
    }
    streams.sort_by_key(|item| item.path.to_lowercase());
    Ok(streams)
}

pub fn list_depot_dirs(auth: &P4Auth, path: &str) -> AppResult<Vec<P4DepotEntry>> {
    let env = prepare_auth(auth)?;
    let path = path.trim().trim_end_matches('/');
    if path.is_empty() || path == "//" {
        let stdout = run_ok(&env, &["-ztag", "depots"], None)?;
        let mut entries = Vec::new();
        for record in parse_ztag(&stdout) {
            let name = field(&record, "name");
            if name.is_empty() || name.contains([' ', '*', '?', '#', '@']) {
                continue;
            }
            entries.push(P4DepotEntry {
                path: format!("//{name}"),
                dir: true,
            });
        }
        entries.sort_by_key(|item| item.path.to_lowercase());
        return Ok(entries);
    }
    if !valid_depot_path(path) {
        return Err(AppError::msg(
            "Depot path should look like //depot/project.",
        ));
    }
    let spec = format!("{path}/*");
    let stdout = run_ok(&env, &["-ztag", "dirs", &spec], None)?;
    let mut entries = Vec::new();
    for record in parse_ztag(&stdout) {
        let dir = field(&record, "dir");
        if !valid_depot_path(&dir) {
            continue;
        }
        entries.push(P4DepotEntry {
            path: dir,
            dir: true,
        });
    }
    entries.sort_by_key(|item| item.path.to_lowercase());
    Ok(entries)
}

/// Point a local client root at this server user and client, then return that root.
pub fn prepare_client(auth: &P4Auth, name: &str) -> AppResult<String> {
    let name = name.trim();
    if !valid_client_name(name) {
        return Err(AppError::msg(
            "Client name can use letters, numbers, dots, hyphens, and underscores.",
        ));
    }
    let mut env = prepare_auth(auth)?;
    env.client = name.to_string();
    let stdout = run_ok(&env, &["-ztag", "info"], None)?;
    let record = parse_ztag(&stdout).into_iter().next().unwrap_or_default();
    let root_text = record
        .get("clientRoot")
        .filter(|value| known_p4_value(value))
        .cloned()
        .unwrap_or_default();
    if root_text.is_empty() {
        return Err(AppError::msg("That client has no local root."));
    }
    let root = PathBuf::from(strip_verbatim_prefix(&root_text));
    if !root.is_dir() {
        return Err(AppError::msg(format!(
            "Client root is not on this machine: {}",
            root.display()
        )));
    }
    update_config_file(&root, &env)?;
    Ok(root.to_string_lossy().into_owned())
}

fn prepare_auth(auth: &P4Auth) -> AppResult<P4Env> {
    let port = auth.port.trim().to_string();
    let user = auth.user.trim().to_string();
    if port.is_empty() || port.contains(char::is_whitespace) {
        return Err(AppError::msg(
            "Enter a server address, for example ssl:perforce.example.com:1666.",
        ));
    }
    if user.is_empty() || user.contains(char::is_whitespace) {
        return Err(AppError::msg("Enter a Perforce user."));
    }
    let env = P4Env {
        cwd: PathBuf::new(),
        port,
        user,
        client: String::new(),
        charset: normalize_charset(&auth.charset),
    };
    if !auth.password.trim().is_empty() {
        cli::login(&env, auth.password.trim())?;
    }
    Ok(env)
}

pub fn list_users(connection: &P4Connection) -> AppResult<Vec<String>> {
    let env = env_for(connection);
    let stdout = run_ok(&env, &["-ztag", "users", "-m", "2000"], None)?;
    let mut users = Vec::new();
    for record in parse_ztag(&stdout) {
        let name = field(&record, "User");
        if valid_client_name(&name) && !users.contains(&name) {
            users.push(name);
        }
    }
    users.sort_by_key(|item| item.to_lowercase());
    Ok(users)
}

pub fn list_user_clients(connection: &P4Connection, user: &str) -> AppResult<Vec<String>> {
    let user = require_name(user)?;
    let env = env_for(connection);
    let stdout = run_ok(&env, &["-ztag", "clients", "-u", &user], None)?;
    let mut clients = Vec::new();
    for record in parse_ztag(&stdout) {
        let name = field(&record, "client");
        if valid_client_name(&name) && !clients.contains(&name) {
            clients.push(name);
        }
    }
    clients.sort_by_key(|item| item.to_lowercase());
    Ok(clients)
}

fn list_clients(env: &P4Env) -> AppResult<Vec<P4ClientOption>> {
    let stdout = run_ok(env, &["-ztag", "clients", "-u", &env.user], None)?;
    let mut clients = Vec::new();
    for record in parse_ztag(&stdout) {
        let name = field(&record, "client");
        if !valid_client_name(&name) {
            continue;
        }
        let stream = record
            .get("Stream")
            .cloned()
            .filter(|value| known_p4_value(value))
            .unwrap_or_default();
        let description = record
            .get("Description")
            .map(|value| {
                value
                    .lines()
                    .find(|line| !line.trim().is_empty())
                    .unwrap_or("")
                    .trim()
                    .to_string()
            })
            .unwrap_or_default();
        clients.push(P4ClientOption {
            name,
            root: record.get("Root").cloned().unwrap_or_default(),
            stream,
            description,
        });
    }
    clients.sort_by_key(|item| item.name.to_lowercase());
    Ok(clients)
}

pub(super) fn connection_after_create(
    env: &P4Env,
    root: &Path,
    stream: &str,
) -> AppResult<P4Connection> {
    let stdout = run_ok(env, &["-ztag", "info"], None).unwrap_or_default();
    let record = parse_ztag(&stdout).into_iter().next().unwrap_or_default();
    let reported = record
        .get("clientRoot")
        .map(|value| PathBuf::from(strip_verbatim_prefix(value)));
    let root = reported.unwrap_or_else(|| root.to_path_buf());
    let reported_stream = record
        .get("clientStream")
        .cloned()
        .filter(|value| known_p4_value(value));
    Ok(P4Connection {
        root: root.to_string_lossy().into_owned(),
        port: first_text(Some(&env.port), &field(&record, "serverAddress")),
        user: first_text(record.get("userName"), &env.user),
        client: first_text(record.get("clientName"), &env.client),
        charset: env.charset.clone(),
        stream: reported_stream.or_else(|| {
            if stream.is_empty() {
                None
            } else {
                Some(stream.to_string())
            }
        }),
        server: record.get("serverVersion").cloned().unwrap_or_default(),
    })
}

fn load_pending_summary(connection: &P4Connection) -> AppResult<Vec<P4Changelist>> {
    let env = env_for(connection);
    let rows = cli::read_session::pending(&env, connection.stream.as_deref(), || {
        pending_cli_rows(&env, connection)
    })?;
    let cli::read_session::PendingRows {
        pending,
        shelved,
        opened,
        description: default_description,
    } = rows;
    let open_stream = opened.iter().find_map(|record| {
        stream_from_record(record).map(|stream| {
            let change = field(record, "change");
            (
                if change.is_empty() {
                    "default".to_string()
                } else {
                    change
                },
                stream,
            )
        })
    });
    let mut by_change: BTreeMap<String, Vec<P4File>> = BTreeMap::new();
    for record in &opened {
        if !record.contains_key("depotFile") {
            continue;
        }
        let change = {
            let value = field(record, "change");
            if value.is_empty() {
                "default".to_string()
            } else {
                value
            }
        };
        by_change
            .entry(change)
            .or_default()
            .push(file_from_opened(connection, record));
    }
    let mut changes = vec![P4Changelist {
        id: "default".to_string(),
        user: connection.user.clone(),
        client: connection.client.clone(),
        status: "pending".to_string(),
        description: default_description,
        time: 0,
        shelved: false,
        files: by_change.remove("default").unwrap_or_default(),
        stream: None,
        shelved_stream: None,
    }];
    let numbered = pending_summaries(connection, pending, shelved, by_change);
    changes.extend(numbered);
    for change in &mut changes {
        change
            .files
            .sort_by_cached_key(|file| file.depot_path.to_lowercase());
        change.stream = open_stream
            .as_ref()
            .filter(|(id, _)| id == &change.id)
            .map(|(_, stream)| stream.clone());
    }
    Ok(changes)
}

fn pending_cli_rows(
    env: &P4Env,
    connection: &P4Connection,
) -> AppResult<cli::read_session::PendingRows> {
    let changes = |status| {
        run_ok(
            env,
            &[
                "-ztag",
                "changes",
                "-s",
                status,
                "-c",
                &connection.client,
                "-L",
            ],
            None,
        )
    };
    let (pending_text, shelved_text, opened, default_description) = std::thread::scope(|scope| {
        let pending = scope.spawn(|| changes("pending"));
        let shelves = scope.spawn(|| super::review::allow_empty(changes("shelved")));
        let description = scope.spawn(|| {
            run_ok(env, &["change", "-o"], None)
                .map(|spec| read_description(&spec))
                .unwrap_or_default()
        });
        let opened = parse_ztag(&run_ok(env, &["-ztag", "opened"], None)?);
        Ok::<_, AppError>((
            pending
                .join()
                .map_err(|_| AppError::msg("Could not read pending changelists"))??,
            shelves
                .join()
                .map_err(|_| AppError::msg("Could not read shelved changelists"))??,
            opened,
            description.join().unwrap_or_default(),
        ))
    })?;
    Ok(cli::read_session::PendingRows {
        pending: parse_ztag(&pending_text),
        shelved: parse_ztag(&shelved_text),
        opened,
        description: default_description,
    })
}

fn pending_summaries(
    connection: &P4Connection,
    pending: Vec<ZtagRecord>,
    shelves: Vec<ZtagRecord>,
    mut opened: BTreeMap<String, Vec<P4File>>,
) -> Vec<P4Changelist> {
    let mut shelves: BTreeMap<_, _> = shelves
        .into_iter()
        .filter_map(|record| Some((record.get("change")?.clone(), record)))
        .collect();
    let mut changes = Vec::new();
    for record in pending {
        let Some(id) = record.get("change") else {
            continue;
        };
        let files = opened.remove(id).unwrap_or_default();
        changes.push(change_from_record(
            &record,
            files,
            shelves.remove(id).is_some(),
        ));
    }
    for (id, record) in shelves {
        changes.push(change_from_record(
            &record,
            opened.remove(&id).unwrap_or_default(),
            true,
        ));
    }
    for (id, files) in opened {
        changes.push(P4Changelist {
            id,
            files,
            user: connection.user.clone(),
            client: connection.client.clone(),
            status: "pending".to_string(),
            description: String::new(),
            time: 0,
            shelved: false,
            stream: None,
            shelved_stream: None,
        });
    }
    changes.sort_by_key(|change| std::cmp::Reverse(change_number(&change.id)));
    changes
}

fn file_from_opened(connection: &P4Connection, record: &ZtagRecord) -> P4File {
    P4File {
        depot_path: field(record, "depotFile"),
        local_path: local_from_client(
            Path::new(&connection.root),
            &connection.client,
            &field(record, "clientFile"),
        ),
        action: field(record, "action"),
        rev: field(record, "rev"),
        shelved: false,
        binary: file_type_is_binary(&field(record, "type")),
        status: String::new(),
        detail: String::new(),
    }
}

pub(super) fn files_from_groups(
    connection: &P4Connection,
    groups: &[ZtagRecord],
    shelved: bool,
) -> Vec<P4File> {
    groups
        .iter()
        .filter_map(|group| {
            let depot_path = field(group, "depotFile");
            if depot_path.is_empty() {
                return None;
            }
            Some(P4File {
                local_path: local_from_client(
                    Path::new(&connection.root),
                    &connection.client,
                    &field(group, "clientFile"),
                ),
                depot_path,
                action: field(group, "action"),
                rev: field(group, "rev"),
                shelved,
                binary: file_type_is_binary(&field(group, "type")),
                status: String::new(),
                detail: String::new(),
            })
        })
        .collect()
}

pub(super) fn stream_from_record(record: &ZtagRecord) -> Option<P4StreamChange> {
    let path = record
        .get("stream")
        .filter(|path| path.starts_with("//"))?
        .clone();
    Some(P4StreamChange {
        path,
        base_change: record
            .get("streamHaveChange")
            .or_else(|| record.get("haveChange"))
            .cloned()
            .unwrap_or_default(),
    })
}

pub(super) fn change_from_record(
    record: &ZtagRecord,
    files: Vec<P4File>,
    shelved: bool,
) -> P4Changelist {
    P4Changelist {
        id: field(record, "change"),
        user: field(record, "user"),
        client: field(record, "client"),
        status: {
            let status = field(record, "status");
            if status.is_empty() {
                "submitted".to_string()
            } else {
                status
            }
        },
        description: clean_description(&field(record, "desc")),
        time: field_i64(record, "time"),
        shelved,
        files,
        stream: if shelved {
            None
        } else {
            stream_from_record(record)
        },
        shelved_stream: if shelved {
            stream_from_record(record)
        } else {
            None
        },
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4Location {
    pub depot: String,
    pub local: String,
}

/// Map a workspace or depot path to the other side of the client view.
pub fn locate(connection: &P4Connection, path: &str) -> AppResult<P4Location> {
    let path = workspace_cli_path(&connection.root, path.trim());
    let depot_spec = path.starts_with("//");
    let spec = trim_location_separators(path.trim(), depot_spec);
    if spec.is_empty() || spec == "//" {
        return Err(AppError::msg("Choose a file or folder."));
    }
    let env = env_for(connection);
    let encoded = file_spec(spec);
    let stdout = run_ok(&env, &["-ztag", "where", &encoded], None)?;
    let wanted = normalize_location(spec, depot_spec);
    let mut fallback = None;
    for record in parse_ztag(&stdout) {
        if record.contains_key("unmap") {
            continue;
        }
        let depot = mapped_location(&field(&record, "depotFile"), true);
        let local = mapped_location(&field(&record, "path"), false);
        if depot.is_empty() || local.is_empty() {
            continue;
        }
        let location = P4Location { depot, local };
        let matching_path = if depot_spec {
            &location.depot
        } else {
            &location.local
        };
        if normalize_location(matching_path, depot_spec) == wanted {
            return Ok(location);
        }
        if fallback.is_none() {
            fallback = Some(location);
        }
    }
    fallback.ok_or_else(|| AppError::msg("That path is not in this workspace."))
}

fn trim_location_separators(value: &str, depot: bool) -> &str {
    if cfg!(windows) && !depot {
        value.trim_end_matches(['/', '\\'])
    } else {
        value.trim_end_matches('/')
    }
}

fn mapped_location(value: &str, depot: bool) -> String {
    let value = trim_location_separators(value.trim(), depot);
    let value = value
        .strip_suffix("/...")
        .or_else(|| {
            if cfg!(windows) && !depot {
                value.strip_suffix("\\...")
            } else {
                None
            }
        })
        .unwrap_or(value);
    trim_location_separators(value, depot).to_string()
}

fn normalize_location(value: &str, depot: bool) -> String {
    let location = mapped_location(value, depot);
    if depot {
        location
    } else {
        local_path_key(&location)
    }
}

fn local_from_client(root: &Path, client: &str, client_file: &str) -> String {
    let prefix = format!("//{client}/");
    let Some(relative) = client_file.strip_prefix(&prefix) else {
        return String::new();
    };
    if relative.is_empty() {
        return root.to_string_lossy().into_owned();
    }
    root.join(unescape_p4_path(relative).replace('/', std::path::MAIN_SEPARATOR_STR))
        .to_string_lossy()
        .into_owned()
}

fn p4_connection(start: &Path) -> AppResult<Option<P4Connection>> {
    p4_connection_with(
        start,
        find_config(start),
        cli::active_p4().is_some(),
        |env, args| run_ok(env, args, None),
    )
}

fn p4_connection_with(
    start: &Path,
    config: Option<ConfigFile>,
    available: bool,
    mut run: impl FnMut(&P4Env, &[&str]) -> AppResult<String>,
) -> AppResult<Option<P4Connection>> {
    if !available {
        if config.as_ref().is_some_and(config_is_workspace) {
            return Err(AppError::P4Missing);
        }
        return Ok(None);
    }
    let env = match &config {
        Some(config) if config_is_workspace(config) => env_from_config(start, config),
        _ => ambient_env(start, &mut run),
    };
    match run(&env, &["-ztag", "info"]) {
        Ok(stdout) => Ok(connection_from_info(start, &env, &stdout)),
        Err(_) => Ok(config
            .filter(config_is_workspace)
            .map(|config| connection_from_config(&config))),
    }
}

fn connection_from_info(start: &Path, env: &P4Env, stdout: &str) -> Option<P4Connection> {
    let record = parse_ztag(stdout).into_iter().next()?;
    let client = field(&record, "clientName");
    let root = field(&record, "clientRoot");
    if !known_p4_value(&client) || !known_p4_value(&root) {
        return None;
    }
    let root_path = PathBuf::from(strip_verbatim_prefix(&root));
    if !path_is_within(&root_path, start) {
        return None;
    }
    let stream = record
        .get("clientStream")
        .cloned()
        .filter(|value| known_p4_value(value));
    Some(P4Connection {
        root: root_path.to_string_lossy().into_owned(),
        port: first_text(Some(&env.port), &field(&record, "serverAddress")),
        user: first_text(record.get("userName"), &env.user),
        client,
        charset: env.charset.clone(),
        stream,
        server: record.get("serverVersion").cloned().unwrap_or_default(),
    })
}

fn ambient_env(start: &Path, run: &mut impl FnMut(&P4Env, &[&str]) -> AppResult<String>) -> P4Env {
    let mut env = P4Env {
        cwd: start.to_path_buf(),
        port: String::new(),
        user: String::new(),
        client: String::new(),
        charset: String::new(),
    };
    if let Ok(text) = run(&env, &["set"]) {
        let map = parse_p4_set(&text);
        env.port = map.get("P4PORT").cloned().unwrap_or_default();
        env.user = map.get("P4USER").cloned().unwrap_or_default();
        env.client = map.get("P4CLIENT").cloned().unwrap_or_default();
        env.charset = normalize_charset(map.get("P4CHARSET").map(String::as_str).unwrap_or(""));
    }
    env
}

fn env_from_config(start: &Path, config: &ConfigFile) -> P4Env {
    P4Env {
        cwd: start.to_path_buf(),
        port: config.values.get("P4PORT").cloned().unwrap_or_default(),
        user: config.values.get("P4USER").cloned().unwrap_or_default(),
        client: config.values.get("P4CLIENT").cloned().unwrap_or_default(),
        charset: normalize_charset(
            config
                .values
                .get("P4CHARSET")
                .map(String::as_str)
                .unwrap_or(""),
        ),
    }
}

fn connection_from_config(config: &ConfigFile) -> P4Connection {
    P4Connection {
        root: config.directory.to_string_lossy().into_owned(),
        port: config.values.get("P4PORT").cloned().unwrap_or_default(),
        user: config.values.get("P4USER").cloned().unwrap_or_default(),
        client: config.values.get("P4CLIENT").cloned().unwrap_or_default(),
        charset: normalize_charset(
            config
                .values
                .get("P4CHARSET")
                .map(String::as_str)
                .unwrap_or(""),
        ),
        stream: None,
        server: String::new(),
    }
}

fn config_is_workspace(config: &ConfigFile) -> bool {
    config
        .values
        .get("P4PORT")
        .is_some_and(|value| !value.trim().is_empty())
        && config
            .values
            .get("P4CLIENT")
            .is_some_and(|value| !value.trim().is_empty())
}

fn find_config(start: &Path) -> Option<ConfigFile> {
    let names = config_names();
    let mut current = Some(start);
    while let Some(dir) = current {
        for name in &names {
            let file = dir.join(name);
            if !file.is_file() {
                continue;
            }
            if let Some(values) = read_config(&file) {
                return Some(ConfigFile {
                    directory: dir.to_path_buf(),
                    filename: name.clone(),
                    values,
                });
            }
        }
        current = dir.parent();
    }
    None
}

fn config_names() -> Vec<String> {
    let mut names = Vec::new();
    if let Ok(name) = std::env::var("P4CONFIG") {
        let name = name.trim();
        if !name.is_empty() && !name.contains(['/', '\\']) {
            names.push(name.to_string());
        }
    }
    for fallback in [".p4config", "p4config.txt", ".p4config.txt"] {
        if !names.iter().any(|name| name.eq_ignore_ascii_case(fallback)) {
            names.push(fallback.to_string());
        }
    }
    names
}

fn read_config(path: &Path) -> Option<BTreeMap<String, String>> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > 65_536 {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let text = text.trim_start_matches('\u{feff}');
    Some(parse_p4config(text))
}

fn client_exists(env: &P4Env, name: &str) -> AppResult<bool> {
    let stdout = run_ok(env, &["clients", "-e", name], None)?;
    Ok(stdout
        .lines()
        .any(|line| line.split_whitespace().nth(1) == Some(name)))
}

fn write_config(root: &Path, env: &P4Env) -> AppResult<()> {
    update_config_file(root, env)
}

pub(super) fn update_config_file(root: &Path, env: &P4Env) -> AppResult<()> {
    let names = config_names();
    let path = names
        .iter()
        .map(|name| root.join(name))
        .find(|path| path.is_file())
        .unwrap_or_else(|| {
            root.join(
                names
                    .first()
                    .cloned()
                    .unwrap_or_else(|| ".p4config".to_string()),
            )
        });
    let mut values = if path.is_file() {
        read_config(&path).unwrap_or_default()
    } else {
        BTreeMap::new()
    };
    values.insert("P4PORT".to_string(), env.port.clone());
    values.insert("P4USER".to_string(), env.user.clone());
    values.insert("P4CLIENT".to_string(), env.client.clone());
    if env.charset.is_empty() {
        values.remove("P4CHARSET");
    } else {
        values.insert("P4CHARSET".to_string(), env.charset.clone());
    }
    let mut text = String::new();
    for (key, value) in &values {
        text.push_str(key);
        text.push('=');
        text.push_str(value);
        text.push('\n');
    }
    fs::write(path, text)?;
    Ok(())
}

fn change_spec(env: &P4Env, change_id: &str) -> AppResult<(String, bool)> {
    if change_id.is_empty() || change_id == "default" || change_id == "new" {
        // A new -s form marks JobView suggestions as ignore. Keep the native
        // default form until a numbered changelist has explicit fix records.
        Ok((run_ok(env, &["change", "-o"], None)?, false))
    } else {
        Ok((run_ok(env, &["change", "-s", "-o", change_id], None)?, true))
    }
}

const MAX_PREVIEW_BYTES: usize = 2_000_000;

fn printed_file_diff(
    env: &P4Env,
    path: &str,
    spec: &str,
    binary: bool,
    deleted: bool,
) -> AppResult<FileDiff> {
    if binary {
        return Ok(content_file_diff(path, &[], false, true, deleted));
    }
    let (bytes, truncated) = cli::read_file_prefix(env, spec, MAX_PREVIEW_BYTES)?;
    Ok(content_file_diff(path, &bytes, truncated, false, deleted))
}

pub(super) fn content_file_diff(
    path: &str,
    bytes: &[u8],
    truncated: bool,
    binary: bool,
    deleted: bool,
) -> FileDiff {
    if binary || bytes.contains(&0) {
        return FileDiff {
            path: path.to_string(),
            old_path: None,
            binary: true,
            truncated,
            lines: Vec::new(),
        };
    }
    let text = String::from_utf8_lossy(bytes);
    let count = text.lines().count();
    let mut lines = vec![crate::diff::DiffLine {
        kind: "hunk".to_string(),
        content: if deleted {
            format!("@@ -1,{count} +0,0 @@")
        } else {
            format!("@@ -0,0 +1,{count} @@")
        },
        old_lineno: None,
        new_lineno: None,
    }];
    for (index, line) in text.lines().enumerate() {
        if lines.len() >= 4000 {
            return FileDiff {
                path: path.to_string(),
                old_path: None,
                binary: false,
                truncated: true,
                lines,
            };
        }
        lines.push(crate::diff::DiffLine {
            kind: if deleted { "delete" } else { "add" }.to_string(),
            content: line.to_string(),
            old_lineno: deleted.then_some((index as u32) + 1),
            new_lineno: (!deleted).then_some((index as u32) + 1),
        });
    }
    FileDiff {
        path: path.to_string(),
        old_path: None,
        binary: false,
        truncated,
        lines,
    }
}

pub(super) fn env_for(connection: &P4Connection) -> P4Env {
    P4Env {
        cwd: PathBuf::from(&connection.root),
        port: connection.port.clone(),
        user: connection.user.clone(),
        client: connection.client.clone(),
        charset: connection.charset.clone(),
    }
}

fn run_ok(env: &P4Env, args: &[&str], input: Option<&str>) -> AppResult<String> {
    cli::run_p4_ok(env, args, input)
}

fn run_owned(env: &P4Env, args: &[String], input: Option<&str>) -> AppResult<String> {
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    cli::run_p4_ok(env, &refs, input)
}

fn require_description(description: &str) -> AppResult<()> {
    if description.trim().is_empty() {
        Err(AppError::msg("Enter a changelist description."))
    } else {
        Ok(())
    }
}

fn optional_name(value: &str) -> AppResult<Option<String>> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    Ok(Some(require_name(value)?))
}

fn require_name(value: &str) -> AppResult<String> {
    let value = value.trim();
    if !valid_client_name(value) {
        return Err(AppError::msg(
            "That name is not a Perforce user or workspace.",
        ));
    }
    Ok(value.to_string())
}

fn require_numbered(change_id: &str) -> AppResult<String> {
    let change_id = change_id.trim();
    if change_id.is_empty() || change_id == "default" || change_id.parse::<i64>().is_err() {
        return Err(AppError::msg("Choose a numbered changelist."));
    }
    Ok(change_id.to_string())
}

fn field(record: &ZtagRecord, key: &str) -> String {
    record.get(key).cloned().unwrap_or_default()
}

fn field_i64(record: &ZtagRecord, key: &str) -> i64 {
    record
        .get(key)
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
}

fn clean_description(text: &str) -> String {
    let text = text.trim();
    if text == "<enter description here>" {
        String::new()
    } else {
        text.to_string()
    }
}

fn change_number(id: &str) -> i64 {
    id.parse().unwrap_or(0)
}

fn first_text(preferred: Option<&String>, fallback: &str) -> String {
    preferred
        .map(String::as_str)
        .filter(|value| known_p4_value(value))
        .unwrap_or(fallback)
        .to_string()
}

#[cfg(test)]
mod pending_action_tests;
#[cfg(test)]
mod stream_record_tests;
#[cfg(test)]
mod tests;
