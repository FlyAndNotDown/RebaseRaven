use std::borrow::Cow;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

use super::cli::{
    git_output_error, require_git, run_git, run_git_env, run_git_input_output, run_git_stdout,
};
use super::strip_verbatim_prefix;

/// A non-bare repository addressed by the paths git itself reports.
///
/// Mutations and reads both go through the `git` executable, so filters, hooks,
/// and ignore rules match the command line. The struct only remembers where
/// that repository lives.
#[derive(Debug, Clone)]
pub struct Repository {
    workdir: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
}

impl Repository {
    pub fn workdir(&self) -> &Path {
        &self.workdir
    }

    /// The git directory. For a linked worktree this is that worktree's own
    /// directory, where `rebase-merge` and the index live.
    pub fn path(&self) -> &Path {
        &self.git_dir
    }

    pub fn commondir(&self) -> &Path {
        &self.common_dir
    }
}

#[derive(Debug, Clone)]
pub(super) struct CommitInfo {
    pub id: String,
    pub summary: String,
    pub body: String,
    pub message: String,
    pub author_name: String,
    pub author_email: String,
    /// Read by the amend test. History rows only show the author.
    #[cfg_attr(not(test), allow(dead_code))]
    pub committer_name: String,
    pub timestamp: i64,
    pub parents: Vec<String>,
}

pub(super) struct CommitAncestry {
    pub id: String,
    pub parents: Vec<String>,
}

impl CommitAncestry {
    pub(super) fn is_merge(&self) -> bool {
        self.parents.len() > 1
    }
}

pub fn discover(path: &str) -> AppResult<Repository> {
    let path = strip_verbatim_prefix(path);
    require_git()?;
    open_repository(Path::new(&path)).map_err(|err| {
        if err.to_string() == "Bare repositories are not supported yet" {
            err
        } else {
            AppError::msg(format!("No Git repository found at {path}"))
        }
    })
}

pub fn open_at(path: &Path) -> AppResult<Repository> {
    let path = strip_verbatim_prefix(&path.to_string_lossy());
    open_repository(Path::new(&path))
}

/// Repository detection classifies missing-repository diagnostics. Pin only
/// these read-only invocations to C; regular commands and hooks retain the
/// user's language and environment.
pub(crate) fn open_for_detection(path: &Path) -> AppResult<Repository> {
    let path = strip_verbatim_prefix(&path.to_string_lossy());
    open_repository_with_env(
        Path::new(&path),
        &[("LC_ALL", "C"), ("LANG", "C"), ("LANGUAGE", "C")],
    )
}

fn open_repository(path: &Path) -> AppResult<Repository> {
    open_repository_with_env(path, &[])
}

fn open_repository_with_env(path: &Path, env: &[(&str, &str)]) -> AppResult<Repository> {
    let start = if path.is_file() {
        path.parent().unwrap_or(path)
    } else {
        path
    };
    let paths = run_git_env(
        start,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--is-bare-repository",
            "--show-toplevel",
            "--git-dir",
            "--git-common-dir",
        ],
        env,
    )?;
    let stdout = String::from_utf8_lossy(&paths.stdout);
    let lines = stdout.split_terminator('\n').map(|line| {
        if cfg!(windows) {
            line.strip_suffix('\r').unwrap_or(line)
        } else {
            line
        }
    });
    let bare = lines.clone().find(|line| matches!(*line, "true" | "false"));
    match bare {
        Some("true") => return Err(AppError::msg("Bare repositories are not supported yet")),
        None if !paths.status.success() => return Err(git_output_error(paths)),
        _ => {}
    }
    if paths.status.success() {
        if let ["false", workdir, git_dir, common_dir] = lines.collect::<Vec<_>>().as_slice() {
            let [workdir, git_dir, common_dir] = [workdir, git_dir, common_dir]
                .map(|path| PathBuf::from(strip_verbatim_prefix(path)));
            if workdir.is_absolute() && git_dir.is_absolute() && common_dir.is_absolute() {
                return Ok(Repository {
                    workdir,
                    git_dir,
                    common_dir,
                });
            }
        }
    }
    // Older Git versions can echo --path-format as a revision. Paths containing
    // newlines also require separate calls so record boundaries are unambiguous.
    let workdir = require_git_path(start, "--show-toplevel", env)?;
    let git_dir = require_git_path(&workdir, "--git-dir", env)?;
    let common_dir = require_git_path(&workdir, "--git-common-dir", env)?;
    Ok(Repository {
        workdir,
        git_dir,
        common_dir,
    })
}

