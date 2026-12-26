use super::*;
use crate::conflict_markers as markers;

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictView {
    pub path: String,
    pub binary: bool,
    pub text: String,
}

pub fn conflict_view(repo: &Repository, path: &str) -> AppResult<ConflictView> {
    let path = conflict_path(path)?;
    if let Some(abs) = text_file(repo, &path)? {
        if abs.is_file() {
            let bytes = fs::read(&abs)?;
            if bytes.contains(&0) {
                return Ok(ConflictView {
                    path,
                    binary: true,
                    text: String::new(),
                });
            }
            let text = String::from_utf8_lossy(&bytes).into_owned();
            if markers::has_start(&text) {
                return Ok(ConflictView {
                    path,
                    binary: false,
                    text,
                });
            }
        }
    } else {
        return Ok(ConflictView {
            path,
            binary: true,
            text: String::new(),
        });
    }
    let mut blobs = objects::BlobReader::new(repo.workdir());
    let ours = stage_text(&mut blobs, &path, 2);
    let theirs = stage_text(&mut blobs, &path, 3);
    if ours.is_none() && theirs.is_none() {
        return Ok(ConflictView {
            path,
            binary: true,
            text: String::new(),
        });
    }
    let ours = with_trailing_newline(ours.unwrap_or_default());
    let theirs = with_trailing_newline(theirs.unwrap_or_default());
    Ok(ConflictView {
        path,
        binary: false,
        text: format!("<<<<<<< Current\n{ours}=======\n{theirs}>>>>>>> Incoming\n"),
    })
}

pub(super) fn conflict_path(path: &str) -> AppResult<String> {
    if path.is_empty() || Path::new(path).has_root() || path.ends_with(std::path::is_separator) {
        return Err(AppError::msg("A file path is required"));
    }
    safe_repo_path(path)
}

// An index conflict can outlive the worktree entry. Do not read or replace
// another file through a link if the entry or an ancestor has been substituted.
fn text_file(repo: &Repository, path: &str) -> AppResult<Option<PathBuf>> {
    let mut file = repo.workdir().to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        file.push(part);
        let valid = match fs::symlink_metadata(&file) {
            Ok(metadata) if parts.peek().is_some() => metadata.is_dir(),
            Ok(metadata) => metadata.is_file(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
            Err(error) => return Err(error.into()),
        };
        if !valid {
            return Ok(None);
        }
    }
    Ok(Some(file))
}

fn no_text_conflict() -> AppError {
    AppError::msg("This conflict has no text markers. Choose current or incoming.")
}

/// A stash apply can leave conflicts without any merge or rebase in progress,
/// so the index entry decides whether a path can be resolved.
pub(super) fn ensure_conflicted(repo: &Repository, path: &str) -> AppResult<()> {
    let mut child = spawn_git_stdout(
        workdir(repo)?,
        &["--literal-pathspecs", "ls-files", "-u", "-z", "--", path],
    )?;
    let mut output = BufReader::new(child.stdout.take().expect("piped Git output"));
    let mut entry = Vec::new();
    let mut found = false;
    while read_git_field(&mut output, &mut entry)? {
        // Even literal pathspecs select descendants. Require every stage to
        // name the requested file, splitting only at the first tab.
        if entry.splitn(2, |byte| *byte == b'\t').nth(1) != Some(path.as_bytes()) {
            child.finish_preview();
            return Err(AppError::msg("This file has no conflict to resolve"));
        }
        found = true;
    }
    child.wait_checked("Could not check for conflicts")?;
    if found {
        return Ok(());
    }
    Err(AppError::msg("This file has no conflict to resolve"))
}

pub fn save_conflict(
    repo: &mut Repository,
    path: &str,
    text: &str,
) -> AppResult<WorkspaceSnapshot> {
    let path = conflict_path(path)?;
    ensure_conflicted(repo, &path)?;
    if markers::has_unresolved_markers(text) {
        return Err(AppError::msg("Conflict markers are still in the file"));
    }
    write_resolution(repo, &path, text)?;
    stage_resolution(repo, &path)
}

fn write_resolution(repo: &Repository, path: &str, text: &str) -> AppResult<()> {
    let file = text_file(repo, path)?.ok_or_else(no_text_conflict)?;
    let permissions = match fs::symlink_metadata(&file) {
        Ok(metadata) if metadata.is_file() && !metadata.permissions().readonly() => {
            Some(metadata.permissions())
        }
        Ok(_) => return Err(AppError::msg("Choose a writable, regular file.")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent)?;
            }
            None
        }
        Err(error) => return Err(error.into()),
    };
    crate::fsutil::write_atomic_with_permissions(&file, text.as_bytes(), permissions)?;
    Ok(())
}

fn stage_resolution(repo: &mut Repository, path: &str) -> AppResult<WorkspaceSnapshot> {
    run_git_stdout(repo.workdir(), &["--literal-pathspecs", "add", "--", path])?;
    snapshot(repo)
}

pub(super) fn with_trailing_newline(text: String) -> String {
    if text.is_empty() || text.ends_with('\n') {
        text
    } else {
        format!("{text}\n")
    }
}

fn stage_text(blobs: &mut objects::BlobReader<'_>, path: &str, stage: i32) -> Option<String> {
    let objects::Blob::Bytes(bytes) = blobs.read(&format!(":{stage}:{path}"), usize::MAX)? else {
        return None;
    };
    if bytes.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn resolve_conflict(
    repo: &mut Repository,
    path: &str,
    side: &str,
) -> AppResult<WorkspaceSnapshot> {
    let path = conflict_path(path)?;
    ensure_conflicted(repo, &path)?;
    match side.trim() {
        side @ ("ours" | "theirs") => {
            let flag = if side == "ours" { "--ours" } else { "--theirs" };
            run_git_stdout(
                repo.workdir(),
                &["--literal-pathspecs", "checkout", flag, "--", &path],
            )?;
        }
        "both" => {
            let file = text_file(repo, &path)?.ok_or_else(no_text_conflict)?;
            let text = fs::read_to_string(file).map_err(|_| no_text_conflict())?;
            let resolved = markers::take_both_sides(&text).ok_or_else(no_text_conflict)?;
            write_resolution(repo, &path, &resolved)?;
        }
        _ => return Err(AppError::msg("Choose a side: ours, theirs, or both")),
    }
    stage_resolution(repo, &path)
}
