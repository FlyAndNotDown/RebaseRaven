//! Keep Git in charge of configuration scope, include rules and write targets.
use super::*;
use std::process::Output;

#[derive(Clone, Copy)]
pub(super) enum Config<'a> {
    Repository(&'a Repository),
    Global,
    System,
    File(&'a Path),
    #[cfg(test)]
    Local(&'a Repository),
}

impl Config<'_> {
    fn run(self, args: &[&str]) -> AppResult<Output> {
        let mut command = vec!["config"];
        let directory;
        let root = match self {
            Self::Repository(repo) => repo.workdir(),
            Self::Global | Self::System => {
                command.push(if matches!(self, Self::Global) {
                    "--global"
                } else {
                    "--system"
                });
                directory = std::env::temp_dir();
                &directory
            }
            Self::File(path) => {
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or_else(|| {
                        AppError::msg("Git configuration requires a UTF-8 file name.")
                    })?;
                command.extend(["--file", name]);
                path.parent()
                    .filter(|parent| !parent.as_os_str().is_empty())
                    .unwrap_or(Path::new("."))
            }
            #[cfg(test)]
            Self::Local(repo) => {
                command.push("--local");
                repo.workdir()
            }
        };
        command.extend_from_slice(args);
        run_git(root, &command)
    }

    pub(super) fn get(self, key: &str) -> Option<String> {
        let output = self.run(&["--get", key]).ok()?;
        if !output.status.success() {
            return None;
        }
        nonempty(&output.stdout)
    }

    pub(super) fn set(self, key: &str, value: &str) -> AppResult<()> {
        let output = self.run(&[key, value])?;
        if !output.status.success() {
            return Err(git_output_error(output));
        }
        Ok(())
    }

    pub(super) fn unset(self, key: &str) -> AppResult<()> {
        let output = self.run(&["--unset", key])?;
        if output.status.success() {
            return Ok(());
        }
        // Git returns 5 for both an absent key and an ambiguous multi-value key.
        // If there was a warning, check the key without parsing localized text.
        if output.status.code() == Some(5)
            && (output.stderr.is_empty() || self.run(&["--get", key])?.status.code() == Some(1))
        {
            return Ok(());
        }
        Err(git_output_error(output))
    }

    /// Preserve Git's output order for callers that fingerprint the settings.
    pub(super) fn matching(self, options: &[&str], pattern: &str) -> AppResult<Vec<u8>> {
        let mut args = vec!["--null"];
        args.extend_from_slice(options);
        args.extend(["--get-regexp", pattern]);
        let output = self.run(&args)?;
        if !output.status.success() && output.status.code() != Some(1) {
            return Err(git_output_error(output));
        }
        Ok(output.stdout)
    }
}

fn nonempty(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    let value = text.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

/// Match a known key in plain `--null --get-regexp` output. The final
/// definition wins, including a bare key that clears a previous value.
pub(super) fn value<'a>(records: &'a [u8], key: &str) -> Option<&'a [u8]> {
    records.rsplit(|&byte| byte == 0).find_map(|record| {
        match record.strip_prefix(key.as_bytes())? {
            [] => Some(&[][..]),
            [b'\n', value @ ..] => Some(value),
            _ => None,
        }
    })
}

pub(super) fn text(records: &[u8], key: &str) -> Option<String> {
    nonempty(value(records, key)?)
}

pub(super) fn config_get(repo: &Repository, key: &str) -> Option<String> {
    Config::Repository(repo).get(key)
}

#[cfg(test)]
pub(super) fn config_get_local(repo: &Repository, key: &str) -> Option<String> {
    Config::Local(repo).get(key)
}

#[cfg(test)]
pub(super) fn config_set_local(repo: &Repository, key: &str, value: &str) -> AppResult<()> {
    Config::Local(repo).set(key, value)
}