fn require_git_path(root: &Path, flag: &str, env: &[(&str, &str)]) -> AppResult<PathBuf> {
    let absolute = ["rev-parse", "--path-format=absolute", flag];
    let plain = ["rev-parse", flag];
    for args in [absolute.as_slice(), plain.as_slice()] {
        let output = run_git_env(root, args, env)?;
        if !output.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let text = text.strip_suffix('\n').unwrap_or(&text);
        #[cfg(windows)]
        let text = text.strip_suffix('\r').unwrap_or(text);
        if text.is_empty() {
            continue;
        }
        let path = PathBuf::from(strip_verbatim_prefix(text));
        return Ok(if path.is_absolute() {
            path
        } else {
            root.join(path)
        });
    }
    Err(AppError::msg("No Git repository found"))
}

fn single_revision<'a>(root: &Path, spec: &'a str) -> AppResult<Cow<'a, str>> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err(AppError::msg("Commit is required"));
    }
    // log -1 and rev-list -1 silently pick a commit from a revision set.
    // Let Git distinguish range operators from e.g. a message search regex.
    if ["..", "^!", "^@", "^-"].iter().any(|op| spec.contains(op)) {
        let output = run_git_stdout(root, &["rev-parse", "--verify", "--end-of-options", spec])?;
        let id = String::from_utf8_lossy(&output);
        if !super::is_full_oid(id.trim()) {
            return Err(AppError::msg("A single revision is required"));
        }
        return Ok(Cow::Owned(id.trim().to_owned()));
    }
    Ok(Cow::Borrowed(spec))
}

/// Read only object names. Commit messages can be much larger than the diff.
pub(super) fn peel_commit(repo: &Repository, spec: &str) -> AppResult<CommitAncestry> {
    let spec = single_revision(repo.workdir(), spec)?;
    let output = run_git_stdout(
        repo.workdir(),
        &[
            "rev-list",
            "-1",
            "--parents",
            "--end-of-options",
            &spec,
            "--",
        ],
    )?;
    let text = String::from_utf8_lossy(&output);
    let mut names = text.split_ascii_whitespace();
    let id = names
        .next()
        .filter(|id| super::is_full_oid(id))
        .ok_or_else(|| AppError::msg("Could not read commit"))?;
    Ok(CommitAncestry {
        id: id.to_owned(),
        parents: names.map(str::to_owned).collect(),
    })
}

/// Resolve both ends in one Git process without reading either message.
/// Do not let a range or a non-commit object supply a comparison endpoint.
pub(super) fn comparison_commits(
    repo: &Repository,
    base: &str,
    head: &str,
) -> AppResult<(String, String)> {
    let mut input = String::new();
    for spec in [base.trim(), head.trim()] {
        if spec.is_empty() || spec.contains(['\r', '\n']) {
            return Err(AppError::msg("Two revisions are required"));
        }
        input.push_str(spec);
        // The rest of a :/pattern revision is a commit-message search.
        if !spec.starts_with(":/") {
            input.push_str("^{commit}");
        }
        input.push('\n');
    }
    let output = super::run_git_input(
        repo.workdir(),
        &["cat-file", "--batch-check=%(objectname) %(objecttype)"],
        input.as_bytes(),
    )?;
    let text = String::from_utf8_lossy(&output);
    let mut lines = text.lines();
    let mut read = || {
        lines
            .next()
            .and_then(|line| line.strip_suffix(" commit"))
            .filter(|id| super::is_full_oid(id))
            .map(str::to_owned)
            .ok_or_else(|| AppError::msg("Could not resolve both revisions to commits"))
    };
    Ok((read()?, read()?))
}

pub(super) fn commit_info(repo: &Repository, spec: &str) -> AppResult<CommitInfo> {
    commit_info_at(repo.workdir(), spec)
}

pub(super) fn commit_info_at(root: &Path, spec: &str) -> AppResult<CommitInfo> {
    let spec = single_revision(root, spec)?;
    let stdout = run_git_stdout(
        root,
        &[
            "-c",
            "i18n.logOutputEncoding=utf-8",
            "-c",
            "log.showSignature=false",
            "log",
            "-1",
            "--format=%H%x00%an%x00%ae%x00%cn%x00%at%x00%P%x00%s%x00%b%x00%B",
            "--end-of-options",
            &spec,
            "--",
        ],
    )?;
    parse_commit_info(&stdout)
}

