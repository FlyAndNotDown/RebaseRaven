//! Discover workspace settings and edit only the connection fields we own.
use super::cli::P4Env;
use super::parse::{config_entry, parse_p4config};
use crate::error::{AppError, AppResult};
use crate::fsutil::read_regular_prefix;
use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

const LIMIT: usize = 65_536;
const TOO_LARGE: &str = "Perforce configuration is too large to edit here.";
const CHANGED: &str = "Perforce configuration changed. Review the workspace before retrying.";

pub(super) struct ConfigFile {
    pub(super) directory: PathBuf,
    pub(super) filename: String,
    pub(super) values: BTreeMap<String, String>,
}

pub(super) fn find_config(start: &Path) -> Option<ConfigFile> {
    let names = config_names();
    for dir in start.ancestors() {
        for name in &names {
            let file = dir.join(name);
            if let Some(values) = read_config(&file) {
                return Some(ConfigFile {
                    directory: dir.to_path_buf(),
                    filename: name.clone(),
                    values,
                });
            }
        }
    }
    None
}

fn config_names() -> Vec<String> {
    let mut names = Vec::new();
    if let Ok(name) = std::env::var("P4CONFIG") {
        let name = name.trim();
        if !name.contains('\\') && Path::new(name).file_name() == Some(name.as_ref()) {
            names.push(name.to_string());
        }
    }
    for fallback in [".p4config", "p4config.txt", ".p4config.txt"] {
        if !names.iter().any(|name| name.eq_ignore_ascii_case(fallback)) {
            names.push(fallback.to_string());
        }
    }
    names
}

fn read_text(path: &Path) -> AppResult<String> {
    let (bytes, truncated) = read_regular_prefix(path, LIMIT)?;
    if truncated {
        return Err(AppError::msg(TOO_LARGE));
    }
    String::from_utf8(bytes)
        .map_err(|_| AppError::msg("Perforce configuration must be UTF-8 to edit here."))
}

pub(super) fn read_config(path: &Path) -> Option<BTreeMap<String, String>> {
    // Shared configurations are readable via links, but never edited through them.
    let text = if fs::symlink_metadata(path).ok()?.is_symlink() {
        read_text(&path.canonicalize().ok()?).ok()?
    } else {
        read_text(path).ok()?
    };
    Some(parse_p4config(text.trim_start_matches('\u{feff}')))
}

#[derive(PartialEq)]
struct Original {
    text: String,
    permissions: fs::Permissions,
}

fn edit_target(root: &Path) -> AppResult<(PathBuf, Option<Original>)> {
    let names = config_names();
    for name in &names {
        let path = root.join(name);
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
            Ok(meta) if !meta.is_file() => {
                return Err(AppError::msg(
                    "Edit the Perforce configuration at its source.",
                ));
            }
            Ok(meta) => {
                let original = Original {
                    text: read_text(&path)?,
                    permissions: meta.permissions(),
                };
                return Ok((path, Some(original)));
            }
        }
    }
    Ok((root.join(&names[0]), None))
}

fn updated_text(original: &str, env: &P4Env) -> AppResult<String> {
    let mut settings = [
        ("P4PORT", Some(env.port.as_str())),
        ("P4USER", Some(env.user.as_str())),
        ("P4CLIENT", Some(env.client.as_str())),
        (
            "P4CHARSET",
            (!env.charset.is_empty()).then_some(env.charset.as_str()),
        ),
    ];
    if settings
        .iter()
        .filter_map(|(_, value)| *value)
        .any(|value| value.contains(['\n', '\r', '\0']))
    {
        return Err(AppError::msg(
            "Perforce connection settings must be single lines.",
        ));
    }
    let mut text = String::with_capacity(original.len());
    let body = original.trim_start_matches('\u{feff}');
    text.push_str(&original[..original.len() - body.len()]);
    let newline = if body.contains("\r\n") { "\r\n" } else { "\n" };
    // Consume each setting once. Later duplicate assignments would override it.
    for line in body.split_inclusive('\n') {
        let change = config_entry(line).and_then(|(name, old)| {
            settings
                .iter_mut()
                .find(|(key, _)| name.eq_ignore_ascii_case(key))
                .map(|(key, value)| (*key, value.take(), old))
        });
        match change {
            Some((_, None, _)) => continue,
            Some((key, Some(value), old)) if value != old => {
                text.push_str(&format!("{key}={value}{newline}"));
            }
            _ => text.push_str(line),
        }
    }
    for (key, value) in settings {
        let Some(value) = value else { continue };
        if !text.is_empty() && !text.ends_with(['\n', '\u{feff}']) {
            text.push_str(newline);
        }
        text.push_str(&format!("{key}={value}{newline}"));
    }
    if text.len() > LIMIT {
        return Err(AppError::msg(TOO_LARGE));
    }
    Ok(text)
}

/// Stage a sibling file before submitting a client spec. Dropping an
/// uncommitted update leaves the original configuration untouched.
pub(super) struct ConfigUpdate {
    path: PathBuf,
    original: Option<Original>,
    copy: Option<tempfile::NamedTempFile>,
}

impl ConfigUpdate {
    pub(super) fn prepare(root: &Path, env: &P4Env) -> AppResult<Self> {
        let (path, original) = edit_target(root)?;
        let before = original
            .as_ref()
            .map(|value| value.text.as_str())
            .unwrap_or_default();
        let text = updated_text(before, env)?;
        let copy = if before == text {
            None
        } else {
            let mut file = tempfile::NamedTempFile::new_in(root)?;
            file.write_all(text.as_bytes())?;
            if let Some(original) = &original {
                if original.permissions.readonly() {
                    return Err(AppError::msg("The Perforce configuration is read-only."));
                }
                file.as_file()
                    .set_permissions(original.permissions.clone())?;
            }
            file.as_file().sync_all()?;
            Some(file)
        };
        Ok(Self {
            path,
            original,
            copy,
        })
    }

