use super::*;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

pub fn list_stashes(repo: &Repository) -> AppResult<Vec<StashInfo>> {
    let output = run_git(
        workdir(repo)?,
        &[
            "stash",
            "list",
            "-z",
            "--no-show-signature",
            "--date=unix",
            "--format=%H%x1f%gd%x1f%gs",
        ],
    )?;
    if !output.status.success() {
        return Err(git_output_error(output));
    }
    parse_stashes(&output.stdout)
}

fn parse_stashes(output: &[u8]) -> AppResult<Vec<StashInfo>> {
    if output.is_empty() {
        return Ok(Vec::new());
    }
    let invalid = || AppError::msg("Git returned an incomplete stash list");
    let records = output
        .strip_suffix(&[0])
        .ok_or_else(invalid)?
        .split(|&byte| byte == 0);
    // A commit can be stored more than once. %gd with --date=unix uses the
    // reflog time, which survives unrelated pushes and drops. For otherwise
    // identical records, invalidate old targets when their count changes.
    let mut occurrences = HashMap::new();
    for record in records.clone() {
        occurrences.entry(record).or_insert((0usize, 0usize)).0 += 1;
    }
    records
        .enumerate()
        .map(|(index, record)| {
            let mut fields = record.splitn(3, |&byte| byte == 0x1f);
            let id = fields
                .next()
                .and_then(|id| std::str::from_utf8(id).ok())
                .filter(|id| is_full_oid(id))
                .ok_or_else(invalid)?;
            fields
                .next()
                .filter(|time| !time.is_empty())
                .ok_or_else(invalid)?;
            let message = fields.next().ok_or_else(invalid)?;
            let (total, position) = occurrences.get_mut(record).ok_or_else(invalid)?;
            *position += 1;
            let mut identity = DefaultHasher::new();
            (record, *total, *position).hash(&mut identity);
            Ok(StashInfo {
                entry_id: format!("{id}:{:016x}", identity.finish()),
                id: id.to_string(),
                index,
                message: String::from_utf8_lossy(message).into_owned(),
            })
        })
        .collect()
}

fn top_stash(repo: &Repository) -> Option<String> {
    rev_parse(repo, "refs/stash")
}

// A missing or empty selection must never be interpreted as "stash everything".
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StashScope {
    All,
    Selected { expected: ReviewedChanges },
}

impl StashScope {
    pub fn save(
        &self,
        repo: &mut Repository,
        message: &str,
        include_untracked: bool,
    ) -> AppResult<()> {
        let paths = match self {
            Self::All => Vec::new(),
            Self::Selected { expected } => expected.verify(repo)?,
        };
        stash_save(repo, message, include_untracked, &paths)
    }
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
/// identify a reflog entry and it is looked up right before use.
fn stash_index(repo: &Repository, entry_id: &str) -> AppResult<usize> {
    list_stashes(repo)?
        .into_iter()
        .find(|stash| stash.entry_id == entry_id)
        .map(|stash| stash.index)
        .ok_or_else(|| AppError::msg("That stash no longer exists"))
}

fn run_stash(repo: &mut Repository, action: &str, entry_id: &str) -> AppResult<()> {
    let index = stash_index(repo, entry_id)?;
    let spec = format!("stash@{{{index}}}");
    run_git_stdout(workdir(repo)?, &["stash", action, &spec])?;
    Ok(())
}

pub fn stash_apply(repo: &mut Repository, entry_id: &str) -> AppResult<()> {
    run_stash(repo, "apply", entry_id)
}

pub fn stash_pop(repo: &mut Repository, entry_id: &str) -> AppResult<()> {
    run_stash(repo, "pop", entry_id)
}

pub fn stash_drop(repo: &mut Repository, entry_id: &str) -> AppResult<()> {
    run_stash(repo, "drop", entry_id)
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

    #[test]
    fn identical_stash_entries_have_distinct_targets_that_expire_when_a_copy_disappears() {
        let record = format!(
            "{}\x1fstash@{{42}}\x1fsubject\x1fwith separator\0",
            "a".repeat(40)
        );
        let copies = parse_stashes(record.repeat(2).as_bytes()).unwrap();
        assert_eq!(copies[0].message, "subject\x1fwith separator");
        assert_ne!(copies[0].entry_id, copies[1].entry_id);
        let remaining = parse_stashes(record.as_bytes()).unwrap();
        assert!(copies
            .iter()
            .all(|item| item.entry_id != remaining[0].entry_id));
        let later = parse_stashes(record.replace("{42}", "{43}").as_bytes()).unwrap();
        assert_ne!(remaining[0].entry_id, later[0].entry_id);
    }

    #[test]
    fn incomplete_stash_records_cannot_shift_later_targets() {
        let valid = format!("{}\x1fstash@{{1}}\x1f\0", "a".repeat(64));
        assert!(parse_stashes(valid.as_bytes()).unwrap()[0]
            .message
            .is_empty());
        assert!(parse_stashes(valid.trim_end_matches('\0').as_bytes()).is_err());
        for invalid in [
            "bad\0",
            "\x1fstash@{2}\x1fsubject\0",
            "abc\x1fstash@{3}\x1fsubject\0",
        ] {
            assert!(parse_stashes(format!("{invalid}{valid}").as_bytes()).is_err());
        }
    }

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
