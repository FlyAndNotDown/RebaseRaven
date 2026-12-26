use super::changelists::validate_shelf_submission;
use super::{
    change_spec, env_for, load_pending_summary, require_description, require_numbered, run_ok,
    save_change, P4Connection,
};
use crate::error::{AppError, AppResult};
use crate::p4::parse::{
    blank_change_spec, created_change_id, set_description, set_spec_field, spec_field,
    valid_depot_path,
};
use crate::p4::{cli, shelf_detail};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewedFile {
    depot_path: String,
    action: String,
    rev: String,
    #[serde(default)]
    digest: String,
    #[serde(default)]
    file_size: String,
}

#[derive(Deserialize)]
pub struct P4SubmitSelection {
    files: Vec<ReviewedFile>,
    total: usize,
    stream: bool,
}

fn changed() -> AppError {
    AppError::StaleReview("The changelist has changed. Refresh and review the files again.")
}

impl P4SubmitSelection {
    fn selected(&self) -> AppResult<HashMap<&str, &ReviewedFile>> {
        let paths: HashMap<_, _> = self
            .files
            .iter()
            .map(|file| (file.depot_path.as_str(), file))
            .collect();
        if paths.len() != self.files.len()
            || paths.len() > self.total
            || (paths.is_empty() && (self.total != 0 || !self.stream))
            || paths
                .keys()
                .any(|p| !valid_depot_path(p) || p.contains("...") || *p != p.trim())
        {
            return Err(AppError::msg(
                "Choose individual files from the changelist.",
            ));
        }
        Ok(paths)
    }

    // Edit only the Files section of the server-generated form. Keeping original
    // lines preserves escaping, action comments and the separate Jobs section.
    fn filter_form(&self, spec: &str) -> AppResult<String> {
        let mut remaining = self.selected()?;
        let mut output = String::with_capacity(spec.len());
        let mut in_files = false;
        let mut total = 0;
        let mut stream = false;
        for line in spec.lines() {
            if !line.starts_with([' ', '\t']) && !line.is_empty() && !line.starts_with('#') {
                in_files = line.trim_end() == "Files:";
                stream |= line.starts_with("Stream:");
            } else if in_files && line.trim_start().starts_with("//") {
                let (path, comment) = line.split_once('#').ok_or_else(changed)?;
                total += 1;
                let Some(reviewed) = remaining.remove(path.trim()) else {
                    continue;
                };
                if comment.split_whitespace().next() != Some(reviewed.action.as_str()) {
                    return Err(changed());
                }
            } else if in_files && !line.trim().is_empty() && !line.trim_start().starts_with('#') {
                return Err(changed());
            }
            output.push_str(line);
            output.push('\n');
        }
        if !remaining.is_empty() || total != self.total || stream != self.stream {
            return Err(changed());
        }
        Ok(output)
    }

    fn verify_shelf(&self, shelf: &super::P4Changelist, copy: bool) -> AppResult<()> {
        let total = if copy { self.files.len() } else { self.total };
        let mut remaining = self.selected()?;
        let mut seen = HashSet::new();
        for file in &shelf.files {
            if !seen.insert(&file.depot_path) {
                return Err(changed());
            }
            if let Some(reviewed) = remaining.remove(file.depot_path.as_str()) {
                if reviewed.action != file.action
                    || reviewed.rev != file.rev
                    || reviewed.digest != file.digest
                    || reviewed.file_size != file.file_size
                {
                    return Err(changed());
                }
            }
        }
        if shelf.files.len() != total
            || shelf.shelved_stream.is_some() != (!copy && self.stream)
            || !remaining.is_empty()
        {
            return Err(changed());
        }
        Ok(())
    }
}

pub fn submit(
    connection: &P4Connection,
    change_id: &str,
    description: &str,
    selection: &P4SubmitSelection,
) -> AppResult<()> {
    require_description(description)?;
    let env = env_for(connection);
    let (spec, fix_statuses) = change_spec(&env, change_id)?;
    let spec = set_description(&selection.filter_form(&spec)?, description);
    let args: &[&str] = if fix_statuses {
        &["submit", "-s", "-i"]
    } else {
        &["submit", "-i"]
    };
    run_ok(&env, args, Some(&spec))?;
    Ok(())
}

