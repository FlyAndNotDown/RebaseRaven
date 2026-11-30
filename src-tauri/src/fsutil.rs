use crate::error::{AppError, AppResult};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};

/// Writes through a sibling temp file and a rename, so a crash mid-write leaves
/// the previous file in place instead of a truncated one.
pub fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    temporary.write_all(contents)?;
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
    let root = folded_components(root);
    let path = folded_components(path);
    !root.is_empty() && path.len() >= root.len() && path[..root.len()] == root[..]
}

pub fn path_depth(root: &Path, path: &Path) -> Option<usize> {
    if !path_is_within(root, path) {
        return None;
    }
    Some(folded_components(path).len() - folded_components(root).len())
}

fn folded_components(path: &Path) -> Vec<String> {
    let text = strip_verbatim_prefix(&path.to_string_lossy());
    let path = PathBuf::from(text);
    let mut components = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(components.last(), Some(Component::Normal(_))) {
                    return Vec::new();
                }
                components.pop();
            }
            _ => components.push(component),
        }
    }
    components
        .into_iter()
        .filter_map(|component| match component {
            Component::CurDir | Component::ParentDir => None,
            Component::RootDir => Some(String::new()),
            Component::Prefix(prefix) => Some(fold(&prefix.as_os_str().to_string_lossy())),
            Component::Normal(part) => Some(fold(&part.to_string_lossy())),
        })
        .collect()
}

fn fold(text: &str) -> String {
    if cfg!(windows) {
        text.to_ascii_lowercase()
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::write_atomic;
    use std::fs;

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
