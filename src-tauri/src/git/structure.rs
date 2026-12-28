use super::*;

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: bool,
    pub lock_reason: Option<String>,
    pub prune_reason: Option<String>,
    pub missing: bool,
    pub fingerprint: String,
    /// Its folder is gone; `git worktree prune` would remove the entry.
    pub prunable: bool,
    /// The worktree this repository was opened from.
    pub current: bool,
    /// The repository's main working tree.
    pub main: bool,
}

pub(super) fn parse_worktree_list(bytes: &[u8]) -> AppResult<Vec<WorktreeInfo>> {
    let invalid = || AppError::msg("Incomplete Git worktree list");
    if !bytes.is_empty() && !bytes.ends_with(b"\0\0") {
        return Err(invalid());
    }
    let mut items = Vec::new();
    let mut current = None;
    for field in bytes.split(|&byte| byte == 0) {
        if field.is_empty() {
            if let Some(item) = current.take() {
                items.push(item);
            }
            continue;
        }
        if let Some(path) = field.strip_prefix(b"worktree ") {
            if current.is_some() || path.is_empty() {
                return Err(invalid());
            }
            // This value is sent back to Git for moves and removals. Lossy decoding
            // could make two distinct folders share the same action target.
            let path = std::str::from_utf8(path)
                .map_err(|_| AppError::msg("A Git worktree path is not valid UTF-8."))?;
            current = Some(WorktreeInfo {
                path: path.to_owned(),
                main: items.is_empty(),
                ..Default::default()
            });
            continue;
        }
        let item = current.as_mut().ok_or_else(invalid)?;
        let line = String::from_utf8_lossy(field);
        let (key, value) = line.split_once(' ').unwrap_or((&line, ""));
        match key {
            "HEAD" => item.head = Some(value.to_owned()),
            "branch" => {
                item.branch = Some(
                    value
                        .strip_prefix("refs/heads/")
                        .unwrap_or(value)
                        .to_owned(),
                )
            }
            "detached" => item.detached = true,
            "bare" => item.bare = true,
            "locked" => {
                item.locked = true;
                item.lock_reason = (!value.is_empty()).then(|| value.to_owned());
            }
            "prunable" => {
                item.prunable = true;
                item.prune_reason = (!value.is_empty()).then(|| value.to_owned());
            }
            _ => {}
        }
    }
    Ok(items)
}

pub(super) fn folder_key(path: &Path) -> impl Eq {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    #[cfg(windows)]
    {
        match resolved.to_str() {
            Some(path) => PathBuf::from(
                strip_verbatim_prefix(path)
                    .replace('\\', "/")
                    .to_lowercase(),
            ),
            None => resolved,
        }
    }
    #[cfg(not(windows))]
    resolved
}

pub(super) fn same_folder(left: impl AsRef<Path>, right: &Path) -> bool {
    folder_key(left.as_ref()) == folder_key(right)
}

pub fn list_worktrees(repo: &Repository) -> AppResult<Vec<WorktreeInfo>> {
    let root = repo.workdir();
    let stdout = run_git_stdout(root, &["worktree", "list", "--porcelain", "-z"])?;
    let mut items = parse_worktree_list(&stdout)?;
    let fingerprint = super::worktrees::catalog_fingerprint(repo, &stdout, &items)?;
    let current = folder_key(root);
    for item in &mut items {
        let path = Path::new(&item.path);
        item.missing = !path.is_dir();
        item.fingerprint = fingerprint.clone();
        item.current = folder_key(path) == current;
    }
    Ok(items)
}

