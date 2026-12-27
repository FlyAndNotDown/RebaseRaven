use super::*;

fn read_repo_info(repo: &Repository, catalog: &refs::RefCatalog) -> AppResult<RepoInfo> {
    let path = workdir_owned(repo)?;
    let path = path.canonicalize().unwrap_or(path);
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("repository")
        .to_string();

    let head_id = catalog.head(repo);
    let (current_branch, is_detached) = catalog.current_branch(repo, head_id.as_deref());
    let mut ahead = None;
    let mut behind = None;
    let mut upstream = None;
    if let (Some(local), Some(tracking)) = (head_id.as_deref(), catalog.upstream_oid(repo)) {
        upstream = catalog.upstream_name();
        if let Some((a, b)) = ahead_behind(repo, catalog, local, &tracking) {
            ahead = Some(a);
            behind = Some(b);
        }
    }

    let rebase = rebase_progress(repo);
    let operation = operation_with_progress(repo, rebase.as_ref());
    Ok(RepoInfo {
        path: git_path_string(&path)?,
        name,
        current_branch,
        head_id,
        is_detached,
        ahead,
        behind,
        upstream,
        rebase,
        operation,
    })
}

pub fn status_snapshot(repo: &Repository) -> AppResult<StatusSnapshot> {
    status_from_git(workdir(repo)?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRefs {
    repo: RepoInfo,
    branches: BranchList,
}

pub fn workspace_refs(repo: &Repository) -> AppResult<WorkspaceRefs> {
    read_workspace_refs(repo, true)
}

fn read_workspace_refs(repo: &Repository, include_remote: bool) -> AppResult<WorkspaceRefs> {
    let refs = refs::RefCatalog::read(repo, include_remote)?;
    let info = read_repo_info(repo, &refs)?;
    let branches = refs.branch_list(info.current_branch.clone(), info.is_detached);
    Ok(WorkspaceRefs {
        repo: info,
        branches,
    })
}

pub(super) fn status_from_git(root: &Path) -> AppResult<StatusSnapshot> {
    let output = run_git(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=no",
        ],
    )?;
    if !output.status.success() {
        return Err(AppError::msg(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    parse_porcelain(&output.stdout)
}

pub(super) fn status_fields(bytes: &[u8]) -> AppResult<impl Iterator<Item = &[u8]>> {
    if !bytes.is_empty() && !bytes.ends_with(&[0]) {
        return Err(AppError::msg("Incomplete Git file status"));
    }
    Ok(bytes.split(|&byte| byte == 0))
}

// These names return to Git as literal action targets. A lossy conversion
// could redirect an action to a different file containing U+FFFD.
pub(super) fn status_path(field: Option<&[u8]>) -> AppResult<&str> {
    let path = field
        .filter(|path| !path.is_empty())
        .ok_or_else(|| AppError::msg("Missing path in Git file status"))?;
    std::str::from_utf8(path).map_err(|_| AppError::msg(INVALID_GIT_PATH))
}

pub(super) fn parse_porcelain(bytes: &[u8]) -> AppResult<StatusSnapshot> {
    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut fields = status_fields(bytes)?;
    while let Some(record) = fields.next() {
        if record.is_empty() {
            continue;
        }
        let &[x, y, b' ', ref name @ ..] = record else {
            return Err(AppError::msg("Invalid Git status record"));
        };
        let path = status_path(Some(name))?;
        // Porcelain -z puts the destination first. Only the side reporting a
        // rename or copy should display its source, even when both sides changed.
        let has_source = |code| matches!(code, b'R' | b'C');
        let source = if has_source(x) || has_source(y) {
            Some(status_path(fields.next())?)
        } else {
            None
        };
        let file = |code, staged| FileStatus {
            path: path.to_owned(),
            old_path: source.filter(|_| has_source(code)).map(str::to_owned),
            kind: kind_from_xy(code).to_owned(),
            staged,
        };
        match (x, y) {
            (b'!', b'!') => continue,
            (b'?', _) | (_, b'?') => unstaged.push(file(b'?', false)),
            (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => unstaged.push(file(b'U', false)),
            _ => {
                if x != b' ' {
                    staged.push(file(x, true));
                }
                if y != b' ' {
                    unstaged.push(file(y, false));
                }
            }
        }
    }
    Ok(StatusSnapshot { staged, unstaged })
}

pub(super) fn kind_from_xy(code: u8) -> &'static str {
    match code {
        b'?' => "untracked",
        b'A' => "added",
        b'D' => "deleted",
        b'R' => "renamed",
        b'C' => "copied",
        b'T' => "typechange",
        b'U' => "conflicted",
        _ => "modified",
    }
}

fn ahead_behind(
    repo: &Repository,
    catalog: &refs::RefCatalog,
    local: &str,
    upstream: &str,
) -> Option<(usize, usize)> {
    if local == upstream {
        return Some((0, 0));
    }
    // Identical tips can have different ancestry in shallow repositories
    // and in repositories with grafts or replacement objects.
    let cacheable = !catalog.has_replacements
        && ["GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_REPLACE_REF_BASE"]
            .iter()
            .all(|key| std::env::var_os(key).is_none())
        && ["shallow", "info/grafts"]
            .iter()
            .all(|path| matches!(repo.commondir().join(path).try_exists(), Ok(false)));
    if !cacheable {
        return count_commits(repo, local, upstream);
    }

    struct Entry {
        common: PathBuf,
        local: String,
        upstream: String,
        counts: (usize, usize),
    }
    static CACHE: OnceLock<Mutex<Vec<Entry>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(Vec::new()));
    let matches = |entry: &Entry| {
        entry.common == repo.commondir() && entry.local == local && entry.upstream == upstream
    };
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.iter().find(|entry| matches(entry)) {
            return Some(hit.counts);
        }
    }
    let counts = count_commits(repo, local, upstream)?;
    if let Ok(mut guard) = cache.lock() {
        guard.retain(|entry| !matches(entry));
        guard.push(Entry {
            common: repo.commondir().to_owned(),
            local: local.to_string(),
            upstream: upstream.to_string(),
            counts,
        });
        if guard.len() > 8 {
            let extra = guard.len() - 8;
            guard.drain(0..extra);
        }
    }
    Some(counts)
}

fn count_commits(repo: &Repository, local: &str, upstream: &str) -> Option<(usize, usize)> {
    // Use the same tips as the snapshot even if another process moves a ref.
    let range = format!("{local}...{upstream}");
    let output = run_git_stdout(
        repo.workdir(),
        &["rev-list", "--left-right", "--count", &range, "--"],
    )
    .ok()?;
    let mut parts = std::str::from_utf8(&output).ok()?.split_whitespace();
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

fn snapshot_mutex(root: &Path) -> Arc<Mutex<()>> {
    use std::sync::Weak;

    type Gates = HashMap<PathBuf, Weak<Mutex<()>>>;
    static GATES: OnceLock<Mutex<Gates>> = OnceLock::new();
    let gates = GATES.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = gates.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(gate) = map.get(root).and_then(Weak::upgrade) {
        return gate;
    }
    // Only concurrent readers need to share a gate. Forget inactive worktrees
    // when a new read starts, including paths that will never be opened again.
    map.retain(|_, gate| gate.strong_count() > 0);
    let gate = Arc::new(Mutex::new(()));
    map.insert(root.to_owned(), Arc::downgrade(&gate));
    gate
}

pub fn snapshot(repo: &mut Repository) -> AppResult<WorkspaceSnapshot> {
    snapshot_with_refs(repo, false)
}

pub fn snapshot_with_refs(
    repo: &mut Repository,
    include_remote: bool,
) -> AppResult<WorkspaceSnapshot> {
    let root = workdir(repo)?.to_path_buf();
    let gate = snapshot_mutex(&root);
    let waited = std::time::Instant::now();
    let _guard = gate.lock().unwrap_or_else(|err| err.into_inner());
    crate::diagnostics::record_slow_or_failed(
        crate::diagnostics::Code::GitSnapshotWait,
        waited,
        &Ok::<(), AppError>(()),
    );
    // At most three independent CLI reads at once per repository. Join all
    // lanes before releasing the snapshot gate, including on a failed read.
    let repo = &*repo;
    thread::scope(|scope| {
        let status = scope.spawn(|| status_from_git(&root));
        let extras =
            scope.spawn(|| -> AppResult<_> { Ok((list_remotes(repo)?, list_stashes(repo)?)) });
        let WorkspaceRefs {
            repo: info,
            branches,
        } = read_workspace_refs(repo, include_remote)?;
        let head_commit = info
            .head_id
            .as_deref()
            .and_then(|oid| summarize_oid(repo, oid).ok());
        let (remotes, stashes) = extras
            .join()
            .map_err(|_| AppError::msg("Could not read repository metadata"))??;
        let status = status
            .join()
            .map_err(|_| AppError::msg("Could not read status"))??;
        Ok(WorkspaceSnapshot {
            repo: info,
            status,
            branches,
            remotes,
            stashes,
            head_commit,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_gates_are_shared_only_while_the_worktree_has_readers() {
        let path = Path::new("example/worktree");
        let first = snapshot_mutex(path);
        let held = first.lock().unwrap();
        let waiting = snapshot_mutex(path);
        assert!(waiting.try_lock().is_err());
        assert!(snapshot_mutex(Path::new("example/other"))
            .try_lock()
            .is_ok());
        let previous = Arc::downgrade(&first);
        drop(held);
        drop(first);
        assert!(Arc::ptr_eq(&waiting, &snapshot_mutex(path)));
        drop(waiting);
        assert!(previous.upgrade().is_none());
        assert!(snapshot_mutex(path).try_lock().is_ok());
    }
}
