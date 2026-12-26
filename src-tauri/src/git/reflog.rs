use super::*;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReflogEntry {
    /// `HEAD@{n}`
    pub selector: String,
    pub id: String,
    pub short_id: String,
    /// What moved HEAD, e.g. `commit: Fix the build` or `checkout: moving from a to b`.
    pub message: String,
    /// Unix time of the HEAD movement, independent of the commit date.
    pub timestamp: i64,
    /// The subject of the commit HEAD moved to, when it still exists.
    pub summary: String,
}

/// The newest `limit` movements of HEAD.
pub fn head_reflog(repo: &Repository, limit: usize) -> AppResult<Vec<ReflogEntry>> {
    let count = limit.max(1).to_string();
    let output = run_git(
        workdir(repo)?,
        &[
            "-c",
            "i18n.logOutputEncoding=utf-8",
            "-c",
            "log.showSignature=false",
            "reflog",
            "show",
            "-n",
            &count,
            // %ct describes the destination commit. A dated reflog selector
            // is the time Git recorded the checkout, reset or other move.
            "--date=unix",
            "--format=%H%x00%gs%x00%gd%x00%s",
            "HEAD",
            "--",
        ],
    )?;
    if !output.status.success() {
        // Git rejects HEAD before the first commit. Check the ref rather than
        // matching a localized diagnostic or masking a failed log read.
        let head = run_git(
            workdir(repo)?,
            &["rev-parse", "--verify", "--quiet", "HEAD"],
        )?;
        if head.status.code() == Some(1) {
            return Ok(Vec::new());
        }
        return Err(git_output_error(output));
    }
    let mut entries = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let mut fields = line.split('\0');
        let Some(id) = fields.next().map(str::trim).filter(|id| !id.is_empty()) else {
            continue;
        };
        let message = fields.next().unwrap_or("").trim().to_string();
        let timestamp = fields
            .next()
            .and_then(|selector| selector.strip_suffix('}'))
            .and_then(|selector| selector.rsplit_once("@{"))
            .and_then(|(_, seconds)| seconds.parse().ok())
            .ok_or_else(|| AppError::msg("Git returned an invalid reflog date."))?;
        entries.push(ReflogEntry {
            selector: format!("HEAD@{{{}}}", entries.len()),
            id: id.to_string(),
            short_id: short_id(id),
            message,
            timestamp,
            summary: fields.next().unwrap_or_default().trim().to_owned(),
        });
    }
    Ok(entries)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoneCommit {
    pub snapshot: WorkspaceSnapshot,
    /// The undone commit's full message, to put back in the commit box.
    pub message: String,
}

/// A shallow boundary or replacement can hide the real parents from git log.
/// Only a root commit has an author immediately after its tree header.
fn ensure_initial_commit(root: &Path, head: &str) -> AppResult<()> {
    let mut child = spawn_git_stdout(root, &["--no-replace-objects", "cat-file", "commit", head])?;
    let mut stdout = child.stdout.take().expect("piped Git output");
    let mut header = Vec::new();
    // Enough for a SHA-256 tree header and the next field name.
    stdout.by_ref().take(96).read_to_end(&mut header)?;
    std::io::copy(&mut stdout, &mut std::io::sink())?;
    let mut lines = header.split(|byte| *byte == b'\n');
    let tree = lines
        .next()
        .and_then(|line| line.strip_prefix(b"tree "))
        .and_then(|id| std::str::from_utf8(id).ok());
    if !child.wait()?.success() || !tree.is_some_and(is_full_oid) {
        return Err(AppError::msg("Could not verify the initial commit."));
    }
    if !lines
        .next()
        .is_some_and(|line| line.starts_with(b"author "))
    {
        return Err(AppError::msg(
            "The parent commit is unavailable. Check the repository history before undoing.",
        ));
    }
    Ok(())
}

/// Moves the branch back one commit and keeps that commit's changes staged.
pub fn undo_last_commit(repo: &mut Repository) -> AppResult<UndoneCommit> {
    if git_operation(repo).is_some() {
        return Err(AppError::msg("Finish or abort the current operation first"));
    }
    let head = head_oid(repo).ok_or_else(|| AppError::msg("There is no commit to undo"))?;
    let (message, refname, parent) = {
        let branch = symbolic_branch(repo)
            .ok_or_else(|| AppError::msg("Undo needs a checked-out branch"))?;
        let commit = commit_info(repo, &head)?;
        (
            commit.message.trim().to_string(),
            format!("refs/heads/{branch}"),
            commit.parents.first().cloned(),
        )
    };
    let root = workdir_owned(repo)?;
    match parent {
        Some(parent) => {
            run_git_stdout(&root, &["reset", "--soft", &parent])?;
        }
        // The first commit: drop the branch and leave its files in the index.
        None => {
            ensure_initial_commit(&root, &head)?;
            run_git_stdout(&root, &["update-ref", "-d", &refname, &head])?;
        }
    }
    Ok(UndoneCommit {
        snapshot: snapshot(repo)?,
        message,
    })
}

/// Checks out a commit without a branch.
pub fn checkout_detached(repo: &Repository, spec: &str) -> AppResult<()> {
    let oid = peel_commit(repo, spec)?.id;
    run_git_stdout(workdir(repo)?, &["switch", "--quiet", "--detach", &oid])?;
    Ok(())
}
