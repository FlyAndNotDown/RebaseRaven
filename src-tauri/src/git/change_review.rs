//! Validate the files behind a Changes confirmation immediately before a write.
use super::*;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedChanges {
    branch: Option<String>,
    pub(super) head_id: Option<String>,
    files: Vec<ReviewedFile>,
}

#[derive(serde::Deserialize)]
struct ReviewedFile {
    unstaged: FileStatus,
    staged: Option<FileStatus>,
}

fn stale() -> AppError {
    AppError::StaleReview("The selected files or HEAD changed. Review the changes again.")
}

impl ReviewedChanges {
    pub(super) fn verify(&self, repo: &Repository) -> AppResult<Vec<String>> {
        if self.files.is_empty() {
            return Err(stale());
        }
        let mut selected = HashMap::with_capacity(self.files.len());
        for file in &self.files {
            let path = file.unstaged.path.as_str();
            if path.is_empty()
                || safe_repo_path(path)? != path
                || selected
                    .insert(path, (Some(&file.unstaged), file.staged.as_ref()))
                    .is_some()
            {
                return Err(stale());
            }
        }
        // Keep rename detection identical to the original status. A pathspec
        // limited to the destination can turn a rename into an addition.
        let live = status_snapshot(repo)?;
        for status in live.unstaged.iter().chain(&live.staged) {
            if status
                .path
                .match_indices('/')
                .any(|(i, _)| selected.contains_key(&status.path[..i]))
            {
                // A file pathspec would also act on unreviewed descendants.
                return Err(stale());
            }
            if let Some((unstaged, staged)) = selected.get_mut(status.path.as_str()) {
                let expected = if status.staged {
                    staged.take()
                } else {
                    unstaged.take()
                };
                if expected != Some(status) {
                    return Err(stale());
                }
            }
        }
        if selected
            .values()
            .any(|(unstaged, staged)| unstaged.is_some() || staged.is_some())
            || repo::checked_branch(repo)? != self.branch
            || repo::checked_revision(repo, "HEAD")? != self.head_id
        {
            return Err(stale());
        }

        let mut parents = HashSet::new();
        let mut directories = Vec::new();
        let mut paths = Vec::with_capacity(self.files.len());
        for file in &self.files {
            let path = file.unstaged.path.as_str();
            for (index, _) in path.match_indices('/') {
                let parent = &path[..index];
                if parents.insert(parent) && is_directory(repo.workdir(), parent)? == Some(false) {
                    return Err(stale());
                }
            }
            if is_directory(repo.workdir(), path)? == Some(true) {
                directories.push((path, true));
            }
            paths.push(path.to_owned());
        }
        // A gitlink is the only directory Git reports as an individual file.
        if !directories.is_empty() {
            let kinds = files::file_kinds(repo, &directories, &|| Ok(()))?;
            if directories
                .iter()
                .any(|(path, _)| kinds.get(*path) != Some(&GitFileKind::Submodule))
            {
                return Err(stale());
            }
        }
        Ok(paths)
    }
}

