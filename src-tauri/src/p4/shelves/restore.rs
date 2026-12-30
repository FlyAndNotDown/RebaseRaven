use std::collections::{hash_map::DefaultHasher, BTreeSet};
use std::hash::{Hash, Hasher};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::shelf_record;
use crate::error::{AppError, AppResult};
use crate::p4::cli;
use crate::p4::history::exact_depot;
use crate::p4::parse::{parse_ztag, spec_field, ztag_records, ZtagRecord};
use crate::p4::review::{
    hash_file, number, pending_change, run, run_files, workspace_file_metadata, STALE,
};
use crate::p4::workspace::{env_for, P4Connection};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4UnshelveRequest {
    pub change_id: String,
    pub target: String,
    pub files: Vec<String>,
    /// Optional explicit child-to-parent mapping for a whole shelf.
    pub stream: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4UnshelvePreview {
    pub output: String,
    pub fingerprint: String,
    pub target: String,
    pub needs_resolve: bool,
}

const MIXED: &str = "Select files from one source stream at a time.";
const NOT_MAPPED: &str = "No files can be restored into this workspace.";
const PARTIAL: &str = "The stream mapping does not cover every selected file.";

struct StreamMapping {
    child: String,
    parent: String,
    whole_shelf: bool,
}

struct RestorePlan {
    options: Vec<String>,
    files: Vec<String>,
    selected_count: usize,
    mapping: Option<StreamMapping>,
}

type RestoreOutput = (String, BTreeSet<String>);

impl RestorePlan {
    fn command(&self, preview: bool) -> Vec<String> {
        let mut args = vec!["-s".to_owned(), "unshelve".to_owned()];
        if preview {
            args.push("-n".into());
        }
        args.extend_from_slice(&self.options);
        if let Some(mapping) = &self.mapping {
            args.extend([
                "-S".into(),
                mapping.child.clone(),
                "-P".into(),
                mapping.parent.clone(),
            ]);
        }
        args
    }

    fn preview(
        &mut self,
        mut check: impl FnMut(&Self) -> AppResult<RestoreOutput>,
        verify_targets: impl FnOnce(&[String]) -> AppResult<()>,
    ) -> AppResult<RestoreOutput> {
        let result = check(self);
        let Some(mapping) = &self.mapping else {
            return result;
        };
        if !result.as_ref().is_err_and(mapping_miss) {
            return result;
        }
        // Keep native remaps (including virtual streams) for an entire shelf.
        // A partial selection must never expand to other files on the shelf.
        if mapping.whole_shelf {
            let exact = std::mem::take(&mut self.files);
            let result = check(self);
            self.files = exact;
            if !result.as_ref().is_err_and(mapping_miss) {
                return result;
            }
        }
        // Either stream can supply the branch view. Only try the other view
        // for live, mapped destinations with the exact same relative paths.
        verify_targets(&self.files)?;
        self.mapping = Some(StreamMapping {
            child: mapping.parent.clone(),
            parent: mapping.child.clone(),
            whole_shelf: false,
        });
        check(self)
    }

    fn execute(&self, connection: &P4Connection, preview: bool) -> AppResult<RestoreOutput> {
        let args = self.command(preview);
        let refs = args.iter().map(String::as_str).collect::<Vec<_>>();
        let output = cli::run_p4_ok_files(&env_for(connection), &refs, &self.files)?;
        let (output, paths) = restore_output(&output, &self.files)?;
        if paths.len() != self.selected_count {
            return Err(AppError::msg(PARTIAL));
        }
        Ok((output, paths))
    }
}

fn mapping_miss(error: &AppError) -> bool {
    let AppError::Message(message) = error else {
        return false;
    };
    if message == NOT_MAPPED || message == PARTIAL {
        return true;
    }
    // Some clients return tagged errors for `where` and `fstat`. A mixed
    // diagnostic (for example, a permissions failure) must reach the caller.
    if message.trim_start().starts_with("... code ") {
        return ztag_records(message).all(|row| {
            row.get("code").is_some_and(|code| code == "error")
                && row.get("data").is_some_and(|data| mapping_diagnostic(data))
        });
    }
    mapping_diagnostic(message)
}

fn mapping_diagnostic(message: &str) -> bool {
    let mut missing = false;
    for line in message.to_ascii_lowercase().lines() {
        if line.trim().is_empty() || line.starts_with("exit: ") {
            continue;
        }
        let reason = line.rsplit_once(" - ").map_or(line, |(_, reason)| reason);
        if ![
            "no mapping",
            "not in client view",
            "no such file(s)",
            "not mapped",
        ]
        .iter()
        .any(|text| reason.contains(text))
        {
            return false;
        }
        missing = true;
    }
    missing
}

fn restore_output(output: &str, expected: &[String]) -> AppResult<RestoreOutput> {
    // Perforce can exit successfully while warning that individual files were skipped.
    let mut messages = Vec::new();
    let mut paths = BTreeSet::new();
    let mut miss = None;
    for line in output.lines() {
        if let Some(warning) = line
            .strip_prefix("warning: ")
            .or_else(|| line.strip_prefix("error: "))
        {
            let error = AppError::msg(warning);
            if !mapping_miss(&error) {
                return Err(error);
            }
            miss.get_or_insert(error);
            continue;
        }
        if let Some(message) = line
            .strip_prefix("info: ")
            .or_else(|| line.strip_prefix("info1: "))
        {
            if let Some((file, _)) = message
                .split_once(" - must resolve ")
                .or_else(|| message.rsplit_once(" - "))
            {
                let file = file.split('#').next().unwrap_or(file);
                exact_depot(file)?;
                paths.insert(file.to_string());
            }
            messages.push(message);
        }
    }
    if let Some(error) = miss {
        return Err(error);
    }
    if paths.is_empty() {
        return Err(AppError::msg(NOT_MAPPED));
    }
    if !expected.is_empty() {
        if paths.len() < expected.len() {
            return Err(AppError::msg(PARTIAL));
        }
        if paths.len() != expected.len() || expected.iter().any(|file| !paths.contains(file)) {
            return Err(AppError::msg(
                "The file mapping does not match the selected workspace file.",
            ));
        }
    }
    Ok((messages.join("\n"), paths))
}

fn where_records(connection: &P4Connection, files: &[String]) -> AppResult<Vec<ZtagRecord>> {
    let output = cli::run_p4_ok_files(&env_for(connection), &["-ztag", "where"], files)?;
    Ok(parse_ztag(&output)
        .into_iter()
        .filter(|record| !record.contains_key("unmap"))
        .collect())
}

fn verify_live_targets(connection: &P4Connection, targets: &[String]) -> AppResult<()> {
    let env = env_for(connection);
    for batch in cli::file_batches(targets) {
        let output = match cli::run_p4_ok_files(
            &env,
            &[
                "-ztag",
                "fstat",
                "-T",
                "depotFile,isMapped,headRev,headAction",
            ],
            batch,
        ) {
            // An error for one path must not label an entire batch as missing.
            Err(error) if batch.len() == 1 && mapping_miss(&error) => String::new(),
            result => result?,
        };
        check_live_targets(batch, &output)?;
    }
    Ok(())
}

fn check_live_targets(targets: &[String], output: &str) -> AppResult<()> {
    let live: BTreeSet<_> = ztag_records(output)
        .filter(|row| {
            row.contains_key("isMapped")
                && row
                    .get("headRev")
                    .is_some_and(|rev| rev.parse::<u64>().is_ok_and(|n| n > 0))
                && row.get("headAction").is_some_and(|action| {
                    !matches!(
                        action.as_str(),
                        "delete" | "move/delete" | "purge" | "archive"
                    )
                })
        })
        .filter_map(|mut row| row.remove("depotFile"))
        .collect();
    if let Some(path) = targets.iter().find(|path| !live.contains(*path)) {
        return Err(AppError::msg(format!(
            "No matching target file for {path}."
        )));
    }
    Ok(())
}

fn source_depth(
    file: &str,
    target: &str,
    read: impl FnOnce(&[&str]) -> AppResult<String>,
) -> AppResult<usize> {
    let (depot, _) = file
        .trim_start_matches('/')
        .split_once('/')
        .ok_or_else(|| AppError::msg(NOT_MAPPED))?;
    // Stream depth is fixed per depot. The active client already gives us
    // the complete stream root even if the server hides depot metadata.
    if let Some(stream) = target.strip_prefix(&format!("//{depot}/")) {
        return Ok(stream.split('/').count());
    }
    let output = read(&["-ztag", "depots", "-t", "stream", "-e", depot])?;
    let depth = ztag_records(&output)
        .find(|r| r.get("name").is_some_and(|name| name == depot))
        .and_then(|r| r.get("depth")?.parse::<usize>().ok());
    depth
        .filter(|n| *n > 0)
        .ok_or_else(|| AppError::msg(NOT_MAPPED))
}

fn cross_stream_files(
    files: &[String],
    depth: usize,
    target: &str,
) -> AppResult<(String, Vec<String>)> {
    let mut source = None;
    let mut targets = Vec::with_capacity(files.len());
    for file in files {
        let (end, _) = file
            .match_indices('/')
            .skip(2)
            .nth(depth)
            .ok_or_else(|| AppError::msg(MIXED))?;
        let stream = &file[..end];
        if source.is_some_and(|previous| previous != stream) {
            return Err(AppError::msg(MIXED));
        }
        source = Some(stream);
        targets.push(format!("{target}{}", &file[end..]));
    }
    Ok((
        source.ok_or_else(|| AppError::msg(MIXED))?.to_owned(),
        targets,
    ))
}

fn plan(
    connection: &P4Connection,
    request: &P4UnshelveRequest,
) -> AppResult<(RestorePlan, String)> {
    let (shelf, detail) = shelf_record(connection, &request.change_id)?;
    let available: BTreeSet<_> = detail.files.iter().map(|file| &file.depot_path).collect();
    let selected: BTreeSet<_> = request.files.iter().collect();
    if selected.is_empty()
        || selected.len() != request.files.len()
        || !selected.is_subset(&available)
    {
        return Err(AppError::msg("Choose files from this shelf."));
    }
    let mut options = vec![
        "-Af".into(),
        "-s".into(),
        number(&request.change_id)?,
        "-c".into(),
        pending_change(connection, &request.target)?,
    ];
    let client = run(connection, &["client", "-o", &connection.client])?;
    let target = spec_field(&client, "Stream");
    if connection.stream.as_deref().unwrap_or_default() != target
        || !spec_field(&client, "StreamAtChange").is_empty()
    {
        return Err(AppError::msg(
            "Refresh and choose a writable stream workspace.",
        ));
    }
    let prefix = format!("{target}/");
    let mut files = request.files.clone();
    for file in &files {
        exact_depot(file)?;
    }
    let mut mapping = None;
    if !request.stream.is_empty() {
        exact_depot(&request.stream)?;
        if selected != available {
            return Err(AppError::msg(
                "Stream mapping restores the entire shelf. Select all files.",
            ));
        }
        options.extend(["-S".into(), request.stream.clone()]);
        files.clear();
    } else if !target.is_empty() && files.iter().any(|file| !file.starts_with(&prefix)) {
        // Imported files and virtual streams can already be in the current client view.
        let records = match where_records(connection, &files) {
            Err(error) if mapping_miss(&error) => Vec::new(),
            result => result?,
        };
        let mapped: BTreeSet<_> = records
            .into_iter()
            .filter(|record| record.contains_key("path"))
            .filter_map(|mut record| record.remove("depotFile"))
            .collect();
        if !files.iter().all(|file| mapped.contains(file)) {
            if files.iter().any(|file| mapped.contains(file)) {
                return Err(AppError::msg(MIXED));
            }
            let depth = source_depth(&files[0], &target, |args| run(connection, args))?;
            let (source, targets) = cross_stream_files(&files, depth, &target)?;
            mapping = Some(StreamMapping {
                child: source,
                parent: target,
                whole_shelf: selected == available,
            });
            files = targets;
        }
    }
    Ok((
        RestorePlan {
            options,
            files,
            selected_count: selected.len(),
            mapping,
        },
        shelf,
    ))
}

fn prepare_restore(
    connection: &P4Connection,
    request: &P4UnshelveRequest,
    mut fingerprint: Option<&mut DefaultHasher>,
) -> AppResult<(RestorePlan, String)> {
    let (mut plan, shelf) = plan(connection, request)?;
    let (output, targets) = plan.preview(
        |candidate| candidate.execute(connection, true),
        |files| verify_live_targets(connection, files),
    )?;
    let targets = Vec::from_iter(targets);
    if let Some(hash) = fingerprint.as_deref_mut() {
        (
            &connection.root,
            &connection.port,
            &connection.user,
            &connection.client,
            plan.command(false),
            &request.files,
            &targets,
            &shelf,
            &output,
        )
            .hash(hash);
        run_files(connection, &["-ztag".into(), "opened".into()], &targets)?.hash(hash);
    }
    let mut seen = BTreeSet::new();
    for record in where_records(connection, &targets)? {
        let (Some(path), Some(local)) = (record.get("depotFile"), record.get("path")) else {
            continue;
        };
        if !seen.insert(path.clone()) {
            return Err(AppError::msg(
                "Choose a file mapped once by this workspace view.",
            ));
        }
        if let Some(hash) = fingerprint.as_deref_mut() {
            record.hash(hash);
            hash_file(&connection.root, Path::new(local), hash)?;
        } else {
            workspace_file_metadata(&connection.root, Path::new(local))?;
        }
    }
    if seen.iter().ne(targets.iter()) {
        return Err(AppError::msg(NOT_MAPPED));
    }
    // Restrict apply to the exact destinations reported by the dry run, even
    // when Perforce expanded the whole-shelf mapping itself.
    plan.files = targets;
    Ok((plan, output))
}

pub fn preview_unshelve(
    connection: &P4Connection,
    request: &P4UnshelveRequest,
) -> AppResult<P4UnshelvePreview> {
    let mut hash = DefaultHasher::new();
    let (_, output) = prepare_restore(connection, request, Some(&mut hash))?;
    Ok(P4UnshelvePreview {
        needs_resolve: output.contains(" - must resolve "),
        output,
        fingerprint: format!("{:016x}", hash.finish()),
        target: connection.root.clone(),
    })
}

pub fn restore_shelf(
    connection: &P4Connection,
    request: &P4UnshelveRequest,
    fingerprint: Option<&str>,
) -> AppResult<Vec<String>> {
    let mut hash = fingerprint.map(|_| DefaultHasher::new());
    let (plan, _) = prepare_restore(connection, request, hash.as_mut())?;
    if let Some((expected, actual)) = fingerprint.zip(hash) {
        if format!("{:016x}", actual.finish()) != expected {
            return Err(AppError::StaleReview(STALE));
        }
    }
    let (_, paths) = plan.execute(connection, false)?;
    Ok(Vec::from_iter(paths))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_flags_precede_the_files_supplied_to_perforce() {
        let plan = RestorePlan {
            options: ["-Af", "-s", "42", "-c", "default"]
                .map(String::from)
                .to_vec(),
            files: vec!["//project/main/file.txt".into()],
            selected_count: 1,
            mapping: None,
        };
        let args: Vec<_> = plan
            .command(true)
            .into_iter()
            .chain(plan.files.clone())
            .collect();
        assert_eq!(
            args,
            [
                "-s",
                "unshelve",
                "-n",
                "-Af",
                "-s",
                "42",
                "-c",
                "default",
                "//project/main/file.txt"
            ]
        );
        assert!(!plan.command(false).iter().any(|arg| arg == "-n"));
    }

    #[test]
    fn maps_only_selected_files_between_parent_child_and_sibling_streams() {
        for (source, target) in [
            ("//project/main", "//project/dev"),
            ("//project/dev", "//project/main"),
            ("//project/release", "//project/dev"),
        ] {
            let path = "/art/scene - draft%23.usd";
            let (stream, files) =
                cross_stream_files(&[format!("{source}{path}")], 1, target).unwrap();
            assert_eq!(stream, source);
            assert_eq!(files, [format!("{target}{path}")]);
        }
        let nested = ["//project/team/dev/a", "//project/team/dev/b"].map(String::from);
        let (_, files) = cross_stream_files(&nested, 2, "//project/team/release").unwrap();
        assert_eq!(
            files,
            ["//project/team/release/a", "//project/team/release/b"]
        );
        let mixed = ["//project/dev/a", "//project/dev-next/a"].map(String::from);
        assert!(cross_stream_files(&mixed, 1, "//project/main").is_err());
    }

    #[test]
    fn same_depot_uses_the_client_stream_depth_without_listing_depots() {
        let source = "//project/team/main/src/feature/file.txt";
        let depth =
            source_depth(source, "//project/team/dev", |_| panic!("no depot lookup")).unwrap();
        let (root, files) =
            cross_stream_files(&[source.into()], depth, "//project/team/dev").unwrap();
        assert_eq!(root, "//project/team/main");
        assert_eq!(files, ["//project/team/dev/src/feature/file.txt"]);
        let depth = source_depth(source, "//project2/dev", |args| {
            assert_eq!(args, ["-ztag", "depots", "-t", "stream", "-e", "project"]);
            Ok("... name project\n... depth 2\n".into())
        })
        .unwrap();
        assert_eq!(depth, 2);
    }

    fn mapped_plan(whole_shelf: bool) -> RestorePlan {
        RestorePlan {
            options: ["-Af", "-s", "42", "-c", "default"]
                .map(String::from)
                .to_vec(),
            files: vec!["//project/dev/src/item.txt".into()],
            selected_count: 1,
            mapping: Some(StreamMapping {
                child: "//project/main".into(),
                parent: "//project/dev".into(),
                whole_shelf,
            }),
        }
    }

    #[test]
    fn only_mapping_diagnostics_allow_a_retry() {
        let missing = "//project/main/a - file(s) not in client view.";
        let tagged = format!("... code error\n... severity 3\n... data {missing}");
        for diagnostic in [missing, tagged.as_str(), "error: No mapping.\nexit: 1"] {
            assert!(mapping_miss(&AppError::msg(diagnostic)));
            let mixed = format!("{diagnostic}\nPermission denied.");
            assert!(!mapping_miss(&AppError::msg(mixed)));
        }
        let mixed = format!("{tagged}\n... code error\n... data Permission denied.");
        assert!(!mapping_miss(&AppError::msg(mixed)));
    }

    #[test]
    fn an_exact_match_does_not_request_a_broader_preview() {
        let mut plan = mapped_plan(true);
        plan.files.push("//project/dev/src/other.txt".into());
        plan.selected_count = 2;
        let files = plan.files.clone();
        let (_, paths) = plan
            .preview(
                |candidate| {
                    assert_eq!(candidate.files, files);
                    restore_output(
                        "info: //project/dev/src/item.txt#1 - unshelved, opened for edit\n\
                         info: //project/dev/src/other.txt#2 - unshelved, opened for edit",
                        &candidate.files,
                    )
                },
                |_| panic!("exact targets already matched"),
            )
            .unwrap();
        assert_eq!(paths, files.into_iter().collect());
    }

    #[test]
    fn retries_only_the_exact_live_file_using_the_destination_view_and_pins_apply() {
        for whole in [false, true] {
            let mut plan = mapped_plan(whole);
            let mut attempts = Vec::new();
            let file = "//project/dev/src/item.txt";
            let first_view = ["-S", "//project/main", "-P", "//project/dev"].map(String::from);
            let resolve = format!(
                "info1: {file} - must resolve //project/main/src/item.txt@=42 before submitting"
            );
            let live = format!(
                "... depotFile {file}\n... isMapped \n... headRev 3\n... headAction edit\n"
            );
            let (_, paths) = plan
                .preview(
                    |candidate| {
                        let args = candidate.command(true);
                        assert!(args.contains(&"-n".to_string()));
                        attempts.push(candidate.files.clone());
                        let output = if args.ends_with(&first_view) {
                            "warning: No mapping for files.\nexit: 0"
                        } else {
                            &resolve
                        };
                        restore_output(output, &candidate.files)
                    },
                    |targets| check_live_targets(targets, &live),
                )
                .unwrap();
            assert_eq!(attempts.len(), if whole { 3 } else { 2 });
            assert_eq!(attempts[0], [file]);
            assert_eq!(attempts.last().unwrap(), &[file]);
            assert_eq!(paths, [file.to_owned()].into());
            assert_eq!(
                plan.command(false),
                [
                    "-s",
                    "unshelve",
                    "-Af",
                    "-s",
                    "42",
                    "-c",
                    "default",
                    "-S",
                    "//project/dev",
                    "-P",
                    "//project/main"
                ]
            );
            assert_eq!(plan.files, [file]);
        }
    }

    #[test]
    fn missing_deleted_or_unmapped_targets_stop_the_retry() {
        for status in [
            "",
            "... isMapped \n... headRev 2\n... headAction delete",
            "... headRev 3\n... headAction edit",
            "... isMapped \n... headRev 1\n... headAction move/delete",
        ] {
            let mut plan = mapped_plan(false);
            let mut calls = 0;
            let error = plan
                .preview(
                    |_| {
                        calls += 1;
                        Err(AppError::msg("No such file(s)."))
                    },
                    |targets| {
                        check_live_targets(
                            targets,
                            &format!("... depotFile {}\n{status}\n", targets[0]),
                        )
                    },
                )
                .unwrap_err();
            assert_eq!(calls, 1);
            assert!(error.to_string().contains(&plan.files[0]));
        }
    }

    #[test]
    fn does_not_retry_failures_or_expand_an_explicit_mapping() {
        for error in [
            AppError::Cancelled,
            AppError::P4Login,
            AppError::msg("Permission denied."),
            AppError::msg("Can't clobber writable file."),
        ] {
            let mut plan = mapped_plan(true);
            let mut calls = 0;
            let mut failure = Some(error);
            let result = plan.preview(
                |_| {
                    calls += 1;
                    Err(failure.take().unwrap())
                },
                |_| panic!("no retry"),
            );
            assert!(result.is_err());
            assert_eq!(calls, 1);
        }
        let mut plan = mapped_plan(true);
        plan.mapping = None;
        plan.options.extend(["-S".into(), "//project/dev".into()]);
        plan.files.clear();
        let result = plan.preview(
            |_| Err(AppError::msg("No mapping.")),
            |_| panic!("manual mapping"),
        );
        assert_eq!(result.unwrap_err().to_string(), "No mapping.");
        let mixed =
            restore_output("warning: No mapping.\nerror: Permission denied.\n", &[]).unwrap_err();
        assert!(!mapping_miss(&mixed));
    }

    #[test]
    fn verifies_reported_target_paths_and_propagates_partial_or_empty_previews() {
        let file = "//project/dev/first - second%23.txt";
        let output = format!("info: {file}#1 - unshelved, opened for edit\ninfo1: {file} - must resolve //project/main/first - second%23.txt@=42 before submitting\nexit: 0\n");
        let (display, paths) = restore_output(&output, &[file.to_owned()]).unwrap();
        assert_eq!(paths, [file.to_owned()].into());
        assert!(display.contains("must resolve"));
        assert!(restore_output(&output, &["//project/main/first - second%23.txt".into()]).is_err());
        assert!(restore_output(&format!("{output}warning: other file skipped\n"), &[]).is_err());
        assert!(restore_output("exit: 0\n", &[]).is_err());
    }
}
