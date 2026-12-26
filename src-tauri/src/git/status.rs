use super::*;

pub fn repo_info(repo: &Repository) -> AppResult<RepoInfo> {
    read_repo_info(repo, None)
}

fn read_repo_info(repo: &Repository, catalog: Option<&refs::RefCatalog>) -> AppResult<RepoInfo> {
    let path = canonical_workdir(repo)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("repository")
        .to_string();

    // A snapshot already has the branch tips. Standalone queries (pull and
    // push) should not have to enumerate every ref to find the current one.
    let (head_id, current_branch, is_detached) = if let Some(refs) = catalog {
        let head = refs.head(repo);
        let (branch, detached) = refs.current_branch(repo, head.as_deref());
        (head, branch, detached)
    } else {
        let branch = symbolic_branch(repo);
        let head = head_oid(repo);
        let detached = branch.is_none() && head.is_some();
        (
            head,
            if detached {
                Some("HEAD".into())
            } else {
                branch
            },
            detached,
        )
    };
    let mut ahead = None;
    let mut behind = None;
    let mut upstream = None;
    if let Some(local) = head_id
        .as_deref()
        .filter(|_| !is_detached && current_branch.is_some())
    {
        let tracking = match catalog {
            Some(refs) => refs.upstream_oid(repo),
            None => rev_parse(repo, "@{upstream}"),
        };
        if let Some(tracking) = tracking {
            upstream = catalog
                .and_then(refs::RefCatalog::upstream_name)
                .or_else(|| upstream_name(repo));
            if let Some((a, b)) = ahead_behind(repo, catalog, local, &tracking) {
                ahead = Some(a);
                behind = Some(b);
            }
        }
    }

    Ok(RepoInfo {
        path: path.to_string_lossy().into_owned(),
        name,
        current_branch,
        head_id,
        is_detached,
        ahead,
        behind,
        upstream,
        rebase: rebase_progress(repo),
        operation: git_operation(repo),
    })
}

fn upstream_name(repo: &Repository) -> Option<String> {
    let output = run_git(
        repo.workdir(),
        &["rev-parse", "--abbrev-ref", "@{upstream}"],
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if name.is_empty() || name == "@{upstream}" {
        None
    } else {
        Some(name)
    }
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
    let info = read_repo_info(repo, Some(&refs))?;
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

pub(super) fn parse_porcelain(bytes: &[u8]) -> AppResult<StatusSnapshot> {
    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut rest = bytes;

    while !rest.is_empty() {
        if rest[0] == 0 {
            rest = &rest[1..];
            continue;
        }
        if rest.len() < 3 {
            break;
        }
        let x = rest[0] as char;
        let y = rest[1] as char;
        rest = &rest[3..];
        let (first, next) = split_z(rest);
        let first = String::from_utf8_lossy(first).into_owned();
        // With -z a rename is written as `XY new\0old\0`.
        let (path, old_path, next) = if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            let (second, next) = split_z(next);
            (
                first,
                Some(String::from_utf8_lossy(second).into_owned()),
                next,
            )
        } else {
            (first, None, next)
        };
        rest = next;

        if x == '?' || y == '?' {
            unstaged.push(FileStatus {
                path,
                old_path: None,
                kind: "untracked".to_string(),
                staged: false,
            });
            continue;
        }

        if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
            unstaged.push(FileStatus {
                path,
                old_path,
                kind: "conflicted".to_string(),
                staged: false,
            });
            continue;
        }

        if x != ' ' {
            staged.push(FileStatus {
                path: path.clone(),
                old_path: old_path.clone(),
                kind: kind_from_xy(x).to_string(),
                staged: true,
            });
        }
        if y != ' ' {
            unstaged.push(FileStatus {
                path,
                old_path,
                kind: kind_from_xy(y).to_string(),
                staged: false,
            });
        }
    }

    Ok(StatusSnapshot { staged, unstaged })
}

pub(super) fn split_z(bytes: &[u8]) -> (&[u8], &[u8]) {
    match bytes.iter().position(|&byte| byte == 0) {
        Some(index) => (&bytes[..index], &bytes[index + 1..]),
        None => (bytes, &[]),
    }
}

pub(super) fn kind_from_xy(code: char) -> &'static str {
    match code {
        'A' => "added",
        'D' => "deleted",
        'R' => "renamed",
        'C' => "copied",
        'T' => "typechange",
        'U' => "conflicted",
        _ => "modified",
    }
}

fn ahead_behind(
    repo: &Repository,
    catalog: Option<&refs::RefCatalog>,
    local: &str,
    upstream: &str,
) -> Option<(usize, usize)> {
    if local == upstream {
        return Some((0, 0));
    }
    // Identical tips can have different ancestry in shallow repositories
    // and in repositories with grafts or replacement objects.
    let cacheable = catalog.is_some_and(|refs| !refs.has_replacements)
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

pub(super) fn snapshot_mutex(root: &Path) -> Arc<Mutex<()>> {
    static GATES: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let gates = GATES.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = gates.lock().unwrap_or_else(|err| err.into_inner());
    map.entry(root.to_path_buf())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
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
