use super::*;
use crate::file_tools::{ExternalFiles, FILE_LIMIT, FILE_TOO_LARGE};

/// A historical editor action opens the displayed revision, including deleted and renamed files.
pub fn editor_file(
    repo: &Repository,
    source: &FileSource,
    files: &ExternalFiles,
) -> AppResult<PathBuf> {
    let (path, specs) = match source {
        FileSource::Workdir { path, .. } => {
            let relative = safe_repo_path(path)?;
            let full = ensure_inside_workdir(repo, &relative)?;
            if full.is_file() {
                return Ok(full);
            }
            (
                path,
                vec![format!(":0:{relative}"), format!("HEAD:{relative}")],
            )
        }
        FileSource::Commit {
            oid,
            path,
            old_path,
        } => {
            let path = safe_repo_path(path)?;
            let old = safe_repo_path(old_path.as_deref().unwrap_or(&path))?;
            let commit = peel_commit(repo, oid)?;
            let mut specs = vec![format!("{}:{path}", commit.id)];
            if let Some(parent) = commit.parents.first() {
                specs.push(format!("{parent}:{old}"));
            }
            return revision_editor_file(repo, &path, &specs, files);
        }
        FileSource::Compare {
            base,
            head,
            path,
            old_path,
        } => {
            let relative = safe_repo_path(path)?;
            let old = safe_repo_path(old_path.as_deref().unwrap_or(path))?;
            let (base, head) = repo::comparison_commits(repo, base, head)?;
            (
                path,
                vec![format!("{head}:{relative}"), format!("{base}:{old}")],
            )
        }
        FileSource::Stash { oid, path } => {
            let relative = safe_repo_path(path)?;
            let stash = peel_commit(repo, oid)?;
            let mut specs = vec![format!("{}:{relative}", stash.id)];
            if let Some(parent) = stash.parents.get(2) {
                specs.push(format!("{parent}:{relative}"));
            }
            if let Some(parent) = stash.parents.first() {
                specs.push(format!("{parent}:{relative}"));
            }
            (path, specs)
        }
    };
    revision_editor_file(repo, path, &specs, files)
}

fn revision_editor_file(
    repo: &Repository,
    path: &str,
    specs: &[String],
    files: &ExternalFiles,
) -> AppResult<PathBuf> {
    let mut blobs = objects::BlobReader::new(repo.workdir());
    for spec in specs {
        match blobs.read_checked(spec, FILE_LIMIT)? {
            Some(objects::Blob::Bytes(bytes)) => return files.revision(path, &bytes),
            Some(objects::Blob::Oversized(_)) => return Err(AppError::msg(FILE_TOO_LARGE)),
            None => continue,
        }
    }
    Err(AppError::msg("The selected file revision is unavailable."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_uses_fallbacks_only_for_missing_paths_and_keeps_the_selected_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        run_git_stdout(root, &["init", "-q"]).unwrap();
        fs::create_dir(root.join("folder")).unwrap();
        let bytes = b"binary\0contents\n";
        fs::write(root.join("folder/file name"), bytes).unwrap();
        run_git_stdout(root, &["add", "--", "folder/file name"]).unwrap();
        let tree = run_git_stdout(root, &["write-tree"]).unwrap();
        let tree = std::str::from_utf8(&tree).unwrap().trim();
        let repo = open_at(root).unwrap();
        let files = ExternalFiles::default();
        let original = format!("{tree}:folder/file name");
        let alternatives = [
            format!("{tree}:missing file"),
            format!("{tree}:missing\nname"),
            original.clone(),
        ];
        let path = revision_editor_file(&repo, "selected.bin", &alternatives, &files).unwrap();
        assert_eq!(fs::read(path).unwrap(), bytes);
        let non_file = [format!("{tree}:folder"), original];
        assert!(revision_editor_file(&repo, "selected.bin", &non_file, &files).is_err());
        assert!(revision_editor_file(&repo, "deleted.bin", &alternatives[..2], &files).is_err());
    }
}
