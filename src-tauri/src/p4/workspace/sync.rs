//! Workspace sync, revision selection, and automatic resolve.
#[cfg(any(windows, test))]
mod locked;

use super::{
    env_for, file_spec, revision_file_spec, run_ok, run_owned, workspace_file_spec, P4Connection,
};
use crate::diagnostics::{record, Code, Status};
use crate::error::{AppError, AppResult};
use crate::p4::cli::{self, P4Env};
use crate::p4::parse::{sync_estimate_files, valid_client_name, ztag_values};
use crate::p4::sync_output::{SyncOutput, TransferProgress};
use crate::p4::SyncSummary;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::time::Instant;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4RevisionPath {
    pub path: String,
    pub recursive: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4GetRevision {
    pub paths: Vec<String>,
    pub change_id: Option<String>,
    #[serde(default)]
    pub recursive: bool,
    #[serde(default)]
    pub targets: Vec<P4RevisionPath>,
    pub mode: String,
    pub value: String,
    pub force: bool,
    pub safe: bool,
    pub changelist_files_only: bool,
    pub remove_not_in_label: bool,
    pub preview: bool,
}

#[derive(Clone, Copy, Default)]
struct SyncFlags {
    force: bool,
    safe: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4AutoResolveSummary {
    pub resolved: usize,
    pub remaining: usize,
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4SyncResult {
    pub output: SyncSummary,
    pub auto_resolve: Option<P4AutoResolveSummary>,
}

fn unresolved_files(env: &P4Env, scope: &str) -> AppResult<BTreeSet<String>> {
    match run_ok(env, &["-ztag", "resolve", "-n", "-o", scope], None) {
        Ok(text) => Ok(ztag_values(&text, "clientFile")
            .map(str::to_owned)
            .collect()),
        Err(error)
            if error
                .to_string()
                .to_lowercase()
                .contains("no file(s) to resolve") =>
        {
            Ok(BTreeSet::new())
        }
        Err(error) => Err(error),
    }
}

fn auto_resolve_files(env: &P4Env, client: &str) -> AppResult<P4AutoResolveSummary> {
    if !valid_client_name(client) {
        return Err(AppError::msg("Choose a valid workspace."));
    }
    // Client scope includes the default and every numbered opened changelist.
    let scope = format!("//{client}/...");
    let before = unresolved_files(env, &scope)?;
    if before.is_empty() {
        return Ok(P4AutoResolveSummary {
            resolved: 0,
            remaining: 0,
            failed: false,
        });
    }
    let result = cli::run_p4(env, &["resolve", "-am", &scope], None)?;
    let after = unresolved_files(env, &scope)?;
    Ok(P4AutoResolveSummary {
        resolved: before.difference(&after).count(),
        remaining: after.len(),
        failed: !result.status.success(),
    })
}

pub fn sync(
    connection: &P4Connection,
    paths: &[String],
    auto_resolve: bool,
    mut progress: impl FnMut(&str, Option<u8>),
) -> AppResult<P4SyncResult> {
    let paths: Vec<_> = paths
        .iter()
        .map(|path| workspace_file_spec(&connection.root, path))
        .collect();
    let env = env_for(connection);
    let mut output = SyncOutput::default();
    let success = sync_paths(
        &env,
        &paths,
        SyncFlags::default(),
        "",
        &mut progress,
        &mut output,
    )?;
    let auto_resolve = if success && auto_resolve {
        progress("resolving", None);
        Some(auto_resolve_files(&env, &connection.client)?)
    } else {
        None
    };
    Ok(P4SyncResult {
        output: output.finish(success),
        auto_resolve,
    })
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum RevisionOutput {
    Preview(String),
    Summary(SyncSummary),
}

pub fn get_revision(
    connection: &P4Connection,
    request: &P4GetRevision,
    mut progress: impl FnMut(&str, Option<u8>),
) -> AppResult<RevisionOutput> {
    if request.force && request.safe {
        return Err(AppError::msg(
            "Choose either force overwrite or safe update.",
        ));
    }
    let exact = match request.mode.as_str() {
        "changelist" => request.changelist_files_only,
        "label" => !request.remove_not_in_label,
        _ => false,
    };
    let suffix = revision_suffix(&request.mode, &request.value, exact)?;
    let paths = revision_paths(request, &connection.root, &suffix, |id| {
        revision_targets(connection, id)
    })?;
    let env = env_for(connection);
    let flags = SyncFlags {
        force: request.force,
        safe: request.safe,
    };
    if !request.preview {
        let mut summary = SyncOutput::default();
        let success = sync_paths(&env, &paths, flags, &suffix, progress, &mut summary)?;
        return Ok(RevisionOutput::Summary(summary.finish(success)));
    }
    let mut output = String::new();
    let batches = sync_batches(&paths);
    let mut completed = 0;
    for chunk in &batches {
        let percent = (batches.len() > 1).then(|| (completed * 100 / paths.len()) as u8);
        progress("previewing", percent);
        completed += chunk.len();
        let text = run_owned(&env, &sync_args(chunk, SyncMode::Preview, flags), None)?;
        output.push_str(&text);
        if output.lines().count() > REVISION_PREVIEW_LINES {
            output = output
                .lines()
                .take(REVISION_PREVIEW_LINES)
                .collect::<Vec<_>>()
                .join("\n");
            output.push_str("\nPreview truncated.");
            break;
        }
    }
    if output.trim().is_empty() {
        output = "Up to date.".to_string();
    }
    Ok(RevisionOutput::Preview(output))
}

fn revision_paths(
    request: &P4GetRevision,
    root: &str,
    suffix: &str,
    map_change: impl FnOnce(&str) -> AppResult<Vec<String>>,
) -> AppResult<Vec<String>> {
    let mapped;
    let paths = if let Some(id) = &request.change_id {
        if !request.paths.is_empty() || request.recursive || !request.targets.is_empty() {
            return Err(AppError::msg("Choose paths or a changelist."));
        }
        mapped = map_change(id)?;
        &mapped
    } else if !request.targets.is_empty() {
        if !request.paths.is_empty() || request.recursive {
            return Err(AppError::msg("Choose one set of files or folders."));
        }
        return request
            .targets
            .iter()
            .map(|target| revision_file_spec(root, &target.path, target.recursive, suffix))
            .collect();
    } else {
        &request.paths
    };

    // An empty sync command would apply to the whole workspace.
    if paths.is_empty() {
        return Err(AppError::msg("Choose a file."));
    }
    paths
        .iter()
        .map(|path| revision_file_spec(root, path, request.recursive, suffix))
        .collect()
}

pub fn revision_targets(connection: &P4Connection, id: &str) -> AppResult<Vec<String>> {
    let id = require_revision_number(id, "Choose a numbered changelist.")?;
    mapped_change_files(&env_for(connection), &id.to_string())
}

fn mapped_change_files(env: &P4Env, id: &str) -> AppResult<Vec<String>> {
    let text = run_ok(
        env,
        &[
            "-ztag",
            "fstat",
            "-Rc",
            "-e",
            id,
            "-T",
            "depotFile",
            "//...",
        ],
        None,
    )?;
    mapped_depot_paths(&text)
}

fn mapped_depot_paths(text: &str) -> AppResult<Vec<String>> {
    let files: Vec<_> = ztag_values(text, "depotFile")
        .filter(|path| path.starts_with("//"))
        .map(str::to_owned)
        .collect();
    if files.is_empty() {
        return Err(AppError::msg(
            "No files in that changelist are mapped to this workspace.",
        ));
    }
    Ok(files)
}

const REVISION_PREVIEW_LINES: usize = 200;

fn revision_suffix(mode: &str, value: &str, exact: bool) -> AppResult<String> {
    let value = value.trim();
    match mode {
        "latest" => Ok(String::new()),
        "revision" => {
            let rev = require_revision_number(value, "Enter a revision number.")?;
            Ok(format!("#{rev}"))
        }
        "changelist" => {
            let change = require_revision_number(value, "Enter a changelist number.")?;
            if exact {
                Ok(format!("@{change},@{change}"))
            } else {
                Ok(format!("@{change}"))
            }
        }
        "beforeChangelist" => {
            let change = require_revision_number(value, "Enter a changelist number.")?;
            Ok(format!("@{}", change - 1))
        }
        "datetime" if p4_datetime(value).is_some() => Ok(format!("@{value}")),
        "datetime" => Err(AppError::msg(
            "Enter a date as yyyy/mm/dd or yyyy/mm/dd:hh:mm:ss.",
        )),
        "label" => {
            if !valid_label(value) {
                return Err(AppError::msg("Enter a label name."));
            }
            if exact {
                Ok(format!("@{value},@{value}"))
            } else {
                Ok(format!("@{value}"))
            }
        }
        "workspace" => {
            if !valid_client_name(value) {
                return Err(AppError::msg("Enter a workspace name."));
            }
            Ok(format!("@{value}"))
        }
        _ => Err(AppError::msg("Choose how to specify the revision.")),
    }
}

fn require_revision_number(value: &str, message: &str) -> AppResult<u64> {
    if value.is_empty() || !value.chars().all(|ch| ch.is_ascii_digit()) {
        return Err(AppError::msg(message.to_string()));
    }
    let number = value
        .parse::<u64>()
        .map_err(|_| AppError::msg(message.to_string()))?;
    if number == 0 {
        return Err(AppError::msg(message.to_string()));
    }
    Ok(number)
}

fn p4_datetime(value: &str) -> Option<chrono::NaiveDateTime> {
    fn component(value: &str, width: usize) -> Option<u32> {
        if value.len() != width || !value.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        value.parse().ok()
    }

    let (date, clock) = value.split_once(':').unwrap_or((value, "00:00:00"));
    let mut date = date.split('/');
    let mut clock = clock.split(':');
    let year = component(date.next()?, 4)?;
    let month = component(date.next()?, 2)?;
    let day = component(date.next()?, 2)?;
    let hour = component(clock.next()?, 2)?;
    let minute = component(clock.next()?, 2)?;
    let second = component(clock.next()?, 2)?;
    if year == 0 || date.next().is_some() || clock.next().is_some() {
        return None;
    }
    chrono::NaiveDate::from_ymd_opt(year as i32, month, day)?.and_hms_opt(hour, minute, second)
}

fn valid_label(name: &str) -> bool {
    (1..=1024).contains(&name.len())
        && !name.starts_with('.')
        && !name.starts_with('-')
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.')
}

pub(super) fn file_at(path: &str, suffix: &str) -> String {
    format!("{}{suffix}", file_spec(path))
}

const SYNC_ARG_BYTES: usize = 16_384;

fn sync_batches(mut paths: &[String]) -> Vec<&[String]> {
    // An empty list means the whole workspace, not an empty transfer.
    let mut batches = Vec::new();
    loop {
        let mut bytes = 0;
        let count = paths
            .iter()
            .take_while(|path| {
                bytes += path.len() + 3;
                bytes <= SYNC_ARG_BYTES
            })
            .count()
            .max(1)
            .min(paths.len());
        let (batch, rest) = paths.split_at(count);
        batches.push(batch);
        if rest.is_empty() {
            return batches;
        }
        paths = rest;
    }
}

fn file_count(value: &serde_json::Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

// The first tagged preview record carries the total for the whole scope,
// even with the output limited to one file. Older clients can use sync -N.
fn preview_total(text: &str) -> Option<u64> {
    text.lines().find_map(|line| {
        let row: serde_json::Value = serde_json::from_str(line).ok()?;
        file_count(row.get("totalFileCount")?)
    })
}

fn estimate_files(env: &P4Env, paths: &[String], flags: SyncFlags) -> AppResult<Option<u64>> {
    let read = |mode| {
        let args = sync_args(paths, mode, flags);
        match run_owned(env, &args, None) {
            Err(error) if !error.is_cancelled() => Ok(String::new()),
            result => result,
        }
    };
    if let Some(total) = preview_total(&read(SyncMode::TaggedCount)?) {
        return Ok(Some(total));
    }
    Ok(sync_estimate_files(&read(SyncMode::Estimate)?))
}

fn batch_total(
    batches: &[&[String]],
    mut count: impl FnMut(&[String]) -> AppResult<Option<u64>>,
) -> AppResult<Option<u64>> {
    let mut total = 0_u64;
    for batch in batches {
        let Some(sum) = count(batch)?.and_then(|n| total.checked_add(n)) else {
            return Ok(None);
        };
        total = sum;
    }
    Ok(Some(total))
}

fn sync_paths(
    env: &P4Env,
    paths: &[String],
    flags: SyncFlags,
    _revision: &str,
    mut progress: impl FnMut(&str, Option<u8>),
    output: &mut SyncOutput,
) -> AppResult<bool> {
    let started = Instant::now();
    progress("counting", None);
    let batches = sync_batches(paths);
    // Keep one denominator across revision batches. On Windows, check sharing
    // immediately before each transfer and retain only one filtered plan.
    let estimate = |paths: &[String]| estimate_files(env, paths, flags);
    let total = if cfg!(windows) && batches.len() == 1 {
        None
    } else {
        batch_total(&batches, estimate)?
    };
    let mut transfer = TransferProgress::default();
    for (index, batch) in batches.iter().enumerate() {
        #[cfg(windows)]
        let plan = locked::plan(env, batch, flags, _revision, output)?;
        #[cfg(windows)]
        let total = if batches.len() == 1 {
            match plan.total {
                Some(n) => Some(n),
                None => estimate(batch)?,
            }
        } else {
            total
        };
        if index == 0 {
            record(
                Code::PerforceSyncPlan,
                Status::Success,
                Some(started.elapsed()),
            );
            progress("syncing", transfer_percent(0, total));
        }
        let mut emit = |line: &str, count: u64| {
            if count == 1 {
                record(
                    Code::PerforceSyncFirstFile,
                    Status::Success,
                    Some(started.elapsed()),
                );
            }
            progress(
                &crate::error::redact_credentials(line),
                transfer_percent(count, total),
            );
        };
        let mut run = |targets: &[String]| {
            transfer_batch(env, targets, flags, output, |line| {
                transfer.record(line, Instant::now(), &mut emit);
            })
        };
        #[cfg(windows)]
        let success = if let Some(targets) = plan.targets {
            locked::run_batches(targets, run)?
        } else {
            run(batch)?
        };
        #[cfg(not(windows))]
        let success = run(batch)?;
        if !success || index + 1 == batches.len() {
            transfer.finish(&mut emit);
            if success && total == Some(transfer.transferred) && transfer.transferred > 0 {
                progress("synced", Some(100));
            }
            if !success {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn transfer_percent(count: u64, total: Option<u64>) -> Option<u8> {
    // p4 announces files before the command has finished writing them.
    let total = total.filter(|n| *n > 0 && count <= *n)?;
    Some(((u128::from(count) * 100 / u128::from(total)).min(99)) as u8)
}

fn transfer_batch(
    env: &P4Env,
    paths: &[String],
    flags: SyncFlags,
    output: &mut SyncOutput,
    mut progress: impl FnMut(&str),
) -> AppResult<bool> {
    // P4V transfers several files at once. Four threads is its usual default.
    // Progress is counted from the file lines, because asking p4 for its own
    // progress indicator turns parallel transfer off.
    for parallel in [true, false] {
        let args = sync_args(paths, SyncMode::Transfer { parallel }, flags);
        let refs: Vec<_> = args.iter().map(String::as_str).collect();
        let mut batch = SyncOutput::default();
        let mut saw_file = false;
        let mut retry = false;
        let success = cli::run_p4_stream(env, &refs, |line| {
            if !batch.record(line) {
                if !saw_file && parallel {
                    retry |= parallel_rejected(line);
                }
                return false;
            }
            saw_file = true;
            progress(line);
            true
        })?;
        if !success && parallel && retry && !saw_file {
            continue;
        }
        let success = success || batch.only_skips();
        output.append(batch);
        return Ok(success);
    }
    unreachable!("the serial transfer always returns")
}

#[derive(Clone, Copy)]
enum SyncMode {
    Preview,
    TaggedCount,
    Estimate,
    Transfer { parallel: bool },
}

fn sync_args(paths: &[String], mode: SyncMode, flags: SyncFlags) -> Vec<String> {
    let mut args = Vec::new();
    if matches!(mode, SyncMode::TaggedCount) {
        args.extend(["-Mj".into(), "-ztag".into()]);
    }
    // Bound native retries if a Windows file becomes busy after the sharing check.
    if cfg!(windows) && matches!(mode, SyncMode::Transfer { .. }) {
        args.extend(["-vsys.rename.max=10".into(), "-vsys.rename.wait=50".into()]);
    }
    args.push("sync".into());
    match mode {
        SyncMode::Preview => args.extend([
            "-n".into(),
            "-m".into(),
            (REVISION_PREVIEW_LINES + 1).to_string(),
        ]),
        SyncMode::TaggedCount => args.extend(["-n".into(), "-m".into(), "1".into()]),
        SyncMode::Estimate => args.push("-N".into()),
        SyncMode::Transfer { parallel: true } => args.push("--parallel=threads=4".into()),
        SyncMode::Transfer { parallel: false } => {}
    }
    if flags.force {
        args.push("-f".to_string());
    }
    if flags.safe {
        args.push("-s".to_string());
    }
    args.extend(paths.iter().cloned());
    args
}

fn parallel_rejected(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("parallel")
        && (lower.contains("disable")
            || lower.contains("not enabled")
            || lower.contains("maximum")
            || lower.contains("net.parallel")
            || lower.contains("ignored"))
}

#[cfg(test)]
mod tests {
    use super::super::local_unc_path;
    use super::*;

    fn revision_request() -> P4GetRevision {
        serde_json::from_value(serde_json::json!({
            "paths": [],
            "mode": "revision",
            "value": "12",
            "force": false,
            "safe": false,
            "changelistFilesOnly": false,
            "removeNotInLabel": true,
            "preview": true,
        }))
        .unwrap()
    }

    #[test]
    fn revision_paths_apply_the_suffix_once_to_each_ordered_file_or_folder() {
        let mut request = revision_request();
        request.targets = vec![
            P4RevisionPath {
                path: "//depot/one%23.txt ".into(),
                recursive: false,
            },
            P4RevisionPath {
                path: "//depot/docs/".into(),
                recursive: true,
            },
        ];
        let explicit = |request: &P4GetRevision| {
            revision_paths(request, "", "#12", |_| panic!("unexpected lookup"))
        };
        assert_eq!(
            explicit(&request).unwrap(),
            ["//depot/one%23.txt #12", "//depot/docs/...#12"]
        );
        request.paths = vec!["//depot/src".into()];
        assert!(explicit(&request).is_err());
        request.paths.clear();
        request.recursive = true;
        assert!(explicit(&request).is_err());
        request.targets.clear();
        request.paths.push("//depot/src".into());
        assert_eq!(explicit(&request).unwrap(), ["//depot/src/...#12"]);
        request.paths.push("relative".into());
        assert!(explicit(&request).is_err());
    }

    #[test]
    fn revision_paths_reject_empty_or_mixed_scopes_before_syncing() {
        let mut request = revision_request();
        let no_lookup = |_: &str| -> AppResult<Vec<String>> { panic!("unexpected lookup") };
        assert!(revision_paths(&request, "", "", no_lookup).is_err());
        request.change_id = Some("42".into());
        assert!(revision_paths(&request, "", "", |_| Ok(Vec::new())).is_err());
        let paths = revision_paths(&request, "", "@42", |id| {
            assert_eq!(id, "42");
            Ok(vec!["//depot/file".into()])
        })
        .unwrap();
        assert_eq!(paths, ["//depot/file@42"]);
        request.paths.push("//depot/other".into());
        assert!(revision_paths(&request, "", "", no_lookup).is_err());
    }

    #[test]
    fn mapped_targets_keep_exact_paths_and_ignore_untagged_notices() {
        let text = "... depotFile //depot/one%23.txt \r\n\
                    notice after the first file\r\n\
                    ... ... depotFile //depot/two%40.txt\n\
                    ... depotFile relative.txt\n... depotFile0 //depot/skip\n\
                    ... depotFile //depot/three.txt";
        assert_eq!(
            mapped_depot_paths(text).unwrap(),
            [
                "//depot/one%23.txt ",
                "//depot/two%40.txt",
                "//depot/three.txt"
            ]
        );
        assert!(mapped_depot_paths("... depotFile not-mapped\n... clientFile //ws/a").is_err());
    }

    #[test]
    fn tagged_preview_reads_the_scope_total_instead_of_counting_preview_rows() {
        assert_eq!(
            preview_total(r#"{"action":"updated","totalFileCount":"8400","totalFileSize":"12"}"#),
            Some(8400)
        );
        assert_eq!(preview_total("notice\n{\"totalFileCount\":4}"), Some(4));
        assert_eq!(preview_total(r#"{"totalFileSize":1200}"#), None);
        assert_eq!(preview_total(r#"{"totalFileCount":"-2"}"#), None);
        assert_eq!(
            sync_args(
                &["//depot/...#2".into()],
                SyncMode::TaggedCount,
                SyncFlags {
                    force: true,
                    safe: false
                }
            ),
            [
                "-Mj",
                "-ztag",
                "sync",
                "-n",
                "-m",
                "1",
                "-f",
                "//depot/...#2"
            ]
        );
    }

    #[test]
    fn counts_the_entire_transfer_across_argument_batches_or_leaves_it_unknown() {
        assert_eq!(sync_batches(&[]).len(), 1);
        let paths = ["a".repeat(SYNC_ARG_BYTES), "b".into()];
        let batches = sync_batches(&paths);
        assert_eq!(batches.len(), 2);
        let total = batch_total(&batches, |chunk| {
            Ok(Some(if chunk[0] == "b" { 3 } else { 1 }))
        })
        .unwrap();
        assert_eq!(transfer_percent(1, total), Some(25));
        assert_eq!(transfer_percent(4, total), Some(99));
        assert_eq!(transfer_percent(5, total), None);
        assert_eq!(transfer_percent(0, Some(0)), None);
        assert_eq!(
            batch_total(&batches, |chunk| Ok((chunk[0] != "b").then_some(1))).unwrap(),
            None
        );
        assert!(batch_total(&batches, |_| Err(AppError::cancelled()))
            .unwrap_err()
            .is_cancelled());
    }

    #[test]
    fn revision_dates_require_real_calendar_days_and_fixed_width_unsigned_fields() {
        for date in ["2000/02/29", "2024/02/29:00:00:00", "2026/04/30:23:59:59"] {
            assert_eq!(
                revision_suffix("datetime", &format!(" {date} "), false).unwrap(),
                format!("@{date}")
            );
        }
        for date in [
            "2026/02/31",
            "1900/02/29",
            "2025/02/29:12:30:30",
            "2026/04/31",
            "0000/01/01",
            "+026/01/01",
            "2026/+1/01",
            "2026/01/+1",
            "2026/1/01",
            "2026/01/01:",
            "2026/01/01:12:30",
            "2026/01/01:+2:+2:+2",
            "2026/01/01:24:00:00",
            "2026/01/01:23:60:00",
            "2026/01/01:23:59:60",
            "2026/01/01:23:59:59:00",
        ] {
            assert!(revision_suffix("datetime", date, false).is_err(), "{date}");
        }
    }

    #[test]
    fn revision_specifiers_match_the_get_revision_dialog() {
        assert_eq!(revision_suffix("latest", "", false).unwrap(), "");
        assert_eq!(revision_suffix("revision", "12", false).unwrap(), "#12");
        assert_eq!(
            revision_suffix("beforeChangelist", "1200", false).unwrap(),
            "@1199"
        );
        assert_eq!(
            revision_suffix("beforeChangelist", "1", false).unwrap(),
            "@0"
        );
        assert!(revision_suffix("beforeChangelist", "0", false).is_err());
        assert_eq!(
            revision_suffix("changelist", "1200", false).unwrap(),
            "@1200"
        );
        assert_eq!(
            revision_suffix("changelist", "1200", true).unwrap(),
            "@1200,@1200"
        );
        assert_eq!(
            revision_suffix("datetime", "2026/10/16:14:30:00", false).unwrap(),
            "@2026/10/16:14:30:00"
        );
        assert_eq!(
            revision_suffix("datetime", "2026/10/16", false).unwrap(),
            "@2026/10/16"
        );
        assert_eq!(
            revision_suffix("label", "rel-1.0", false).unwrap(),
            "@rel-1.0"
        );
        assert_eq!(
            revision_suffix("label", "rel-1.0", true).unwrap(),
            "@rel-1.0,@rel-1.0"
        );
        assert_eq!(
            revision_suffix("workspace", "dev-workspace", false).unwrap(),
            "@dev-workspace"
        );
        assert!(revision_suffix("revision", "0", false).is_err());
        assert!(revision_suffix("datetime", "2026-10-16", false).is_err());
        assert!(revision_suffix("label", "bad label", false).is_err());
        assert_eq!(file_at(r"C:\work\a#b.txt", "#3"), r"C:\work\a%23b.txt#3");
    }

    #[test]
    fn local_filespecs_escape_literal_names_and_keep_depot_encoding() {
        assert_eq!(
            file_spec("/work/client/a@b#c%d*e.txt"),
            "/work/client/a%40b%23c%25d%2Ae.txt"
        );
        assert_eq!(
            file_at("/work/client/a#b.txt", ""),
            "/work/client/a%23b.txt"
        );
        assert_eq!(file_at("//depot/a%23b.txt", "#3"), "//depot/a%23b.txt#3");
        assert_eq!(
            file_spec("/work/client/folder@name/..."),
            "/work/client/folder%40name/..."
        );
        assert_eq!(
            file_spec("/work/client/literal%23.txt"),
            "/work/client/literal%2523.txt"
        );
    }

    #[test]
    fn windows_unc_files_keep_their_prefix_and_literal_filespec_characters() {
        assert_eq!(
            file_spec(r"\\server\share\a#b%file.txt"),
            r"\\server\share\a%23b%25file.txt"
        );
        assert_eq!(
            file_spec(r"\\?\UNC\server\share\a@b.txt"),
            r"\\?\UNC\server\share\a%40b.txt"
        );
        let root = r"\\server\share\client";
        let local = local_unc_path(root, "//SERVER/share/client/a#b%file.txt").unwrap();
        assert_eq!(local, r"\\SERVER\share\client\a#b%file.txt");
        assert_eq!(file_spec(&local), r"\\SERVER\share\client\a%23b%25file.txt");
        assert_eq!(
            file_at(&local, "#3"),
            r"\\SERVER\share\client\a%23b%25file.txt#3"
        );
        assert!(local_unc_path(root, "//server/share/client-other/file.txt").is_none());
        assert!(local_unc_path(root, "//depot/main/file%23name.txt").is_none());
        assert_eq!(
            local_unc_path(
                r"\\?\UNC\server\share\client",
                "//server/share/client/a.txt"
            )
            .unwrap(),
            r"\\server\share\client\a.txt"
        );
    }
}