/// Creates a worktree at `path`, checking out `branch`, or a new branch
/// `new_branch` started from `start` (HEAD when empty).
pub fn add_worktree(
    repo: &Repository,
    path: &str,
    branch: Option<&str>,
    new_branch: Option<&str>,
    start: Option<&str>,
) -> AppResult<String> {
    let _lock = super::worktrees::WorktreeLock::acquire(repo)?;
    if path.is_empty() {
        return Err(AppError::msg("Choose a folder for the worktree"));
    }
    let mut args = vec!["worktree", "add"];
    let new_branch = new_branch.map(str::trim).filter(|name| !name.is_empty());
    if let Some(name) = new_branch {
        args.extend(["-b", name]);
    }
    args.extend(["--", path]);
    match (
        new_branch,
        branch.map(str::trim).filter(|name| !name.is_empty()),
    ) {
        (None, Some(branch)) => args.push(branch),
        (Some(_), _) => {
            if let Some(start) = start.map(str::trim).filter(|start| !start.is_empty()) {
                args.push(start);
            }
        }
        (None, None) => return Err(AppError::msg("Choose a branch or name a new one")),
    }
    let created = workdir(repo)?.join(path);
    check_git_destination(&created)?;
    run_git_stdout(workdir(repo)?, &args)?;
    git_path_string(&created.canonicalize().unwrap_or(created))
}

pub fn remove_worktree(
    repo: &Repository,
    path: &str,
    force: bool,
    fingerprint: &str,
) -> AppResult<()> {
    let _lock = super::worktrees::WorktreeLock::acquire(repo)?;
    super::worktrees::validate_removal(repo, path, fingerprint)?;
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", path]);
    run_git_stdout(workdir(repo)?, &args)?;
    Ok(())
}

pub fn prune_worktrees(repo: &Repository) -> AppResult<()> {
    let _lock = super::worktrees::WorktreeLock::acquire(repo)?;
    run_git_stdout(workdir(repo)?, &["worktree", "prune"])?;
    Ok(())
}