    pub(super) fn commit(self) -> AppResult<()> {
        let root = self.path.parent().ok_or_else(|| AppError::msg(CHANGED))?;
        let (target, current) = edit_target(root)?;
        if target != self.path || current != self.original {
            return Err(AppError::msg(CHANGED));
        }
        if let Some(file) = self.copy {
            if current.is_some() {
                file.persist(target)
            } else {
                file.persist_noclobber(target)
            }
            .map_err(|error| error.error)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(root: &Path) -> P4Env {
        P4Env {
            cwd: root.to_path_buf(),
            port: "perforce.example.invalid:1666".into(),
            user: "example".into(),
            client: "demo".into(),
            charset: String::new(),
        }
    }

    #[test]
    fn keeps_comments_encoding_and_non_connection_fields() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(".p4config");
        let original = "\u{feff}# Team settings\r\n\r\nP4IGNORE = .ignore\r\n\
                    p4client = obsolete\r\nP4CHARSET=utf8\r\nP4CLIENT=other\r\n\
                    # Keep this line\r\nOTHER=left=right\r\n";
        fs::write(&path, original).unwrap();
        let env = connection(root.path());
        ConfigUpdate::prepare(root.path(), &env)
            .and_then(ConfigUpdate::commit)
            .unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("\u{feff}# Team settings\r\n\r\nP4IGNORE = .ignore\r\n"));
        assert!(text.contains("# Keep this line\r\nOTHER=left=right\r\n"));
        assert!(!text.replace("\r\n", "").contains('\n'));
        assert!(!text.contains("obsolete"));
        let values = read_config(&path).unwrap();
        assert_eq!(values["P4CLIENT"], env.client);
        assert_eq!(values["P4USER"], env.user);
        assert_eq!(values["P4PORT"], env.port);
        assert!(!values.contains_key("P4CHARSET"));
    }

    #[test]
    fn never_replaces_unreadable_or_oversized_files() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(".p4config");
        let env = connection(root.path());
        for original in [vec![0xff, 0xfe, 1], vec![b'#'; 65_537], vec![b'#'; 65_536]] {
            fs::write(&path, &original).unwrap();
            assert!(ConfigUpdate::prepare(root.path(), &env)
                .and_then(ConfigUpdate::commit)
                .is_err());
            assert!(fs::read(&path).unwrap() == original);
        }
    }

    #[cfg(unix)]
    #[test]
    fn preserves_symbolic_links_and_their_targets() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(".p4config");
        let shared = root.path().join("shared");
        fs::write(&shared, "P4CLIENT=shared\n").unwrap();
        std::os::unix::fs::symlink(&shared, &path).unwrap();
        let env = connection(root.path());
        assert!(ConfigUpdate::prepare(root.path(), &env)
            .and_then(ConfigUpdate::commit)
            .is_err());
        assert_eq!(fs::read_link(path).unwrap(), shared);
        assert_eq!(fs::read_to_string(shared).unwrap(), "P4CLIENT=shared\n");
    }

    #[test]
    fn aborting_a_client_change_leaves_no_partial_config() {
        let root = tempfile::tempdir().unwrap();
        let env = connection(root.path());
        drop(ConfigUpdate::prepare(root.path(), &env).unwrap());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        let path = root.path().join(".p4config");
        fs::write(&path, "P4CLIENT=original\n").unwrap();
        drop(ConfigUpdate::prepare(root.path(), &env).unwrap());
        assert_eq!(fs::read_to_string(path).unwrap(), "P4CLIENT=original\n");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn changed_or_new_configuration_wins_over_a_pending_edit() {
        for exists in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join(".p4config");
            if exists {
                fs::write(&path, "P4USER=previous\n").unwrap();
            }
            let edit = ConfigUpdate::prepare(root.path(), &connection(root.path())).unwrap();
            fs::write(&path, "P4USER=external\n").unwrap();
            assert_eq!(edit.commit().unwrap_err().to_string(), CHANGED);
            assert_eq!(fs::read_to_string(path).unwrap(), "P4USER=external\n");
            assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn sets_charset_and_skips_identical_writes() {
        let root = tempfile::tempdir().unwrap();
        let mut env = connection(root.path());
        env.charset = "utf8".into();
        ConfigUpdate::prepare(root.path(), &env)
            .unwrap()
            .commit()
            .unwrap();
        let config = find_config(root.path()).unwrap();
        assert_eq!(config.directory, root.path());
        assert_eq!(config.values["P4CHARSET"], "utf8");
        let update = ConfigUpdate::prepare(root.path(), &env).unwrap();
        assert!(update.copy.is_none());
        update.commit().unwrap();
        env.port.push_str("\r\nP4IGNORE=other");
        assert!(ConfigUpdate::prepare(root.path(), &env).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn preserves_access_modes_and_rechecks_them_before_publishing() {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        let mut env = connection(root.path());
        let path = root.path().join(".p4config");
        fs::write(&path, "P4CLIENT=original\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        ConfigUpdate::prepare(root.path(), &env)
            .unwrap()
            .commit()
            .unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        env.client = "changed".into();
        let edit = ConfigUpdate::prepare(root.path(), &env).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o440)).unwrap();
        assert!(edit.commit().is_err());
        assert!(ConfigUpdate::prepare(root.path(), &env).is_err());
        assert_eq!(read_config(&path).unwrap()["P4CLIENT"], "demo");
    }
}
