use super::*;
use crate::conflict_markers as markers;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictView {
    pub path: String,
    pub binary: bool,
    pub text: String,
    pub fingerprint: Option<String>,
}

impl ConflictView {
    fn non_text(path: String) -> Self {
        Self {
            path,
            binary: true,
            text: String::new(),
            fingerprint: None,
        }
    }
}

struct TextConflict {
    stages: ConflictStages,
    worktree: Option<String>,
    fingerprint: String,
}

// Both preview and save read the same bounded inputs. The synthesized preview
// alone cannot distinguish a missing file from a newly edited worktree copy.
fn read_text_conflict(repo: &Repository, path: &str) -> AppResult<Option<TextConflict>> {
    let Some(file) = text_file(repo, path)? else {
        return Ok(None);
    };
    let mut stages = ensure_conflicted(repo, path)?;
    if stages.non_regular || (stages.ours.is_none() && stages.theirs.is_none()) {
        return Ok(None);
    }
    let worktree = if file.try_exists()? {
        let Some(text) = worktree_text(&file)? else {
            return Ok(None);
        };
        Some(text)
    } else {
        None
    };
    (repo.workdir(), path, &worktree).hash(&mut stages.review);
    let fingerprint = format!("{:016x}", stages.review.finish());
    Ok(Some(TextConflict {
        stages,
        worktree,
        fingerprint,
    }))
}

pub fn conflict_view(repo: &Repository, path: &str) -> AppResult<ConflictView> {
    let path = conflict_path(path)?;
    let Some(TextConflict {
        stages,
        worktree,
        fingerprint,
    }) = read_text_conflict(repo, &path)?
    else {
        return Ok(ConflictView::non_text(path));
    };
    let text = if let Some(text) = worktree.filter(|text| markers::has_start(text)) {
        text
    } else {
        let mut blobs = objects::BlobReader::new(repo.workdir());
        let Some(ours) = stage_text(&mut blobs, stages.ours.as_deref()) else {
            return Ok(ConflictView::non_text(path));
        };
        let Some(theirs) = stage_text(&mut blobs, stages.theirs.as_deref()) else {
            return Ok(ConflictView::non_text(path));
        };
        format!("<<<<<<< Current\n{ours}=======\n{theirs}>>>>>>> Incoming\n")
    };
    Ok(ConflictView {
        path,
        binary: false,
        text,
        fingerprint: Some(fingerprint),
    })
}

// Saving lossy UTF-8 or a partial preview would overwrite real file contents.
fn editable_text(bytes: Vec<u8>) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn worktree_text(file: &Path) -> AppResult<Option<String>> {
    Ok(files::read_text_bytes(file)?.and_then(editable_text))
}

fn stage_text(blobs: &mut objects::BlobReader<'_>, oid: Option<&str>) -> Option<String> {
    // Only a truly absent stage indicates a deletion. Errors and non-text
    // objects must leave both sides available to native Git and merge tools.
    let Some(oid) = oid else {
        return Some(String::new());
    };
    let objects::Blob::Bytes(bytes) = blobs.read(oid, MAX_TEXT_BYTES as usize)? else {
        return None;
    };
    editable_text(bytes).map(with_trailing_newline)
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

#[derive(Default)]
pub(super) struct ConflictStages {
    ours: Option<String>,
    theirs: Option<String>,
    non_regular: bool,
    review: DefaultHasher,
}

impl ConflictStages {
    fn add(&mut self, header: &[u8]) -> AppResult<()> {
        let invalid = || AppError::msg("Could not read unmerged Git index entries.");
        let header = std::str::from_utf8(header).map_err(|_| invalid())?;
        let (mode, rest) = header.split_once(' ').ok_or_else(invalid)?;
        let (oid, stage) = rest.split_once(' ').ok_or_else(invalid)?;
        if !is_full_oid(oid) {
            return Err(invalid());
        }
        self.non_regular |= !matches!(mode, "100644" | "100755");
        // Include the base and modes as well as both side IDs.
        header.hash(&mut self.review);
        match stage {
            "1" => {}
            "2" => self.ours = Some(oid.to_owned()),
            "3" => self.theirs = Some(oid.to_owned()),
            _ => return Err(invalid()),
        }
        Ok(())
    }

    fn require_regular(&self) -> AppResult<()> {
        if self.non_regular {
            return Err(no_text_conflict());
        }
        Ok(())
    }
}

/// A stash apply can leave conflicts without any merge or rebase in progress,
/// so the index entry decides whether a path can be resolved.
pub(super) fn ensure_conflicted(repo: &Repository, path: &str) -> AppResult<ConflictStages> {
    let mut stages = ConflictStages::default();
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
        let mut fields = entry.splitn(2, |byte| *byte == b'\t');
        let header = fields.next().unwrap_or_default();
        if fields.next() != Some(path.as_bytes()) {
            child.finish_preview();
            return Err(AppError::msg("This file has no conflict to resolve"));
        }
        stages.add(header)?;
        found = true;
    }
    child.wait_checked("Could not check for conflicts")?;
    if found {
        return Ok(stages);
    }
    Err(AppError::msg("This file has no conflict to resolve"))
}

pub fn save_conflict(
    repo: &mut Repository,
    path: &str,
    text: &str,
    fingerprint: &str,
) -> AppResult<WorkspaceSnapshot> {
    let path = conflict_path(path)?;
    if markers::has_unresolved_markers(text) {
        return Err(AppError::msg("Conflict markers are still in the file"));
    }
    if !read_text_conflict(repo, &path)?.is_some_and(|source| source.fingerprint == fingerprint) {
        return Err(AppError::StaleReview(
            "The conflict changed. Copy your edits, then reopen the file.",
        ));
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

fn with_trailing_newline(mut text: String) -> String {
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text
}

pub fn resolve_conflict(
    repo: &mut Repository,
    path: &str,
    side: &str,
) -> AppResult<WorkspaceSnapshot> {
    let path = conflict_path(path)?;
    let stages = ensure_conflicted(repo, &path)?;
    match side.trim() {
        side @ ("ours" | "theirs") => {
            let flag = if side == "ours" { "--ours" } else { "--theirs" };
            run_git_stdout(
                repo.workdir(),
                &["--literal-pathspecs", "checkout", flag, "--", &path],
            )?;
        }
        "both" => {
            stages.require_regular()?;
            let file = text_file(repo, &path)?.ok_or_else(no_text_conflict)?;
            let text = worktree_text(&file)?.ok_or_else(no_text_conflict)?;
            let resolved = markers::take_both_sides(&text).ok_or_else(no_text_conflict)?;
            write_resolution(repo, &path, &resolved)?;
        }
        _ => return Err(AppError::msg("Choose a side: ours, theirs, or both")),
    }
    stage_resolution(repo, &path)
}
