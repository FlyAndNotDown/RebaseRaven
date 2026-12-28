//! Finds executables the same way a terminal would.
//!
//! A macOS app launched from the Dock inherits a short `PATH` that does not
//! include Homebrew. Linux sessions usually have a full `PATH`, but tools
//! installed under the home directory or by Snap are easy to miss.

use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use crate::command_io::CaptureLimits;
use crate::diagnostics::{Code, CommandTrace};
use crate::error::{AppError, AppResult};

#[derive(Clone, Copy)]
pub(crate) enum Tool {
    Git,
    Perforce,
}

fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.trim()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_ascii_lowercase()
    } else {
        path.trim().trim_end_matches('/').to_owned()
    }
}

impl Tool {
    fn name(self) -> &'static str {
        match self {
            Self::Git => "git",
            Self::Perforce => "p4",
        }
    }

    fn missing(self) -> AppError {
        match self {
            Self::Git => AppError::GitMissing,
            Self::Perforce => AppError::P4Missing,
        }
    }

    pub(crate) fn matches(self, path: &Path) -> bool {
        path.file_stem()
            .and_then(OsStr::to_str)
            .is_some_and(|name| name.eq_ignore_ascii_case(self.name()))
    }

    pub(crate) fn validate(self, path: &str) -> AppResult<()> {
        let path = path.trim();
        if path.is_empty() {
            return Ok(());
        }
        let file = Path::new(path);
        if !self.matches(file) {
            return Err(AppError::msg(format!(
                "Choose a file named {}.",
                self.name()
            )));
        }
        if !is_executable(file) {
            return Err(self.missing());
        }
        Ok(())
    }

    pub(crate) fn check_version(self, path: &str) -> AppResult<()> {
        let path = path.trim();
        self.validate(path)?;
        if path.is_empty() {
            return Err(self.missing());
        }
        let mut command = crate::platform::background_command(path);
        let (code, invalid) = match self {
            Self::Git => {
                command.arg("--version").env("GIT_TERMINAL_PROMPT", "0");
                (Code::GitMetadata, "That file is not a Git executable.")
            }
            Self::Perforce => {
                command.arg("-V");
                (Code::PerforceInfo, "That file is not a p4 executable.")
            }
        };
        let mut trace = CommandTrace::new(code, &command);
        let result = CaptureLimits {
            bytes: 64 * 1024,
            timeout: invalid,
            overflow: invalid,
        }
        .run(
            &mut command,
            Instant::now() + Duration::from_secs(5),
            |_, _| AppError::msg(invalid),
        );
        trace.output(&result);
        let output = result.map_err(|_| AppError::msg(invalid))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let combined = format!("{stdout}{stderr}").to_ascii_lowercase();
        let recognized = match self {
            Self::Git => combined.contains("git version"),
            Self::Perforce => combined.contains("perforce") || combined.contains("rev. p4"),
        };
        if output.status.success() && recognized {
            Ok(())
        } else {
            Err(AppError::msg(invalid))
        }
    }

    // Keep the original order and spelling of saved paths, even for offline drives.
    pub(crate) fn prepare(
        self,
        selected: &str,
        extras: Vec<String>,
        on_path: Option<String>,
    ) -> AppResult<(String, Vec<String>)> {
        let mut seen = HashSet::new();
        if let Some(path) = on_path {
            seen.insert(path_key(&path));
        }
        let selected = selected.trim();
        let selected = if seen.contains(&path_key(selected)) {
            ""
        } else {
            selected
        };
        self.validate(selected)?;
        let mut kept: Vec<_> = extras
            .iter()
            .map(|path| path.trim())
            .filter(|path| self.matches(Path::new(path)) && seen.insert(path_key(path)))
            .map(str::to_owned)
            .collect();
        if !selected.is_empty() && !seen.contains(&path_key(selected)) {
            kept.insert(0, selected.to_owned());
        }
        Ok((selected.to_owned(), kept))
    }
}

struct SearchPath {
    dirs: Vec<PathBuf>,
    /// Only override the child environment when we found additional locations.
    child_path: Option<OsString>,
}

pub(crate) fn command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    if let Some(path) = &search_path().child_path {
        command.env("PATH", path);
    }
    command
}

pub(crate) fn which(name: &str) -> Option<PathBuf> {
    let pathext = if cfg!(windows) && !name.contains('.') {
        std::env::var("PATHEXT").ok()
    } else {
        None
    };
    find_in(&search_path().dirs, name, pathext.as_deref())
}

