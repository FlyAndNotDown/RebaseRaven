use super::*;

pub fn list_stashes(repo: &Repository) -> AppResult<Vec<StashInfo>> {
    let output = run_git(workdir(repo)?, &["stash", "list", "--format=%H%x1f%gs"])?;
    if !output.status.success() {
        return Err(git_output_error(output));
    }
    let mut stashes = Vec::new();
    for (index, line) in String::from_utf8_lossy(&output.stdout).lines().enumerate() {
        let Some((id, message)) = line.split_once('\u{1f}') else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        stashes.push(StashInfo {
            index,
            message: message.to_string(),
            id: id.to_string(),
        });
    }
    Ok(stashes)
}

fn top_stash(repo: &Repository) -> Option<String> {
    rev_parse(repo, "refs/stash")
}

/// Stashing goes through `git stash` so clean and smudge filters such as Git LFS
/// run on the way in and out. An empty `paths` stashes every change.
pub fn stash_save(
    repo: &mut Repository,
    message: &str,
    include_untracked: bool,
    paths: &[String],
) -> AppResult<()> {
    let specs = selected_repo_paths(paths)?;
    if !identity_configured(repo) {
        return Err(AppError::msg(
            "Set user.name and user.email in Settings before stashing",
        ));
    }
    let message = message.trim();
    let message = if message.is_empty() { "WIP" } else { message };
    let before = top_stash(repo);
    let mut args = vec!["stash", "push", "--message", message];
    if include_untracked {
        args.push("--include-untracked");
    }
    let root = workdir(repo)?;
    if specs.is_empty() {
        run_git_stdout(root, &args)?;
    } else {
        run_git_pathspecs(root, &args, &specs)?;
    }
    // `git stash push` exits cleanly when there is nothing to save.
    if top_stash(repo) == before {
        return Err(AppError::msg("No local changes to stash"));
    }
    Ok(())
}

/// Stash indexes shift whenever another stash is pushed or dropped, so callers
/// name a stash by its commit id and it is looked up right before use.
fn stash_index(repo: &mut Repository, id: &str) -> AppResult<usize> {
    let target = id.trim();
    list_stashes(repo)?
        .into_iter()
        .find(|stash| stash.id == target)
        .map(|stash| stash.index)
        .ok_or_else(|| AppError::msg("That stash no longer exists"))
}

fn run_stash(repo: &mut Repository, action: &str, id: &str) -> AppResult<()> {
    let index = stash_index(repo, id)?;
    let spec = format!("stash@{{{index}}}");
    run_git_stdout(workdir(repo)?, &["stash", action, &spec])?;
    Ok(())
}

pub fn stash_apply(repo: &mut Repository, id: &str) -> AppResult<()> {
    run_stash(repo, "apply", id)
}

pub fn stash_pop(repo: &mut Repository, id: &str) -> AppResult<()> {
    run_stash(repo, "pop", id)
}

pub fn stash_drop(repo: &mut Repository, id: &str) -> AppResult<()> {
    run_stash(repo, "drop", id)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashDetails {
    pub id: String,
    pub message: String,
    pub files: Vec<CommitFile>,
}

pub fn stash_details(repo: &Repository, oid: &str) -> AppResult<StashDetails> {
    let info = commit_info(repo, oid)?;
    let root = workdir(repo)?;
    let mut files = commit_files_from_git(root, &info.id)?;
    // Parent 0 is HEAD, parent 1 is the index, parent 2 is untracked files.
    if let Some(untracked) = info.parents.get(2) {
        merge_untracked(&mut files, commit_files_from_git(root, untracked)?);
    }
    files.sort_by_cached_key(|file| file.path.to_lowercase());
    Ok(StashDetails {
        id: info.id,
        message: info.summary.trim().to_string(),
        files,
    })
}

fn merge_untracked(files: &mut Vec<CommitFile>, untracked: Vec<CommitFile>) {
    if untracked.is_empty() {
        return;
    }
    // Mark new entries before moving them so the set can borrow both lists.
    let mut seen = HashSet::with_capacity(files.len() + untracked.len());
    seen.extend(files.iter().map(|file| file.path.as_str()));
    let keep: Vec<_> = untracked
        .iter()
        .map(|file| seen.insert(file.path.as_str()))
        .collect();
    files.reserve(untracked.len());
    for (mut file, keep) in untracked.into_iter().zip(keep) {
        if keep {
            file.kind.clear();
            file.kind.push_str("untracked");
            file.old_path = None;
            files.push(file);
        }
    }
}

pub(super) fn stash_file_diff(
    repo: &Repository,
    oid: &str,
    path: &str,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<FileDiff> {
    processes.active()?;
    let info = peel_commit(repo, oid)?;
    let tracked = commit_file_diff(repo.workdir(), &info.id, path, ignore_whitespace, processes)?;
    if tracked.binary || !tracked.lines.is_empty() {
        return Ok(tracked);
    }
    if let Some(untracked) = info.parents.get(2) {
        // Git stores the untracked files in a root commit. Let diff-tree
        // compare it to the empty tree for the repository's object format.
        let file_diff = commit_file_diff(
            repo.workdir(),
            untracked,
            path,
            ignore_whitespace,
            processes,
        )?;
        if file_diff.binary || !file_diff.lines.is_empty() {
            return Ok(file_diff);
        }
    }
    Ok(tracked)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> CommitFile {
        CommitFile {
            path: path.into(),
            old_path: Some("before".into()),
            kind: "renamed".into(),
            binary: true,
        }
    }

    #[test]
    fn merging_stash_files_keeps_tracked_metadata_and_exact_paths() {
        let mut tracked = vec![file("a")];
        merge_untracked(&mut tracked, vec![file("a"), file("A"), file("A")]);
        assert_eq!(tracked.len(), 2);
        assert_eq!(tracked[0].kind, "renamed");
        assert_eq!(tracked[0].old_path.as_deref(), Some("before"));
        assert_eq!(tracked[1].path, "A");
        assert_eq!(tracked[1].kind, "untracked");
        assert!(tracked[1].binary && tracked[1].old_path.is_none());
    }

    #[test]
    #[ignore = "measures merging large stash file lists"]
    fn bench_stash_paths() {
        let make_file = |n: usize| file(&format!("src/components/file-{n:05}.ts"));
        let mut tracked = (0..5_000).map(make_file).collect();
        let untracked = (4_900..9_900).map(make_file).collect();
        let start = std::time::Instant::now();
        merge_untracked(&mut tracked, untracked);
        eprintln!("Merged stash files in {:?}", start.elapsed());
        assert_eq!(tracked.len(), 9_900);
    }
}
