use super::{cli, env_for, pending, require_numbered, P4Connection};
use crate::error::{AppError, AppResult};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Deserialize)]
pub struct P4RevertFile {
    change: String,
    path: String,
    action: String,
    rev: String,
}

const STALE: &str = "Opened files changed. Refresh and review the files again.";

pub fn revert(
    connection: &P4Connection,
    files: Vec<P4RevertFile>,
    delete_added: bool,
) -> AppResult<()> {
    let env = env_for(connection);
    revert_with(
        files,
        delete_added,
        |paths| pending::read_opened(&env, paths),
        |flags, paths| cli::run_p4_ok_files(&env, flags, paths).map(drop),
    )
}

fn revert_with(
    files: Vec<P4RevertFile>,
    delete_added: bool,
    read: impl FnMut(&[String]) -> AppResult<String>,
    mut run: impl FnMut(&[&str], &[String]) -> AppResult<()>,
) -> AppResult<()> {
    let mut expected = HashMap::with_capacity(files.len());
    let mut paths = Vec::with_capacity(files.len());
    for file in &files {
        if (file.change != "default" && require_numbered(&file.change)? != file.change)
            || file.path != file.path.trim()
            || file.action.is_empty()
            || expected.insert(file.path.as_str(), file).is_some()
        {
            return Err(AppError::msg("Choose individual opened files to revert."));
        }
        paths.push(file.path.clone());
    }
    // Check all batches before the first write, including selections spanning changelists.
    pending::visit_opened(&paths, read, |change, record| {
        let file = expected
            .remove(record["depotFile"].as_str())
            .ok_or(AppError::StaleReview(STALE))?;
        if file.change != change
            || record.get("action") != Some(&file.action)
            || record.get("rev").map_or("", String::as_str) != file.rev
        {
            return Err(AppError::StaleReview(STALE));
        }
        Ok(())
    })?;
    if !expected.is_empty() {
        return Err(AppError::StaleReview(STALE));
    }

    // Keep moves together. Wipe only explicit adds, after ordinary reverts succeed.
    let mut groups = BTreeMap::<_, Vec<String>>::new();
    for (file, path) in files.iter().zip(paths) {
        let wipe = delete_added && file.action == "add";
        groups
            .entry((wipe, file.change.as_str()))
            .or_default()
            .push(path);
    }
    for (index, ((wipe, change), paths)) in groups.into_iter().enumerate() {
        let mut flags = vec!["revert", "-c", change];
        if wipe {
            flags.push("-w");
        }
        match run(&flags, &paths) {
            // A renewed login must not replay a completed group.
            Err(AppError::P4Login) if index > 0 => return Err(AppError::StaleReview(STALE)),
            result => result?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(change: &str, name: &str, action: &str) -> P4RevertFile {
        P4RevertFile {
            change: change.into(),
            path: format!("//depot/{name}"),
            action: action.into(),
            rev: "3".into(),
        }
    }

    fn record(path: &str, change: &str, action: &str) -> String {
        format!("... depotFile {path}\n... change {change}\n... action {action}\n... rev 3\n\n")
    }

    fn mixed() -> Vec<P4RevertFile> {
        vec![
            file("42", "new%23file", "add"),
            file("default", "old", "move/delete"),
            file("default", "new", "move/add"),
            file("42", "edited", "edit"),
        ]
    }

    fn opened(_: &[String]) -> AppResult<String> {
        Ok(mixed()
            .iter()
            .rev()
            .map(|file| {
                let change = if file.change == "default" {
                    "0"
                } else {
                    &file.change
                };
                record(&file.path, change, &file.action)
            })
            .collect())
    }

    #[test]
    fn scopes_each_write_and_wipes_only_reviewed_adds_when_requested() {
        for delete_added in [false, true] {
            let mut writes = Vec::new();
            revert_with(mixed(), delete_added, opened, |flags, paths| {
                writes.push(format!("{} {}", flags.join(" "), paths.join(" ")));
                Ok(())
            })
            .unwrap();
            assert_eq!(writes[1], "revert -c default //depot/old //depot/new");
            if delete_added {
                assert_eq!(writes.len(), 3);
                assert_eq!(writes[0], "revert -c 42 //depot/edited");
                assert_eq!(writes[2], "revert -c 42 -w //depot/new%23file");
            } else {
                assert_eq!(writes.len(), 2);
                assert_eq!(writes[0], "revert -c 42 //depot/new%23file //depot/edited");
            }
        }
    }

    #[test]
    fn rejects_moved_reopened_changed_or_ambiguous_files_before_writing() {
        let row = record("//depot/item", "42", "add");
        for result in [
            String::new(),
            row.repeat(2),
            row.replace("42", "43"),
            row.replace("add", "edit"),
            row.replace("rev 3", "rev 4"),
            row.replace("item", "other"),
        ] {
            let error = revert_with(
                vec![file("42", "item", "add")],
                true,
                |_| Ok(result.clone()),
                |_, _| panic!("stale write"),
            )
            .unwrap_err();
            assert!(matches!(error, AppError::StaleReview(_)));
        }
    }

    #[test]
    fn rejects_duplicate_paths_patterns_and_invalid_changes_without_running_commands() {
        for files in [
            vec![],
            vec![file("default", "...", "edit")],
            vec![file("42", "*", "add")],
            vec![file("-a", "item", "edit")],
            vec![file("42", "item", "edit"), file("43", "item", "add")],
        ] {
            assert!(revert_with(
                files,
                true,
                |_| panic!("invalid read"),
                |_, _| panic!("invalid write")
            )
            .is_err());
        }
    }

    #[test]
    fn verifies_all_read_batches_before_reverting_any_file() {
        let files = (0..1025)
            .map(|i| file("42", &i.to_string(), "edit"))
            .collect();
        let mut reads = 0;
        let result = revert_with(
            files,
            false,
            |paths| {
                reads += 1;
                Ok(paths
                    .iter()
                    .filter(|path| !path.ends_with("/1024"))
                    .map(|path| record(path, "42", "edit"))
                    .collect())
            },
            |_, _| panic!("incomplete review"),
        );
        assert!(reads > 1);
        assert!(matches!(result, Err(AppError::StaleReview(_))));
    }

    #[test]
    fn login_retries_are_safe_only_before_the_first_successful_group() {
        for completed in 0..3 {
            let mut writes = 0;
            let result = revert_with(mixed(), true, opened, |_, _| {
                if writes == completed {
                    return Err(AppError::P4Login);
                }
                writes += 1;
                Ok(())
            });
            assert_eq!(writes, completed);
            if completed == 0 {
                assert!(matches!(result, Err(AppError::P4Login)));
            } else {
                assert!(matches!(result, Err(AppError::StaleReview(_))));
            }
        }
    }
}