#[cfg(test)]
mod structure_tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn folder_keys_resolve_aliases_without_collapsing_distinct_missing_paths() {
        use std::os::unix::{ffi::OsStringExt, fs::symlink};
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("Worktree");
        let alias = temp.path().join("Alias");
        fs::create_dir(&root).unwrap();
        symlink(&root, &alias).unwrap();
        assert!(folder_key(&root) == folder_key(&alias));
        let missing = root.join(std::ffi::OsString::from_vec(b"file-\xff".to_vec()));
        assert!(folder_key(&missing) != folder_key(&root.join("file-\u{fffd}")));
    }

    #[cfg(windows)]
    #[test]
    fn missing_worktree_paths_keep_windows_separator_and_case_equivalence() {
        let temp = tempfile::tempdir().unwrap();
        let missing = temp.path().join("Relocated Worktree");
        assert!(!missing.exists());
        let native = missing.to_string_lossy();
        let git = native.replace('\\', "/").to_uppercase();
        assert!(same_folder(&git, &missing));
        assert!(same_folder(&git, &PathBuf::from(format!(r"\\?\{native}"))));
        assert!(!same_folder(&git, &temp.path().join("Other Worktree")));
    }

    fn repository(path: &Path) -> Repository {
        fs::create_dir_all(path).unwrap();
        run_git_stdout(path, &["init", "-q"]).unwrap();
        run_git_stdout(path, &["config", "user.name", "Alice"]).unwrap();
        run_git_stdout(path, &["config", "user.email", "alice@example.com"]).unwrap();
        fs::write(path.join("file.txt"), "base\n").unwrap();
        run_git_stdout(path, &["add", "file.txt"]).unwrap();
        run_git_stdout(path, &["-c", "core.hooksPath=", "commit", "-qm", "base"]).unwrap();
        open_at(path).unwrap()
    }

    #[test]
    fn worktree_branch_names_keep_a_literal_refs_heads_prefix() {
        let temp = tempfile::tempdir().unwrap();
        let repo = repository(&temp.path().join("main"));
        let name = "refs/heads/topic";
        let created = add_worktree(&repo, "linked", None, Some(name), None).unwrap();
        let linked = open_at(Path::new(&created)).unwrap();
        assert_eq!(symbolic_branch(&linked).as_deref(), Some(name));
        let trees = list_worktrees(&repo).unwrap();
        assert_eq!(trees[1].branch.as_deref(), Some(name));
    }

    #[test]
    fn relative_worktrees_return_the_absolute_repo_relative_destination() {
        let temp = tempfile::tempdir().unwrap();
        let repo = repository(&temp.path().join("main"));
        let created =
            add_worktree(&repo, "nested/worktree space", None, Some("side"), None).unwrap();
        let expected = repo
            .workdir()
            .join("nested/worktree space")
            .canonicalize()
            .unwrap();
        assert!(Path::new(&created).is_absolute());
        assert!(same_folder(&created, &expected));
        let trees = list_worktrees(&repo).unwrap();
        // Git and the native filesystem may use different Windows separators.
        assert!(
            trees
                .iter()
                .any(|tree| same_folder(&tree.path, Path::new(&created))
                    && tree.branch.as_deref() == Some("side")
                    && !tree.current
                    && !tree.main),
            "created={created:?}, trees={trees:#?}"
        );
        assert!(trees.iter().any(|tree| tree.main && tree.current));
        let linked = open_at(Path::new(&created)).unwrap();
        let linked_trees = list_worktrees(&linked).unwrap();
        assert!(
            linked_trees.iter().any(|tree| tree.current
                && !tree.main
                && tree.branch.as_deref() == Some("side")
                && same_folder(&tree.path, Path::new(&created))),
            "created={created:?}, linked_trees={linked_trees:#?}"
        );
        assert!(linked_trees
            .iter()
            .any(|tree| tree.main && !tree.current && same_folder(&tree.path, repo.workdir())));
        drop(linked);
        fs::write(Path::new(&created).join("file.txt"), "dirty\n").unwrap();
        let tree = &trees[1];
        assert!(remove_worktree(&repo, &tree.path, false, &tree.fingerprint).is_err());
        assert!(Path::new(&created).join("file.txt").is_file());
        remove_worktree(&repo, &tree.path, true, &tree.fingerprint).unwrap();
        assert!(!Path::new(&created).exists());
        assert!(ref_exists(&repo, "refs/heads/side"));
        assert_eq!(list_worktrees(&repo).unwrap().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn worktree_paths_keep_newlines_backslashes_and_trailing_spaces() {
        let temp = tempfile::tempdir().unwrap();
        let repo = repository(&temp.path().join("main"));
        for (index, name) in [
            " worktree\nwith\\literal ",
            "trailing-newline\n",
            "trailing-carriage-return\r",
        ]
        .into_iter()
        .enumerate()
        {
            let path = temp.path().join(name);
            let branch = format!("side-{index}");
            let created =
                add_worktree(&repo, path.to_str().unwrap(), None, Some(&branch), None).unwrap();
            assert_eq!(Path::new(&created), path.canonicalize().unwrap());
            let trees = list_worktrees(&repo).unwrap();
            assert_eq!(trees.len(), 2);
            assert_eq!(trees[1].path, created);
            let linked = open_at(Path::new(&created)).unwrap();
            assert!(list_worktrees(&linked).unwrap()[1].current);
            drop(linked);
            remove_worktree(&repo, &trees[1].path, false, &trees[1].fingerprint).unwrap();
            assert!(!path.exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn submodules_keep_literal_paths_with_explicit_config_names() {
        let temp = tempfile::tempdir().unwrap();
        let source_path = temp.path().join("source");
        let _source = repository(&source_path);
        let repo = repository(&temp.path().join("main"));
        let path = "libs/space \\and\nnewline";
        run_git_stdout(
            repo.workdir(),
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--name",
                "portable-module",
                source_path.to_str().unwrap(),
                path,
            ],
        )
        .unwrap();
        let modules = list_submodules(&repo).unwrap();
        assert_eq!(modules.len(), 1);
        assert_eq!(modules[0].path, path);
        assert_eq!(modules[0].state, "clean");
        assert_eq!(modules[0].url.as_deref(), source_path.to_str());
        assert!(open_at(&repo.workdir().join(&modules[0].path)).is_ok());
        run_git_stdout(repo.workdir(), &["submodule", "deinit", "-f", "--", path]).unwrap();
        let modules = list_submodules(&repo).unwrap();
        assert_eq!(modules[0].path, path);
        assert_eq!(modules[0].state, "uninitialized");
    }
}