pub fn submit_shelf(
    connection: &P4Connection,
    change_id: &str,
    description: &str,
    selection: &P4SubmitSelection,
) -> AppResult<()> {
    require_description(description)?;
    let id = require_numbered(change_id)?;
    let pending = load_pending_summary(connection)?;
    let change = pending
        .iter()
        .find(|change| change.id == id)
        .ok_or_else(changed)?;
    validate_shelf_submission(connection, change)?;
    selection.verify_shelf(&shelf_detail(connection, &id)?, false)?;
    let env = env_for(connection);
    if selection.files.len() == selection.total {
        save_change(connection, &id, description)?;
        selection.verify_shelf(&shelf_detail(connection, &id)?, false)?;
        run_ok(&env, &["submit", "-e", &id], None)?;
        return Ok(());
    }

    // submit -e consumes a whole shelf. Copy only the reviewed files on the
    // server, leaving the original shelf, stream spec and working tree intact.
    let (source, _) = change_spec(&env, &id)?;
    let mut spec = blank_change_spec(&connection.client, &connection.user, description);
    if spec_field(&source, "Type") == "restricted" {
        spec = set_spec_field(&spec, "Type", "restricted");
    }
    let output = run_ok(&env, &["change", "-i"], Some(&spec))?;
    let target = created_change_id(&output)
        .filter(|target| target != &id)
        .ok_or_else(|| AppError::msg(output.trim()))?;
    let paths: Vec<_> = selection
        .files
        .iter()
        .map(|file| file.depot_path.clone())
        .collect();
    submit_copy(
        &id,
        &target,
        &paths,
        |args, files| cli::run_p4_ok_files(&env, args, files),
        || selection.verify_shelf(&shelf_detail(connection, &target)?, true),
    )
}

