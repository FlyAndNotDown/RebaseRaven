use crate::error::{AppError, AppResult};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

/// Callers resolve permitted links before opening a preview. A save or rename
/// can replace the final entry between path validation and the actual read.
fn open_regular(path: &Path) -> io::Result<(std::fs::File, u64)> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Opening a named pipe for reading normally waits for a writer.
        options.custom_flags(nix::libc::O_NONBLOCK | nix::libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a regular file.",
        ));
    }
    Ok((file, metadata.len()))
}

/// Return None for oversized files. Check the open handle before allocating
/// and enforce the limit again while reading in case a writer appends data.
pub(crate) fn read_regular_file(path: &Path, limit: usize) -> io::Result<Option<Vec<u8>>> {
    let (file, size) = open_regular(path)?;
    if size > limit as u64 {
        return Ok(None);
    }
    let (bytes, truncated) = read_prefix(file, size, limit)?;
    Ok((!truncated).then_some(bytes))
}

pub(crate) fn read_regular_prefix(path: &Path, limit: usize) -> io::Result<(Vec<u8>, bool)> {
    let (file, size) = open_regular(path)?;
    read_prefix(file, size, limit)
}

fn read_prefix(file: std::fs::File, size: u64, limit: usize) -> io::Result<(Vec<u8>, bool)> {
    let read_limit = (limit as u64).saturating_add(1);
    let mut bytes = Vec::with_capacity(size.min(read_limit) as usize);
    file.take(read_limit).read_to_end(&mut bytes)?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    Ok((bytes, truncated))
}

/// Writes through a sibling temp file and a rename, so a crash mid-write leaves
/// the previous file in place instead of a truncated one.
pub fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    write_atomic_with_permissions(path, contents, None)
}

pub(crate) fn write_atomic_with_permissions(
    path: &Path,
    contents: &[u8],
    permissions: Option<std::fs::Permissions>,
) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    temporary.write_all(contents)?;
    if let Some(permissions) = permissions {
        temporary.as_file().set_permissions(permissions)?;
    }
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

pub fn strip_verbatim_prefix(path: &str) -> String {
    if !cfg!(windows) {
        return path.to_string();
    }
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

pub(crate) fn existing_dir(path: &str) -> AppResult<PathBuf> {
    let path = strip_verbatim_prefix(path);
    let start = PathBuf::from(&path);
    if !start.exists() {
        return Err(AppError::msg(format!("Folder not found: {path}")));
    }
    if start.is_file() {
        Ok(start.parent().unwrap_or(&start).to_path_buf())
    } else {
        Ok(start)
    }
}

pub fn path_is_within(root: &Path, path: &Path) -> bool {
    path_depth(root, path).is_some()
}

pub fn path_depth(root: &Path, path: &Path) -> Option<usize> {
    #[cfg(windows)]
    let (root, path) = (fold_windows_path(root)?, fold_windows_path(path)?);
    let root = normalized_components(root.components())?;
    if root.is_empty() {
        return None;
    }
    let path = normalized_components(path.components())?;
    path.strip_prefix(root.as_slice()).map(<[_]>::len)
}

#[cfg(windows)]
fn fold_windows_path(path: &Path) -> Option<PathBuf> {
    let mut text = strip_verbatim_prefix(path.to_str()?);
    text.make_ascii_lowercase();
    Some(text.into())
}

// Keep native components: lossy UTF-8 conversion can make different names equal.
fn normalized_components(parts: std::path::Components<'_>) -> Option<Vec<Component<'_>>> {
    let mut components = Vec::new();
    for component in parts {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(components.pop(), Some(Component::Normal(_))) {
                    return None;
                }
            }
            _ => components.push(component),
        }
    }
    Some(components)
}

#[cfg(test)]
mod tests {
    use super::{path_depth, path_is_within, read_regular_file, read_regular_prefix, write_atomic};
    use std::fs;
    use std::path::Path;