fn find_in(dirs: &[PathBuf], name: &str, pathext: Option<&str>) -> Option<PathBuf> {
    let mut names = vec![name.to_string()];
    if let Some(pathext) = pathext {
        for ext in pathext.split(';').filter(|ext| !ext.is_empty()) {
            names.push(format!("{name}{ext}"));
        }
    }
    for dir in dirs {
        for candidate_name in &names {
            let candidate = dir.join(candidate_name);
            if is_executable(&candidate) {
                return Some(on_disk_name(candidate));
            }
        }
    }
    None
}

pub(crate) fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    metadata.is_file()
}

/// Quotes one shell word, for `sh -c` and for Git tool commands.
pub(crate) fn quote_shell(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// Expands `~/...` and `%VAR%` install paths.
pub(crate) fn expand_path(template: &str) -> Option<PathBuf> {
    if let Some(rest) = template.strip_prefix("~/") {
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
        return Some(PathBuf::from(home).join(expand_env(rest)?));
    }
    expand_env(template)
}

pub(crate) fn expand_env(template: &str) -> Option<PathBuf> {
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let end = after.find('%')?;
        out.push_str(&std::env::var(&after[..end]).ok()?);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Some(PathBuf::from(out))
}

/// Windows treats `git.EXE` and `git.exe` as the same file, and `PATHEXT` is
/// uppercase, so the probe path is not the name stored on disk.
pub(crate) fn on_disk_name(candidate: PathBuf) -> PathBuf {
    #[cfg(not(windows))]
    return candidate;
    #[cfg(windows)]
    {
        let Some(wanted) = candidate.file_name() else {
            return candidate;
        };
        let Some(dir) = candidate.parent() else {
            return candidate;
        };
        let Ok(entries) = std::fs::read_dir(dir) else {
            return candidate;
        };
        for entry in entries.flatten() {
            if entry.file_name().eq_ignore_ascii_case(wanted) {
                return dir.join(entry.file_name());
            }
        }
        candidate
    }
}

fn search_path() -> &'static SearchPath {
    static PATH: OnceLock<SearchPath> = OnceLock::new();
    PATH.get_or_init(build_search_path)
}

fn build_search_path() -> SearchPath {
    let split = |value: Option<OsString>| {
        value
            .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
            .unwrap_or_default()
    };
    let original = split(std::env::var_os("PATH"));
    #[cfg(target_os = "macos")]
    let shell = split(login_shell_path());
    #[cfg(not(target_os = "macos"))]
    let shell = Vec::new();
    merge_search_paths(&original, &shell, &fallback_bin_dirs())
}

fn merge_search_paths(original: &[PathBuf], shell: &[PathBuf], fallback: &[PathBuf]) -> SearchPath {
    // Dropping duplicates or empty entries is not a new search location.
    // Windows keeps the process PATH unless a directory was actually added.
    let inherited: HashSet<_> = original.iter().collect();
    let extended = shell
        .iter()
        .chain(fallback)
        .any(|dir| !dir.as_os_str().is_empty() && !inherited.contains(dir));
    let mut seen = HashSet::new();
    let dirs: Vec<_> = shell
        .iter()
        .chain(original)
        .chain(fallback)
        .filter(|dir| !dir.as_os_str().is_empty() && seen.insert(*dir))
        .cloned()
        .collect();
    let child_path = if extended {
        std::env::join_paths(&dirs).ok()
    } else {
        None
    };
    SearchPath { dirs, child_path }
}

fn fallback_bin_dirs() -> Vec<PathBuf> {
    #[cfg(not(unix))]
    {
        Vec::new()
    }
    #[cfg(unix)]
    {
        let mut dirs = Vec::new();
        #[cfg(target_os = "macos")]
        dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/local/bin"),
        ]);
        #[cfg(not(target_os = "macos"))]
        dirs.extend([
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/snap/bin"),
            PathBuf::from("/var/lib/flatpak/exports/bin"),
            PathBuf::from("/home/linuxbrew/.linuxbrew/bin"),
        ]);
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            dirs.push(home.join(".local/bin"));
            dirs.push(home.join("bin"));
        }
        dirs
    }
}