fn submit_copy(
    source: &str,
    target: &str,
    paths: &[String],
    mut run: impl FnMut(&[&str], &[String]) -> AppResult<String>,
    verify: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    let copy_and_submit = || -> AppResult<()> {
        for batch in cli::file_batches(paths) {
            run(&["reshelve", "-Af", "-s", source, "-c", target], batch)?;
        }
        verify()?;
        run(&["submit", "-e", target], &[])?;
        Ok(())
    };
    // Do not automatically replay a multi-command mutation after a login error.
    copy_and_submit().map_err(|error| {
        AppError::msg(format!(
            "Check new changelist {target} before retrying. The original shelf is intact. {error}"
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::p4::parse::{indexed_groups, parse_ztag};
    use crate::p4::workspace::{change_from_record, files_from_groups};

    fn selection(paths: &[&str]) -> P4SubmitSelection {
        P4SubmitSelection {
            files: paths
                .iter()
                .map(|path| ReviewedFile {
                    depot_path: path.to_string(),
                    action: if *path == "//depot/a" { "edit" } else { "add" }.into(),
                    rev: "1".into(),
                    digest: "abc".into(),
                    file_size: "42".into(),
                })
                .collect(),
            total: 2,
            stream: false,
        }
    }

    #[test]
    fn keeps_only_selected_files_without_changing_descriptions_or_job_fixes() {
        let form = "Change:\t42\nDescription:\n\t//depot/a\n\nFiles:\n\t//depot/a\t# edit\n\t//depot/a b%23.txt\t# add\n\nJobs:\n\tjob1 fixed\n";
        let selected = selection(&["//depot/a b%23.txt"]);
        assert_eq!(
            selected.filter_form(form).unwrap(),
            form.replace("\t//depot/a\t# edit\n", "")
        );
        let all = selection(&["//depot/a b%23.txt", "//depot/a"]);
        assert_eq!(all.filter_form(form).unwrap(), form);
        assert!(all
            .filter_form(&form.replace("# edit", "# delete"))
            .is_err());
    }

    #[test]
    fn refuses_empty_duplicate_stale_or_pattern_selections() {
        let form = "Change:\tnew\nFiles:\n\t//depot/a\t# edit\n\t//depot/b\t# add\n";
        for invalid in [
            selection(&[]),
            selection(&["//depot/a", "//depot/a"]),
            selection(&["//depot/c"]),
            selection(&["//depot/..."]),
            selection(&["//depot/*"]),
            selection(&["//depot/a\n"]),
        ] {
            assert!(invalid.filter_form(form).is_err());
        }
        let selected = selection(&["//depot/a"]);
        assert!(selected
            .filter_form(&format!("{form}\t//depot/new\n"))
            .is_err());
        assert!(selected
            .filter_form(&format!("{form}Stream:\t//project/main\n"))
            .is_err());
    }

    #[test]
    fn allows_a_reviewed_stream_only_form() {
        let selected = P4SubmitSelection {
            files: vec![],
            total: 0,
            stream: true,
        };
        let form = "Change:\t42\nStream:\t//project/main\n";
        assert_eq!(selected.filter_form(form).unwrap(), form);
        assert!(selected.filter_form("Change:\t42\n").is_err());
    }

    #[test]
    fn submits_only_the_copy_after_every_selected_file_has_been_verified() {
        let paths: Vec<_> = (0..513).map(|i| format!("//depot/file-{i}")).collect();
        let verified = std::cell::Cell::new(false);
        let mut copied = Vec::new();
        let mut submitted = 0;
        submit_copy(
            "42",
            "91",
            &paths,
            |args, files| {
                if args[0] == "reshelve" {
                    assert!(!verified.get());
                    assert_eq!(args, ["reshelve", "-Af", "-s", "42", "-c", "91"]);
                    copied.extend_from_slice(files);
                } else {
                    assert!(verified.get());
                    assert_eq!(args, ["submit", "-e", "91"]);
                    assert!(files.is_empty());
                    submitted += 1;
                }
                Ok(String::new())
            },
            || {
                verified.set(true);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(copied, paths);
        assert_eq!(submitted, 1);
    }

    #[test]
    fn stops_before_submit_on_partial_copy_or_review_failure() {
        let paths: Vec<_> = (0..513).map(|i| format!("//depot/file-{i}")).collect();
        for fail_copy in [true, false] {
            let mut batches = 0;
            let error = submit_copy(
                "42",
                "91",
                &paths,
                |args, _| {
                    assert_eq!(args[0], "reshelve");
                    batches += 1;
                    if fail_copy && batches == 2 {
                        return Err(AppError::msg("Copy failed"));
                    }
                    Ok(String::new())
                },
                || {
                    assert!(!fail_copy);
                    Err(changed())
                },
            )
            .unwrap_err();
            assert_eq!(batches, 2);
            assert!(error
                .to_string()
                .contains("Check new changelist 91 before retrying"));
        }
    }

    #[test]
    fn requires_the_reshelved_copy_to_match_the_selection_exactly() {
        let connection = P4Connection {
            root: String::new(),
            port: String::new(),
            user: "alice".into(),
            client: "main".into(),
            charset: String::new(),
            stream: None,
            server: String::new(),
        };
        let record = &parse_ztag("... change 42\n... depotFile0 //depot/a\n... action0 edit\n... rev0 1\n... digest0 abc\n... fileSize0 42\n... depotFile1 //depot/b\n... action1 edit\n")[0];
        let files = files_from_groups(&connection, &indexed_groups(record), true);
        let mut shelf = change_from_record(record, files, true);
        let selected = selection(&["//depot/a"]);
        assert!(selected.verify_shelf(&shelf, false).is_ok());
        let mut duplicate = shelf.clone();
        duplicate.files[1] = duplicate.files[0].clone();
        assert!(selected.verify_shelf(&duplicate, false).is_err());
        assert!(selected.verify_shelf(&shelf, true).is_err());
        shelf.files.retain(|file| file.depot_path == "//depot/a");
        assert!(selected.verify_shelf(&shelf, true).is_ok());
        for field in ["action", "rev", "digest", "size"] {
            let mut changed = shelf.clone();
            let file = &mut changed.files[0];
            match field {
                "action" => file.action = "delete".into(),
                "rev" => file.rev = "2".into(),
                "digest" => file.digest = "xyz".into(),
                _ => file.file_size.clear(),
            }
            assert!(selected.verify_shelf(&changed, true).is_err());
        }
        assert!(selected.verify_shelf(&shelf, false).is_err());
        assert!(selection(&["//depot/b"])
            .verify_shelf(&shelf, true)
            .is_err());
    }
}