    #[test]
    fn path_depth_normalizes_both_sides_and_rejects_invalid_roots() {
        let root = Path::new("/work/temp/../client");
        assert_eq!(path_depth(root, Path::new("/work/client/.")), Some(0));
        assert_eq!(
            path_depth(root, Path::new("/work/client/a/../b/c")),
            Some(2)
        );
        assert!(!path_is_within(Path::new(""), Path::new("file")));
        assert!(!path_is_within(Path::new("dir/.."), Path::new("file")));
        assert!(!path_is_within(
            Path::new("/../work"),
            Path::new("/work/file")
        ));
        assert!(!path_is_within(Path::new("/"), Path::new("/../work")));
        assert!(!path_is_within(Path::new("work"), Path::new("/work/file")));
    }

    #[cfg(unix)]
    #[test]
    fn distinct_non_utf8_directories_do_not_share_a_root() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let root = Path::new(OsStr::from_bytes(b"/work/\xff"));
        let other = Path::new(OsStr::from_bytes(b"/work/\xfe/file"));
        assert!(!path_is_within(root, other));
        assert!(!path_is_within(root, Path::new("/work/\u{fffd}/file")));
        assert_eq!(path_depth(root, &root.join("file")), Some(1));
    }

    #[cfg(windows)]
    #[test]
    fn path_depth_strips_verbatim_prefixes_and_folds_case() {
        assert_eq!(
            path_depth(Path::new(r"\\?\C:\Work"), Path::new(r"c:\work\repo")),
            Some(1)
        );
        assert_eq!(
            path_depth(
                Path::new(r"\\HOST\share"),
                Path::new(r"\\?\UNC\host\Share\dir")
            ),
            Some(1)
        );
    }

    #[test]
    fn regular_prefix_distinguishes_empty_exact_and_truncated_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        fs::write(&path, []).unwrap();
        assert_eq!(read_regular_prefix(&path, 0).unwrap(), (vec![], false));
        assert_eq!(read_regular_file(&path, 0).unwrap(), Some(vec![]));
        fs::write(&path, b"note").unwrap();
        assert_eq!(read_regular_file(&path, 4).unwrap(), Some(b"note".to_vec()));
        assert_eq!(
            read_regular_prefix(&path, 4).unwrap(),
            (b"note".to_vec(), false)
        );
        fs::write(&path, b"notes").unwrap();
        assert_eq!(read_regular_file(&path, 4).unwrap(), None);
        assert_eq!(
            read_regular_prefix(&path, 4).unwrap(),
            (b"note".to_vec(), true)
        );
        assert_eq!(read_regular_prefix(&path, 0).unwrap(), (vec![], true));
        assert!(read_regular_prefix(dir.path(), 10).is_err());
        assert!(read_regular_file(dir.path(), 10).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn regular_prefix_rejects_replacement_links_and_pipes_without_a_writer() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        let target = dir.path().join("other.txt");
        fs::write(&target, "other").unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(read_regular_prefix(&path, 10).is_err());
        assert!(read_regular_file(&path, 10).is_err());
        fs::remove_file(&path).unwrap();
        assert!(std::process::Command::new("mkfifo")
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let (send, receive) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = send.send(read_regular_prefix(&path, 10));
        });
        let result = receive
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("reading a preview must not wait for a writer");
        assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
    }

    #[test]
    fn replaces_the_file_and_leaves_no_temp_behind() {
        let dir = std::env::temp_dir().join(format!("rebaseraven-fsutil-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("prefs.json");
        write_atomic(&path, b"{\"a\":1}").unwrap();
        write_atomic(&path, b"{\"a\":2}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"a\":2}");
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 1, "{names:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn preserves_the_original_when_replacement_is_blocked() {
        use std::fs::OpenOptions;
        use std::os::windows::fs::OpenOptionsExt;

        let dir =
            std::env::temp_dir().join(format!("rebaseraven-fsutil-locked-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("prefs.json");
        fs::write(&path, b"original").unwrap();
        // Permit reads and writes, but block replacing the file's directory entry.
        let reader = OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(&path)
            .unwrap();

        let result = write_atomic(&path, b"updated");
        let contents = fs::read(&path).unwrap();
        let entries = fs::read_dir(&dir).unwrap().count();
        drop(reader);
        fs::remove_dir_all(&dir).unwrap();

        assert!(result.is_err());
        assert_eq!(contents, b"original");
        assert_eq!(entries, 1);
    }
}