/// Reads the login shell's `PATH`. Homebrew and version managers are added in
/// `.zprofile`, which a Dock-launched app never sees.
#[cfg(target_os = "macos")]
fn login_shell_path() -> Option<OsString> {
    let shell = std::env::var("SHELL").unwrap_or_default();
    let shell = if shell.ends_with("/zsh") || shell.ends_with("/bash") {
        shell
    } else {
        "/bin/zsh".to_string()
    };
    let mut command = Command::new(shell);
    command.args(["-lc", PRINT_SHELL_PATH]);
    probe_shell_path(command, Duration::from_secs(2))
}

#[cfg(target_os = "macos")]
const PRINT_SHELL_PATH: &str = r#"printf '\000PATH\000%s\000' "$PATH""#;

#[cfg(target_os = "macos")]
fn probe_shell_path(mut command: Command, timeout: Duration) -> Option<OsString> {
    use std::os::unix::ffi::OsStrExt;

    // Using locate::command here would recursively initialize the search path.
    crate::platform::configure_background(&mut command);
    command.env("TERM", "dumb");
    let output = CaptureLimits {
        bytes: 1024 * 1024,
        timeout: "Login shell timed out.",
        overflow: "Login shell output is too large.",
    }
    .run(&mut command, Instant::now() + timeout, |_, error| {
        error.into()
    })
    .ok()?;
    if !output.status.success() {
        return None;
    }
    // Startup and exit scripts may also print paths. Only accept our complete
    // NUL-delimited field and retain whitespace and non-UTF-8 directory names.
    let mut fields = output.stdout.split(|byte| *byte == 0).skip(1);
    fields.find(|field| *field == b"PATH")?;
    let path = fields.next()?;
    fields.next()?;
    (!path.is_empty()).then(|| OsStr::from_bytes(path).to_owned())
}

#[cfg(test)]
mod tests {
    use super::{find_in, is_executable, path_key, quote_shell, Tool};
    use std::fs;
    use std::path::PathBuf;

    #[test]
    fn search_paths_keep_shell_precedence_and_first_spellings_for_children() {
        let original = ["tools", "", "other", "tools"].map(PathBuf::from);
        let shell = ["shell", "tools/", "shell", ""].map(PathBuf::from);
        let fallback = ["tools", "other", "extra"].map(PathBuf::from);
        let search = super::merge_search_paths(&original, &shell, &fallback);
        let expected = ["shell", "tools/", "other", "extra"].map(PathBuf::from);
        assert_eq!(search.dirs, expected);
        assert_eq!(
            search.child_path,
            Some(std::env::join_paths(expected).unwrap())
        );
    }

