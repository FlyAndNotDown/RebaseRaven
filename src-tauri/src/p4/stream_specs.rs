//! Public stream definitions retain unexposed fields and reject stale edits.
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use serde::{Deserialize, Serialize};

use super::parse::{
    block, block_lines, read_description, spec_field, spec_field_text, stable_spec, update_form,
    ztag_records, FormEdit,
};
use super::review::run;
use super::workspace::{env_for, P4Connection};
use crate::error::{AppError, AppResult};

const STALE: &str = "The stream definition changed. Reload it before saving or deleting.";
const EXISTS: &str = "This stream already exists. Choose another path.";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4StreamOptions {
    pub locked: bool,
    pub owner_submit: bool,
    pub to_parent: bool,
    pub from_parent: bool,
    pub merge_any: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4StreamSpecEdit {
    pub path: String,
    pub name: String,
    pub owner: String,
    pub kind: String,
    pub parent: String,
    pub parent_view: String,
    pub description: String,
    pub options: P4StreamOptions,
    pub paths: Vec<String>,
    pub remapped: Vec<String>,
    pub ignored: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4StreamSpec {
    #[serde(flatten)]
    pub edit: P4StreamSpecEdit,
    pub fingerprint: String,
    pub opened: bool,
    pub editable_fields: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4StreamSetup {
    pub path: String,
    pub kind: String,
    pub parent: String,
    pub parent_view: Option<String>,
}

pub(super) fn stream_path(value: &str) -> AppResult<&str> {
    let parts: Vec<_> = value.strip_prefix("//").unwrap_or("").split('/').collect();
    if value.len() > 1024
        || parts.len() < 2
        || parts
            .iter()
            .any(|part| part.is_empty() || matches!(*part, "." | ".."))
        || value.contains(['@', '#', '*', '%', '?', '\\', '"', ','])
        || value.contains("...")
        || value
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(AppError::msg(
            "Enter one stream path without wildcards or revision suffixes.",
        ));
    }
    Ok(value)
}

fn validate_setup(setup: &P4StreamSetup) -> AppResult<()> {
    stream_path(&setup.path)?;
    if !matches!(
        setup.kind.as_str(),
        "mainline" | "development" | "release" | "virtual" | "task" | "sparsedev" | "sparserel"
    ) {
        return Err(AppError::msg("Choose a supported stream type."));
    }
    if setup.kind == "mainline" {
        if setup.parent != "none" {
            return Err(AppError::msg("A mainline stream must have no parent."));
        }
    } else {
        stream_path(&setup.parent)?;
        if setup.path == setup.parent {
            return Err(AppError::msg("Choose a different parent stream."));
        }
    }
    if setup
        .parent_view
        .as_deref()
        .is_some_and(|value| !matches!(value, "inherit" | "noinherit"))
        || (matches!(
            setup.kind.as_str(),
            "virtual" | "task" | "sparsedev" | "sparserel"
        ) && setup.parent_view.as_deref() == Some("noinherit"))
    {
        return Err(AppError::msg(
            "Choose a parent view supported by this stream type.",
        ));
    }
    Ok(())
}

pub(super) fn fingerprint(connection: &P4Connection, spec: &str) -> String {
    let mut hash = DefaultHasher::new();
    (
        &connection.port,
        &connection.user,
        &connection.client,
        &connection.charset,
        stable_spec(spec),
    )
        .hash(&mut hash);
    format!("{:016x}", hash.finish())
}

// Preserve stream mapping comments, including inherited ## source annotations.
fn mapping(spec: &str, field: &str) -> Vec<String> {
    block_lines(spec, field).map(String::from).collect()
}

pub(super) fn parsed(connection: &P4Connection, spec: &str) -> P4StreamSpec {
    let options = spec_field(spec, "Options");
    let has = |value| options.split_whitespace().any(|word| word == value);
    P4StreamSpec {
        edit: P4StreamSpecEdit {
            path: spec_field(spec, "Stream"),
            name: spec_field(spec, "Name"),
            owner: spec_field(spec, "Owner"),
            kind: spec_field(spec, "Type"),
            parent: spec_field(spec, "Parent"),
            parent_view: spec_field(spec, "ParentView"),
            description: read_description(spec),
            options: P4StreamOptions {
                locked: has("locked"),
                owner_submit: has("ownersubmit"),
                to_parent: has("toparent"),
                from_parent: has("fromparent"),
                merge_any: has("mergeany"),
            },
            paths: mapping(spec, "Paths"),
            remapped: mapping(spec, "Remapped"),
            ignored: mapping(spec, "Ignored"),
        },
        fingerprint: fingerprint(connection, spec),
        opened: false,
        editable_fields: Vec::new(),
    }
}

fn exists(path: &str, read: impl FnOnce(&[&str]) -> AppResult<String>) -> AppResult<bool> {
    stream_path(path)?;
    let output = read(&["-ztag", "streams", "-m", "1", path])?;
    let found = ztag_records(&output).any(|row| row.contains_key("Stream"));
    Ok(found)
}

fn template(
    setup: &P4StreamSetup,
    read: impl FnOnce(&[&str]) -> AppResult<String>,
) -> AppResult<String> {
    validate_setup(setup)?;
    let mut args = vec!["stream", "-o", "-t", &setup.kind];
    if setup.kind != "mainline" {
        args.extend(["-P", &setup.parent]);
    }
    if let Some(view) = &setup.parent_view {
        args.extend(["--parentview", view]);
    }
    args.push(&setup.path);
    read(&args)
}

pub fn new_stream_spec(
    connection: &P4Connection,
    setup: &P4StreamSetup,
) -> AppResult<P4StreamSpec> {
    validate_setup(setup)?;
    let read = |args: &[&str]| run(connection, args);
    if exists(&setup.path, read)? {
        return Err(AppError::msg(EXISTS));
    }
    Ok(parsed(connection, &template(setup, read)?))
}

pub(super) fn loaded(connection: &P4Connection, path: &str) -> AppResult<(String, P4StreamSpec)> {
    let read = |args: &[&str]| run(connection, args);
    if !exists(path, read)? {
        return Err(AppError::msg(
            "The selected Perforce object no longer exists.",
        ));
    }
    load_present(connection, path, read)
}

// Both regular reads and saves check existence first: stream -o alone would
// return a new template for a stream that has been deleted.
fn load_present(
    connection: &P4Connection,
    path: &str,
    mut read: impl FnMut(&[&str]) -> AppResult<String>,
) -> AppResult<(String, P4StreamSpec)> {
    let spec = read(&["stream", "-o", path])?;
    let mut result = parsed(connection, &spec);
    if connection.stream.as_deref() == Some(path) {
        let opened = read(&["-ztag", "opened", "-So"])?;
        if ztag_records(&opened).any(|row| row.get("stream").is_some_and(|value| value == path)) {
            let schema = read(&["spec", "-o", "stream"])?;
            result.opened = true;
            result.editable_fields = block(&schema, "Openable")
                .iter()
                .filter_map(|line| {
                    let (field, mode) = line.split_once(char::is_whitespace)?;
                    matches!(mode.trim(), "isolate" | "propagate").then(|| field.to_string())
                })
                .collect();
            result.fingerprint = fingerprint(connection, &format!("{spec}\n{opened}\n{schema}"));
        }
    }
    Ok((spec, result))
}

pub fn read_stream_spec(connection: &P4Connection, path: &str) -> AppResult<P4StreamSpec> {
    loaded(connection, path).map(|(_, spec)| spec)
}

impl P4StreamSpecEdit {
    fn setup(&self) -> P4StreamSetup {
        P4StreamSetup {
            path: self.path.clone(),
            kind: self.kind.clone(),
            parent: self.parent.clone(),
            parent_view: (!self.parent_view.is_empty()).then(|| self.parent_view.clone()),
        }
    }
}

fn edited_spec(spec: &str, edit: &P4StreamSpecEdit) -> AppResult<String> {
    validate_setup(&edit.setup())?;
    if edit.path != spec_field(spec, "Stream") {
        return Err(AppError::msg(STALE));
    }
    if edit.parent_view != spec_field(spec, "ParentView") {
        return Err(AppError::msg(
            "Convert the parent view before editing this stream definition.",
        ));
    }
    if edit.owner.is_empty()
        || edit.owner.len() > 1024
        || edit.owner.starts_with('-')
        || edit
            .owner
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
        || edit.name.trim().is_empty()
        || edit.name.len() > 1024
        || edit.name.chars().any(char::is_control)
        || edit.description.len() > 65_536
        || edit.description.contains('\0')
    {
        return Err(AppError::msg(
            "Enter a stream name, owner and description smaller than 64 KiB.",
        ));
    }
    for lines in [&edit.paths, &edit.remapped, &edit.ignored] {
        if lines.len() > 5000
            || lines.iter().any(|line| {
                line.len() > 8192
                    || line.chars().any(|ch| ch.is_control() && ch != '\t')
                    || line.trim().is_empty()
            })
        {
            return Err(AppError::msg(
                "Enter one stream mapping per line, up to 5000 lines.",
            ));
        }
    }
    if !edit
        .paths
        .iter()
        .any(|line| !line.trim_start().starts_with('#'))
    {
        return Err(AppError::msg(
            "Enter one stream mapping per line, up to 5000 lines.",
        ));
    }
    if edit.kind == "virtual" && (edit.options.to_parent || edit.options.from_parent) {
        return Err(AppError::msg(
            "Virtual streams must disable integration to and from their parent.",
        ));
    }
    let pairs = [
        ("locked", "unlocked", edit.options.locked),
        ("ownersubmit", "allsubmit", edit.options.owner_submit),
        ("toparent", "notoparent", edit.options.to_parent),
        ("fromparent", "nofromparent", edit.options.from_parent),
        ("mergeany", "mergedown", edit.options.merge_any),
    ];
    let old_options = spec_field(spec, "Options");
    let mut options: Vec<_> = old_options
        .split_whitespace()
        .filter(|word| !pairs.iter().any(|(yes, no, _)| word == yes || word == no))
        .collect();
    options.extend(
        pairs
            .iter()
            .map(|(yes, no, enabled)| if *enabled { *yes } else { *no }),
    );
    Ok(update_form(
        spec,
        &[
            FormEdit::Value("Name", &edit.name),
            FormEdit::Value("Owner", &edit.owner),
            FormEdit::Value("Type", &edit.kind),
            FormEdit::Value("Parent", &edit.parent),
            FormEdit::Description(&edit.description),
            FormEdit::Value("Options", &options.join(" ")),
            FormEdit::Block("Paths", &edit.paths),
            FormEdit::Block("Remapped", &edit.remapped),
            FormEdit::Block("Ignored", &edit.ignored),
        ],
    ))
}

pub fn save_stream_spec(
    connection: &P4Connection,
    edit: &P4StreamSpecEdit,
    expected: Option<&str>,
) -> AppResult<P4StreamSpec> {
    let updated = prepare_save(connection, edit, expected, |args| run(connection, args))?;
    super::cli::run_p4_ok(&env_for(connection), &["stream", "-i"], Some(&updated))?;
    read_stream_spec(connection, &edit.path)
}

fn prepare_save(
    connection: &P4Connection,
    edit: &P4StreamSpecEdit,
    expected: Option<&str>,
    mut read: impl FnMut(&[&str]) -> AppResult<String>,
) -> AppResult<String> {
    if exists(&edit.path, &mut read)? != expected.is_some() {
        return Err(AppError::msg(if expected.is_some() {
            STALE
        } else {
            EXISTS
        }));
    }
    if let Some(expected) = expected {
        let (original, current) = load_present(connection, &edit.path, read)?;
        if current.fingerprint != expected {
            return Err(AppError::msg(STALE));
        }
        let updated = edited_spec(&original, edit)?;
        if current.opened {
            validate_private_fields(&original, &updated, &current.editable_fields)?;
        }
        Ok(updated)
    } else {
        let original = template(&edit.setup(), read)?;
        edited_spec(&original, edit)
    }
}

pub fn delete_stream_spec(connection: &P4Connection, path: &str, expected: &str) -> AppResult<()> {
    let current = read_stream_spec(connection, path)?;
    if current.fingerprint != expected {
        return Err(AppError::msg(STALE));
    }
    if current.opened {
        return Err(AppError::msg(
            "Revert or submit the private stream definition before deleting the stream.",
        ));
    }
    // Keep server protections for populated streams, child streams and clients.
    run(connection, &["stream", "-d", path])?;
    Ok(())
}

fn sorted_options(spec: &str) -> Vec<&str> {
    let mut values: Vec<_> = spec_field_text(spec, "Options")
        .split_whitespace()
        .collect();
    values.sort_unstable();
    values
}

fn validate_private_fields(before: &str, after: &str, editable: &[String]) -> AppResult<()> {
    for field in [
        "Owner",
        "Name",
        "Parent",
        "Type",
        "Description",
        "Options",
        "Paths",
        "Remapped",
        "Ignored",
    ] {
        if editable.iter().any(|value| value == field) {
            continue;
        }
        let unchanged = match field {
            "Description" => read_description(before) == read_description(after),
            "Paths" | "Remapped" | "Ignored" => {
                block_lines(before, field).eq(block_lines(after, field))
            }
            "Options" => sorted_options(before) == sorted_options(after),
            _ => spec_field_text(before, field) == spec_field_text(after, field),
        };
        if !unchanged {
            return Err(AppError::msg("This field is not isolated by the server's stream definition. Submit or revert the private edit first."));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const SPEC: &str = "Stream: //project/dev\nName: Development\nOwner: alice\nParent: //project/main\nType: development\nParentView: inherit\nOptions: allsubmit unlocked toparent fromparent mergedown futureoption\nDescription:\n\tDevelopment work\nPaths:\n\tshare ...\n\t## keep source annotation\nRemapped:\n\told/... new/...\nIgnored:\n\t.cache\nComponents:\n\treadonly lib //library/main\nCustom: preserved\n";
    fn connection() -> P4Connection {
        P4Connection {
            root: String::new(),
            port: "example:1666".into(),
            user: "alice".into(),
            client: "workspace".into(),
            charset: String::new(),
            stream: Some("//project/dev".into()),
            server: String::new(),
        }
    }
    #[test]
    fn edits_preserve_components_custom_fields_comments_and_unknown_options() {
        let mut edit = parsed(&connection(), SPEC).edit;
        edit.name = "Feature work".into();
        edit.description = "Options: keep this line\nName: sample".into();
        edit.options.owner_submit = true;
        edit.options.locked = true;
        edit.paths.push("exclude build/...".into());
        let saved = edited_spec(SPEC, &edit).unwrap();
        assert!(saved.contains("readonly lib //library/main\n"));
        assert!(saved.contains("Custom: preserved\n"));
        assert!(saved.contains("## keep source annotation\n"));
        let reread = parsed(&connection(), &saved);
        assert_eq!(reread.edit.name, "Feature work");
        assert_eq!(reread.edit.description, edit.description);
        assert_eq!(reread.edit.paths, edit.paths);
        let options = spec_field(&saved, "Options");
        assert!(options.contains("futureoption"));
        assert!(options.contains("ownersubmit"));
        assert!(!options
            .split_whitespace()
            .any(|word| word == "allsubmit" || word == "unlocked"));
    }
    #[test]
    fn clearing_a_stream_description_keeps_server_field_order_and_no_placeholder() {
        let mut edit = parsed(&connection(), SPEC).edit;
        edit.description.clear();
        edit.remapped.clear();
        let saved = edited_spec(SPEC, &edit).unwrap();
        assert!(saved.contains("Description:\nPaths:\n"));
        assert!(saved.contains("Remapped:\nIgnored:\n\t.cache\nComponents:\n"));
        assert_eq!(edited_spec(&saved, &edit).unwrap(), saved);
    }

    #[test]
    fn stream_blocks_keep_comments_and_stop_before_other_fields() {
        let spec = "Description:\n\tPaths: example\nPATHS:\n  # note\n\t## inherited\n\tshare ...\nIgnored:\n\t.cache\n";
        assert_eq!(
            mapping(spec, "Paths"),
            ["# note", "## inherited", "share ..."]
        );
        assert!(mapping(spec, "Remapped").is_empty());
    }

    #[test]
    fn rejects_form_injection_invalid_lineage_and_parent_view_conversion() {
        for value in [
            "project/dev",
            "//project/dev@2",
            "//project/...",
            "//project/dev\nType: task",
            "//project//dev",
            "//project/dev/",
        ] {
            assert!(stream_path(value).is_err());
        }
        let original = parsed(&connection(), SPEC).edit;
        let mut edit = original.clone();
        edit.parent = edit.path.clone();
        assert!(edited_spec(SPEC, &edit).is_err());
        let mut edit = original.clone();
        edit.parent_view = "noinherit".into();
        assert!(edited_spec(SPEC, &edit).is_err());
        let mut edit = original.clone();
        edit.paths = vec!["share ...\nOwner: bob".into()];
        assert!(edited_spec(SPEC, &edit).is_err());
        let mut edit = original.clone();
        edit.kind = "virtual".into();
        assert!(edited_spec(SPEC, &edit).is_err());
        edit.options.to_parent = false;
        edit.options.from_parent = false;
        assert!(edited_spec(SPEC, &edit).is_ok());
        let mut edit = original;
        edit.kind = "mainline".into();
        assert!(edited_spec(SPEC, &edit).is_err());
        edit.parent = "none".into();
        assert!(edited_spec(SPEC, &edit).is_ok());
    }
    #[test]
    fn fingerprints_ignore_access_time_but_include_server_user_and_fields() {
        let connection = connection();
        assert_eq!(
            fingerprint(&connection, SPEC),
            fingerprint(&connection, &format!("Access: today\n{SPEC}"))
        );
        assert_ne!(
            fingerprint(&connection, SPEC),
            fingerprint(&connection, &SPEC.replace("Development", "Changed"))
        );
        let mut other = connection.clone();
        other.port = "other:1666".into();
        assert_ne!(fingerprint(&connection, SPEC), fingerprint(&other, SPEC));
    }
    #[test]
    fn preparing_an_existing_stream_checks_presence_once_and_reviews_private_fields() {
        let connection = connection();
        let opened = "... stream //project/dev\n";
        let schema = "Openable:\n\tPaths isolate\n\tOwner shared\n";
        let expected = fingerprint(&connection, &format!("{SPEC}\n{opened}\n{schema}"));
        let mut edit = parsed(&connection, SPEC).edit;
        edit.paths.push("exclude output/...".into());
        let mut calls = Vec::new();
        let mut read = |args: &[&str]| {
            calls.push(args.join(" "));
            Ok(match args {
                ["-ztag", "streams", "-m", "1", "//project/dev"] => "... Stream //project/dev\n",
                ["stream", "-o", "//project/dev"] => SPEC,
                ["-ztag", "opened", "-So"] => opened,
                ["spec", "-o", "stream"] => schema,
                _ => panic!("Unexpected arguments: {args:?}"),
            }
            .into())
        };
        let saved = prepare_save(&connection, &edit, Some(&expected), &mut read).unwrap();
        assert_eq!(mapping(&saved, "Paths"), edit.paths);
        edit.owner = "another".into();
        assert!(prepare_save(&connection, &edit, Some(&expected), read).is_err());
        let expected_calls = [
            "-ztag streams -m 1 //project/dev",
            "stream -o //project/dev",
            "-ztag opened -So",
            "spec -o stream",
        ];
        assert_eq!(calls, expected_calls.repeat(2));
    }

    #[test]
    fn rejected_stream_saves_skip_templates_and_detect_changed_fingerprints() {
        let mut connection = connection();
        connection.stream = None;
        let stream = parsed(&connection, SPEC);
        let present = "... Stream //project/dev\n";
        for (expected, listing, message) in [
            (Some(stream.fingerprint.as_str()), "", STALE),
            (None, present, EXISTS),
        ] {
            let error = prepare_save(&connection, &stream.edit, expected, |args| {
                assert_eq!(args, ["-ztag", "streams", "-m", "1", "//project/dev"]);
                Ok(listing.into())
            })
            .unwrap_err();
            assert_eq!(error.to_string(), message);
        }
        let error = prepare_save(
            &connection,
            &stream.edit,
            Some(&stream.fingerprint),
            |args| match args {
                ["-ztag", "streams", ..] => Ok(present.into()),
                ["stream", "-o", "//project/dev"] => Ok(SPEC.replace("Development", "Renamed")),
                _ => panic!("Unexpected arguments: {args:?}"),
            },
        )
        .unwrap_err();
        assert_eq!(error.to_string(), STALE);
    }

    #[test]
    fn new_stream_saves_request_a_template_only_after_confirming_absence() {
        let connection = connection();
        let edit = parsed(&connection, SPEC).edit;
        let mut calls = Vec::new();
        let updated = prepare_save(&connection, &edit, None, |args| {
            calls.push(args.join(" "));
            Ok(if args[0] == "stream" {
                SPEC.into()
            } else {
                String::new()
            })
        })
        .unwrap();
        assert_eq!(
            calls,
            [
                "-ztag streams -m 1 //project/dev",
                "stream -o -t development -P //project/main --parentview inherit //project/dev"
            ]
        );
        assert_eq!(spec_field(&updated, "Stream"), edit.path);
    }

    #[test]
    fn private_edits_cannot_change_fields_excluded_from_server_isolation() {
        let mut edit = parsed(&connection(), SPEC).edit;
        edit.paths.push("exclude generated/...".into());
        let updated = edited_spec(SPEC, &edit).unwrap();
        assert!(validate_private_fields(SPEC, &updated, &["Paths".into()]).is_ok());
        edit.name = "Would publish immediately".into();
        let updated = edited_spec(SPEC, &edit).unwrap();
        assert!(validate_private_fields(SPEC, &updated, &["Paths".into()]).is_err());
        assert!(validate_private_fields(SPEC, &updated, &["Paths".into(), "Name".into()]).is_ok());
        assert!(updated.contains("Custom: preserved"));
    }
}