fn parse_commit_info(bytes: &[u8]) -> AppResult<CommitInfo> {
    let text = String::from_utf8_lossy(bytes);
    let fields: Vec<_> = text.splitn(9, '\0').collect();
    let [id, author, email, committer, time, parents, summary, body, message] = fields.as_slice()
    else {
        return Err(AppError::msg("Could not read commit"));
    };
    if !super::is_full_oid(id) {
        return Err(AppError::msg("Could not read commit"));
    }
    let author = author.trim();
    Ok(CommitInfo {
        id: (*id).to_owned(),
        summary: (*summary).to_owned(),
        body: body.trim().to_string(),
        message: message.trim().to_string(),
        author_name: if author.is_empty() { "Unknown" } else { author }.to_owned(),
        author_email: email.trim().to_string(),
        committer_name: committer.trim().to_string(),
        timestamp: time.trim().parse().unwrap_or(0),
        parents: parents.split_whitespace().map(str::to_owned).collect(),
    })
}

pub(super) fn head_oid(repo: &Repository) -> Option<String> {
    rev_parse(repo, "HEAD")
}

pub(super) fn rev_parse(repo: &Repository, spec: &str) -> Option<String> {
    let output = run_git(repo.workdir(), &["rev-parse", "--verify", "--quiet", spec]).ok()?;
    if !output.status.success() {
        return None;
    }
    let id = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if id.len() < 7 {
        None
    } else {
        Some(id)
    }
}

/// Short branch name when HEAD is a branch, including an unborn branch.
pub(super) fn symbolic_branch(repo: &Repository) -> Option<String> {
    let output = run_git(repo.workdir(), &["symbolic-ref", "--quiet", "HEAD"]).ok()?;
    if !output.status.success() {
        return None;
    }
    let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let short = name
        .strip_prefix("refs/heads/")
        .unwrap_or(name.as_str())
        .trim();
    if short.is_empty() {
        None
    } else {
        Some(short.to_string())
    }
}

pub(super) fn ref_exists(repo: &Repository, name: &str) -> bool {
    run_git(repo.workdir(), &["show-ref", "--verify", "--quiet", name])
        .ok()
        .is_some_and(|output| output.status.success())
}

pub(super) fn remote_names(repo: &Repository) -> AppResult<Vec<String>> {
    let stdout = run_git_stdout(repo.workdir(), &["remote"])?;
    Ok(String::from_utf8_lossy(&stdout)
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .collect())
}

pub(super) fn identity_configured(repo: &Repository) -> bool {
    let name = config_get(repo, "user.name").unwrap_or_default();
    let email = config_get(repo, "user.email").unwrap_or_default();
    !name.trim().is_empty() && !email.trim().is_empty()
}

/// Exit 0 when the index matches HEAD (or is empty on an unborn branch).
pub(super) fn index_matches_head(repo: &Repository) -> AppResult<bool> {
    let output = run_git(repo.workdir(), &["diff", "--cached", "--quiet"])?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(git_output_error(output)),
    }
}

pub(super) fn object_exists(repo: &Repository, spec: &str) -> bool {
    run_git(repo.workdir(), &["cat-file", "-e", spec])
        .ok()
        .is_some_and(|output| output.status.success())
}

pub(super) fn config_get(repo: &Repository, key: &str) -> Option<String> {
    config_output(repo.workdir(), &["config", "--get", key])
}

/// Preserve all records in Git's order for callers that fingerprint the settings.
pub(super) fn config_matches(
    repo: &Repository,
    options: &[&str],
    pattern: &str,
) -> AppResult<Vec<u8>> {
    let mut args = vec!["config", "--null"];
    args.extend_from_slice(options);
    args.extend(["--get-regexp", pattern]);
    let output = run_git(repo.workdir(), &args)?;
    if !output.status.success() && output.status.code() != Some(1) {
        return Err(git_output_error(output));
    }
    Ok(output.stdout)
}

/// Match a known key in plain `--null --get-regexp` output. The final
/// definition wins, including a bare key that clears a previous value.
pub(super) fn config_value<'a>(records: &'a [u8], key: &str) -> Option<&'a [u8]> {
    records.rsplit(|&byte| byte == 0).find_map(|record| {
        match record.strip_prefix(key.as_bytes())? {
            [] => Some(&[][..]),
            [b'\n', value @ ..] => Some(value),
            _ => None,
        }
    })
}