    #[test]
    fn duplicate_or_empty_directories_leave_the_child_environment_alone() {
        let original = ["tools", "", "other", "tools"].map(PathBuf::from);
        let shell = ["", "other", "tools/"].map(PathBuf::from);
        let fallback = ["tools", "other", ""].map(PathBuf::from);
        let search = super::merge_search_paths(&original, &shell, &fallback);
        assert_eq!(search.dirs, ["other", "tools/"].map(PathBuf::from));
        assert_eq!(search.child_path, None);
        let empty = super::merge_search_paths(&[], &[], &[]);
        assert!(empty.dirs.is_empty());
        assert_eq!(empty.child_path, None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn shell_path_ignores_unrelated_output_and_keeps_directory_bytes() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;
        use std::process::Command;
        use std::time::Duration;

        let path = OsStr::from_bytes(b"/tools/bin:/work/\xff:/with\nnewline:/space ");
        for (shell, flags) in [
            ("/bin/zsh", &["-fc"][..]),
            ("/bin/bash", &["--noprofile", "--norc", "-c"][..]),
        ] {
            let mut command = Command::new(shell);
            command
                .env_clear()
                .env("PATH", path)
                .args(flags)
                .arg(format!(
                    "printf 'loading /profile'; {}; printf 'done /log'",
                    super::PRINT_SHELL_PATH
                ));
            assert_eq!(
                super::probe_shell_path(command, Duration::from_secs(2)).as_deref(),
                Some(path)
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn shell_path_rejects_failed_partial_oversized_or_stalled_replies() {
        use std::process::Command;
        use std::time::{Duration, Instant};

        let probe = |script: &str, timeout| {
            let mut command = Command::new("/bin/sh");
            command
                .env_clear()
                .env("PATH", "/test/bin")
                .args(["-c", script]);
            super::probe_shell_path(command, timeout)
        };
        let limit = Duration::from_secs(2);
        let print = super::PRINT_SHELL_PATH;
        for script in [
            "echo 'See /log for details'",
            r"printf '\000PATH\000/partial'",
            r"printf '\000PATH\000\000'",
            &format!("{print}; exit 1"),
            &format!("{print}; printf '%1048577s' x"),
            &format!("{print}; printf '%1048577s' x >&2"),
        ] {
            assert_eq!(probe(script, limit), None);
        }
        let started = Instant::now();
        assert_eq!(
            probe(
                &format!("{print}; /bin/sleep 10"),
                Duration::from_millis(100)
            ),
            None
        );
        assert!(started.elapsed() < limit);
    }

    #[cfg(unix)]
    #[test]
    fn version_checks_accept_either_output_stream_but_require_a_successful_bounded_reply() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        for (tool, flag, version) in [
            (Tool::Git, "--version", "git version 2.0"),
            (Tool::Perforce, "-V", "Rev. P4/TEST"),
        ] {
            let path = temp.path().join(tool.name());
            let probe = |body: &str| {
                fs::write(
                    &path,
                    format!("#!/bin/sh\n[ \"$1\" = '{flag}' ] || exit 1\n{body}\n"),
                )
                .unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
                tool.check_version(path.to_str().unwrap())
            };
            assert!(probe(&format!("echo '{version}'")).is_ok());
            assert!(probe(&format!("echo '{version}' >&2")).is_ok());
            assert!(probe(&format!("echo '{version}'; exit 1")).is_err());
            assert!(probe("echo 'Unrecognized version'").is_err());
            for output in ["", ">&2"] {
                assert!(probe(&format!("echo '{version}'; printf '%70000s' x {output}")).is_err());
            }
        }
    }

    #[test]
    fn matches_executable_paths_using_platform_rules() {
        for executable in ["git", "p4"] {
            let first = format!("/work/Tools/{executable}");
            let second = format!("/work/tools/{executable}");
            assert_eq!(path_key(&first) == path_key(&second), cfg!(windows));
        }
        assert_eq!(
            path_key(r"/work/with\slash/git") == path_key("/work/with/slash/git"),
            cfg!(windows)
        );
        #[cfg(windows)]
        assert_eq!(
            path_key(r"C:\Git\cmd\git.exe"),
            path_key("c:/git/cmd/git.exe")
        );
    }

    #[test]
    fn path_default_is_not_saved_as_an_extra_executable() {
        let default = "tools/git";
        let (selected, extras) = Tool::Git
            .prepare(
                default,
                vec!["tools/git".into(), "other/git".into()],
                Some(default.into()),
            )
            .unwrap();
        assert_eq!(selected, "");
        assert_eq!(extras, ["other/git"]);
    }

    #[test]
    fn quotes_a_shell_word() {
        assert_eq!(quote_shell("/tmp/script"), "'/tmp/script'");
        assert_eq!(quote_shell("/tmp/my dir/script"), "'/tmp/my dir/script'");
        assert_eq!(
            quote_shell("/tmp/o'brien/script"),
            "'/tmp/o'\\''brien/script'"
        );
    }

    #[test]
    fn searches_files_with_platform_executable_rules() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "rebaseraven-locate-{}-{unique}",
            std::process::id()
        ));
        let first = root.join("first");
        let second = root.join("second");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        let name = if cfg!(windows) { "tool.EXE" } else { "tool" };
        let candidate = second.join(name);
        fs::write(first.join(name), "not executable").unwrap();
        fs::write(&candidate, "executable").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(first.join(name), fs::Permissions::from_mode(0o600)).unwrap();
            fs::set_permissions(&candidate, fs::Permissions::from_mode(0o700)).unwrap();
            assert!(!is_executable(&first.join(name)));
            assert_eq!(
                find_in(&[first.clone(), second.clone()], "tool", None),
                Some(candidate.clone())
            );
        }
        #[cfg(windows)]
        assert_eq!(
            find_in(std::slice::from_ref(&second), "tool", Some(".EXE;.CMD")),
            Some(candidate.clone())
        );
        assert!(is_executable(&candidate));
        assert!(!is_executable(&root));
        assert_eq!(find_in(&[PathBuf::from(&root)], "missing", None), None);
        fs::remove_dir_all(root).unwrap();
    }
}
