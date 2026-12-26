//! Read and replace the repository's shared or worktree-specific Git config.
use super::*;
use crate::command_io::read_bounded_bytes;
use std::io::{ErrorKind, Write};

pub(super) const LIMIT: u64 = 4 * 1024 * 1024;
const TOO_LARGE: &str = "Repository configuration is too large to edit here.";

pub(super) fn read(path: &Path) -> AppResult<Vec<u8>> {
    let file = fs::File::open(path)?;
    if file.metadata()?.len() > LIMIT {
        return Err(AppError::msg(TOO_LARGE));
    }
    read_bounded_bytes(file, LIMIT)?.ok_or_else(|| AppError::msg(TOO_LARGE))
}

pub(super) fn read_optional(path: &Path) -> AppResult<Option<Vec<u8>>> {
    match read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(AppError::Io(error)) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(super) fn own_origin(repo: &Repository, origin: &str, target: &Path) -> bool {
    let Some(origin) = origin.strip_prefix("file:") else {
        return false;
    };
    let origin = repo.workdir().join(origin);
    match (origin.canonicalize(), target.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

struct ConfigLock(PathBuf);

impl ConfigLock {
    fn acquire(target: &Path) -> AppResult<Self> {
        let mut name = target.as_os_str().to_os_string();
        name.push(".lock");
        let path = PathBuf::from(name);
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| {
                AppError::msg(
                    "Repository configuration is locked. Finish the other Git operation and retry.",
                )
            })?;
        Ok(Self(path))
    }
}

impl Drop for ConfigLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Keep the lock while Git edits a sibling copy. Included files and command
/// overrides can still change, so check the caller's snapshot again at commit.
pub(super) fn edit(
    target: &Path,
    verify: impl Fn() -> AppResult<()>,
    update: impl FnOnce(&str) -> AppResult<()>,
) -> AppResult<()> {
    let _guard = ConfigLock::acquire(target)?;
    verify()?;
    let parent = target
        .parent()
        .ok_or_else(|| AppError::msg("Missing Git configuration directory."))?;
    let mut copy = tempfile::NamedTempFile::new_in(parent)?;
    if let Some(original) = read_optional(target)? {
        copy.write_all(&original)?;
    }
    let copy = copy.into_temp_path();
    let path = copy
        .to_str()
        .ok_or_else(|| AppError::msg("Repository configuration requires a UTF-8 path."))?;
    update(path)?;
    verify()?;
    {
        // Git may replace the temporary file while editing it.
        let edited = fs::OpenOptions::new().read(true).write(true).open(&copy)?;
        if edited.metadata()?.len() > LIMIT {
            return Err(AppError::msg(TOO_LARGE));
        }
        match fs::symlink_metadata(target) {
            Ok(meta) if !meta.is_file() || meta.permissions().readonly() => {
                return Err(AppError::msg(
                    "Edit repository settings in their source configuration file.",
                ));
            }
            Ok(meta) => edited.set_permissions(meta.permissions())?,
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        edited.sync_all()?;
    }
    copy.persist(target)
        .map_err(|error| AppError::Io(error.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_inputs_abort_the_edit_and_release_only_the_worktree_lock() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("config.worktree");
        let lock = folder.path().join("config.worktree.lock");
        let shared = folder.path().join("config.lock");
        let included = folder.path().join("included");
        fs::write(&target, "[include]\n path = included\n").unwrap();
        fs::write(&shared, "shared writer").unwrap();
        fs::write(&included, "original").unwrap();
        let result = edit(
            &target,
            || {
                assert!(lock.exists());
                if fs::read(&included)? != b"original" {
                    return Err(AppError::msg("changed"));
                }
                Ok(())
            },
            |copy| {
                fs::write(copy, "replacement")?;
                fs::write(&included, "concurrent edit")?;
                Ok(())
            },
        );
        assert_eq!(result.unwrap_err().to_string(), "changed");
        assert_eq!(fs::read(target).unwrap(), b"[include]\n path = included\n");
        assert_eq!(fs::read(shared).unwrap(), b"shared writer");
        assert_eq!(fs::read(included).unwrap(), b"concurrent edit");
        assert!(!lock.exists());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 3);
    }

    #[cfg(unix)]
    #[test]
    fn edits_keep_file_permissions_and_never_replace_a_read_only_config() {
        use std::os::unix::fs::PermissionsExt;

        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("config");
        fs::write(&path, "original").unwrap();
        let write = |value: &str| edit(&path, || Ok(()), |copy| Ok(fs::write(copy, value)?));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        write("updated").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        fs::set_permissions(&path, fs::Permissions::from_mode(0o440)).unwrap();
        assert!(write("unexpected").is_err());
        assert_eq!(fs::read(path).unwrap(), b"updated");
    }
}