// Git can still report a tracked deletion after an ignored directory appears
// in its place. Checkout can remove that directory or a blocking parent file.
fn is_directory(root: &Path, path: &str) -> AppResult<Option<bool>> {
    match fs::symlink_metadata(root.join(path)) {
        Ok(metadata) => Ok(Some(metadata.is_dir())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{initial_commit, temp_repo};
    use super::*;

    fn review(repo: &Repository, paths: &[&str]) -> ReviewedChanges {
        let status = status_snapshot(repo).unwrap();
        let files = paths
            .iter()
            .map(|&path| ReviewedFile {
                unstaged: status
                    .unstaged
                    .iter()
                    .find(|file| file.path == path)
                    .unwrap()
                    .clone(),
                staged: status.staged.iter().find(|file| file.path == path).cloned(),
            })
            .collect();
        ReviewedChanges {
            branch: symbolic_branch(repo),
            head_id: head_oid(repo),
            files,
        }
    }

    fn reject_both(repo: &mut Repository, expected: ReviewedChanges) {
        let discard = discard_reviewed(repo, &expected);
        assert!(
            matches!(discard, Err(AppError::StaleReview(_))),
            "{discard:?}"
        );
        let stash = StashScope::Selected { expected }.save(repo, "stale", true);
        assert!(matches!(stash, Err(AppError::StaleReview(_))), "{stash:?}");
        assert!(list_stashes(repo).unwrap().is_empty());
    }

    #[test]
    fn a_new_directory_with_ignored_files_cannot_replace_a_reviewed_file() {
        let (root, mut repo) = temp_repo();
        fs::write(root.join(".gitignore"), "*.ignored\n").unwrap();
        fs::write(root.join("tracked"), "base").unwrap();
        stage_paths(&repo, &[".gitignore".into(), "tracked".into()]).unwrap();
        initial_commit(&root);
        fs::remove_file(root.join("tracked")).unwrap();
        fs::write(root.join("other"), "keep").unwrap();
        fs::write(root.join("loose"), "new").unwrap();
        let tracked = review(&repo, &["other", "tracked"]);
        let loose = review(&repo, &["other", "loose"]);
        fs::remove_file(root.join("loose")).unwrap();
        for dir in ["tracked", "loose"] {
            fs::create_dir(root.join(dir)).unwrap();
            fs::write(root.join(dir).join("new.ignored"), "preserve").unwrap();
        }
        fs::write(root.join("loose/visible"), "unrelated").unwrap();
        assert_eq!(
            tracked.files[1].unstaged,
            review(&repo, &["tracked"]).files[0].unstaged
        );
        reject_both(&mut repo, tracked);
        reject_both(&mut repo, loose);
        for path in ["tracked/new.ignored", "loose/new.ignored"] {
            assert_eq!(fs::read(root.join(path)).unwrap(), b"preserve");
        }
        assert_eq!(fs::read(root.join("other")).unwrap(), b"keep");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_removed_parent_can_be_recreated_but_a_blocking_file_must_survive() {
        let (root, mut repo) = temp_repo();
        fs::create_dir(root.join("dir")).unwrap();
        fs::write(root.join("dir/note"), "base").unwrap();
        stage_paths(&repo, &["dir/note".into()]).unwrap();
        initial_commit(&root);
        fs::remove_dir_all(root.join("dir")).unwrap();
        let expected = review(&repo, &["dir/note"]);
        fs::write(root.join("dir"), "blocker").unwrap();
        reject_both(&mut repo, expected);
        assert_eq!(fs::read(root.join("dir")).unwrap(), b"blocker");
        fs::remove_file(root.join("dir")).unwrap();
        discard_reviewed(&repo, &review(&repo, &["dir/note"])).unwrap();
        assert_eq!(fs::read(root.join("dir/note")).unwrap(), b"base");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn changes_to_either_side_of_one_selected_file_stop_the_entire_batch() {
        let (root, mut repo) = temp_repo();
        fs::write(root.join("tracked"), "base").unwrap();
        stage_paths(&repo, &["tracked".into()]).unwrap();
        initial_commit(&root);
        fs::write(root.join("loose"), "keep").unwrap();
        fs::write(root.join("tracked"), "index").unwrap();
        let paths = ["loose", "tracked"];
        let before = review(&repo, &paths);
        stage_paths(&repo, &["tracked".into()]).unwrap();
        fs::write(root.join("tracked"), "unstaged").unwrap();
        reject_both(&mut repo, before);
        let partial = review(&repo, &paths);
        unstage_paths(&repo, &["tracked".into()]).unwrap();
        reject_both(&mut repo, partial);
        let edited = review(&repo, &paths);
        fs::remove_file(root.join("tracked")).unwrap();
        reject_both(&mut repo, edited);
        assert_eq!(fs::read(root.join("loose")).unwrap(), b"keep");
        assert!(!root.join("tracked").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_new_branch_at_the_same_tip_or_a_new_tip_invalidates_the_selection() {
        let (root, mut repo) = temp_repo();
        initial_commit(&root);
        fs::write(root.join("loose"), "keep").unwrap();
        let selected = review(&repo, &["loose"]);
        run_git_stdout(&root, &["checkout", "-qb", "another"]).unwrap();
        reject_both(&mut repo, selected);
        let selected = review(&repo, &["loose"]);
        initial_commit(&root);
        reject_both(&mut repo, selected);
        assert_eq!(fs::read(root.join("loose")).unwrap(), b"keep");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn explicit_selections_support_unborn_detached_and_partially_staged_files() {
        let (root, mut repo) = temp_repo();
        fs::write(root.join("loose"), "temporary").unwrap();
        discard_reviewed(&repo, &review(&repo, &["loose"])).unwrap();
        assert!(!root.join("loose").exists());
        fs::write(root.join("file[1]"), "base").unwrap();
        stage_paths(&repo, &["file[1]".into()]).unwrap();
        initial_commit(&root);
        run_git_stdout(&root, &["checkout", "--detach", "--quiet", "HEAD"]).unwrap();
        fs::write(root.join("file[1]"), "index").unwrap();
        stage_paths(&repo, &["file[1]".into()]).unwrap();
        fs::write(root.join("file[1]"), "edited").unwrap();
        let expected = review(&repo, &["file[1]"]);
        fs::write(root.join("file1"), "keep").unwrap();
        discard_reviewed(&repo, &expected).unwrap();
        assert_eq!(fs::read(root.join("file[1]")).unwrap(), b"base");
        assert!(status_snapshot(&repo).unwrap().staged.is_empty());
        fs::write(root.join("new"), "stash").unwrap();
        let expected = review(&repo, &["new"]);
        StashScope::Selected { expected }
            .save(&mut repo, "one", true)
            .unwrap();
        assert!(!root.join("new").exists());
        assert_eq!(fs::read(root.join("file1")).unwrap(), b"keep");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_indexed_gitlinks_can_be_selected_as_directories() {
        let (root, repo) = temp_repo();
        let module = root.join("module");
        fs::create_dir(&module).unwrap();
        run_git_stdout(&module, &["init", "-q"]).unwrap();
        initial_commit(&module);
        let id = head_oid(&open_at(&module).unwrap()).unwrap();
        run_git_stdout(
            &root,
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                "160000",
                &id,
                "module",
            ],
        )
        .unwrap();
        initial_commit(&root);
        initial_commit(&module);
        let expected = review(&repo, &["module"]);
        let paths = expected.verify(&repo);
        fs::remove_dir_all(root).unwrap();
        assert_eq!(paths.unwrap(), ["module"]);
    }

    #[test]
    fn a_selected_stash_reads_the_same_camel_case_fields_as_status() {
        let (root, mut repo) = temp_repo();
        initial_commit(&root);
        let id = head_oid(&repo).unwrap();
        run_git_stdout(&root, &["checkout", "--detach", "--quiet", &id]).unwrap();
        fs::write(root.join("file"), "edit").unwrap();
        let scope: StashScope = serde_json::from_value(serde_json::json!({
            "kind": "selected",
            "expected": { "branch": null, "headId": id, "files": [
                { "unstaged": { "path": "file", "staged": false, "oldPath": null, "kind": "untracked" }, "staged": null }
            ] }
        })).unwrap();
        scope.save(&mut repo, "message", true).unwrap();
        assert!(!root.join("file").exists());
        assert!(serde_json::from_str::<StashScope>(r#"{"kind":"selected"}"#).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_empty_or_duplicate_selection_never_expands_to_a_full_stash() {
        let (root, mut repo) = temp_repo();
        initial_commit(&root);
        fs::write(root.join("keep"), "safe").unwrap();
        for paths in [&[][..], &["keep", "keep"]] {
            let expected = review(&repo, paths);
            reject_both(&mut repo, expected);
        }
        assert_eq!(fs::read(root.join("keep")).unwrap(), b"safe");
        let scope: StashScope = serde_json::from_str(r#"{"kind":"all"}"#).unwrap();
        scope.save(&mut repo, "all", true).unwrap();
        assert!(!root.join("keep").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