#[cfg(test)]
pub(super) fn config_get_local(repo: &Repository, key: &str) -> Option<String> {
    config_output(repo.workdir(), &["config", "--local", "--get", key])
}

#[cfg(test)]
pub(super) fn config_set_local(repo: &Repository, key: &str, value: &str) -> AppResult<()> {
    run_git_stdout(repo.workdir(), &["config", "--local", key, value])?;
    Ok(())
}

pub(super) fn config_get_global(key: &str) -> Option<String> {
    config_output(&config_cwd(), &["config", "--global", "--get", key])
}

pub(super) fn config_get_system(key: &str) -> Option<String> {
    config_output(&config_cwd(), &["config", "--system", "--get", key])
}

pub(super) fn config_set_global(key: &str, value: &str) -> AppResult<()> {
    run_git_stdout(&config_cwd(), &["config", "--global", key, value])?;
    Ok(())
}

pub(super) fn config_unset_global(key: &str) -> AppResult<()> {
    config_unset(&config_cwd(), &["--global"], key)
}

pub(super) fn config_get_file(path: &Path, key: &str) -> Option<String> {
    let file = path.to_string_lossy();
    config_output(
        config_file_cwd(path),
        &["config", "--file", file.as_ref(), "--get", key],
    )
}

pub(super) fn config_set_file(path: &Path, key: &str, value: &str) -> AppResult<()> {
    let file = path.to_string_lossy();
    run_git_stdout(
        config_file_cwd(path),
        &["config", "--file", file.as_ref(), key, value],
    )?;
    Ok(())
}

pub(super) fn config_unset_file(path: &Path, key: &str) -> AppResult<()> {
    let file = path.to_string_lossy();
    config_unset(config_file_cwd(path), &["--file", &file], key)
}

fn config_unset(root: &Path, scope: &[&str], key: &str) -> AppResult<()> {
    let run = |action| {
        let mut args = vec!["config"];
        args.extend_from_slice(scope);
        args.extend([action, key]);
        run_git(root, &args)
    };
    let output = run("--unset")?;
    if output.status.success() {
        return Ok(());
    }
    // Git returns 5 for both an absent key and an ambiguous multi-value key.
    // If there was a warning, check the key without parsing localized text.
    if output.status.code() == Some(5)
        && (output.stderr.is_empty() || run("--get")?.status.code() == Some(1))
    {
        return Ok(());
    }
    Err(git_output_error(output))
}

fn config_cwd() -> PathBuf {
    std::env::temp_dir()
}

fn config_file_cwd(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| parent.is_dir())
        .unwrap_or(Path::new("."))
}

fn config_output(root: &Path, args: &[&str]) -> Option<String> {
    let output = run_git(root, args).ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

/// Ask Git to apply exclude rules and index semantics together. Tracked files
/// and directories containing tracked files are not ignored, even if a rule
/// matches their names. Git preserves its native index and ignore semantics.
pub fn ignored_queries(repo: &Repository, queries: &[String]) -> AppResult<HashSet<String>> {
    if queries.is_empty() {
        return Ok(HashSet::new());
    }
    let mut input = Vec::new();
    for query in queries {
        // check-ignore rejects --literal-pathspecs. A relative prefix keeps
        // leading colons from being interpreted as pathspec magic.
        if query.starts_with(':') {
            input.extend_from_slice(b"./");
        }
        input.extend_from_slice(query.as_bytes());
        input.push(0);
    }
    let output = run_git_input_output(repo.workdir(), &["check-ignore", "-z", "--stdin"], &input)?;
    match output.status.code() {
        Some(0) => {}
        Some(1) => return Ok(HashSet::new()),
        _ => return Err(git_output_error(output)),
    }
    fn key(path: &str) -> &str {
        path.strip_prefix("./")
            .unwrap_or(path)
            .trim_end_matches('/')
    }
    // Git echoes the UTF-8 input with -z. Borrow its records until the
    // matching original queries (including directory slashes) are selected.
    let reported: HashSet<_> = output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
        .filter_map(|part| std::str::from_utf8(part).ok())
        .map(key)
        .collect();
    Ok(queries
        .iter()
        .filter(|query| reported.contains(key(query)))
        .cloned()
        .collect())
}
