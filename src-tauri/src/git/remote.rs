use super::*;
use crate::command_io::CommandProbe;
use std::time::Instant;

pub fn fetch_remote(
    repo: &mut Repository,
    remote: Option<&str>,
    all: bool,
    prune: bool,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<WorkspaceSnapshot> {
    fetch_refs(repo, remote, all, prune, on_progress)?;
    snapshot(repo)
}

pub fn fetch_refs(
    repo: &Repository,
    remote: Option<&str>,
    all: bool,
    prune: bool,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    let mut args = vec!["fetch", "--progress"];
    if prune {
        args.push("--prune");
    }
    if all {
        args.push("--all");
    } else if let Some(name) = remote.map(str::trim).filter(|name| !name.is_empty()) {
        args.push("--");
        args.push(name);
    }
    run_git_ok_progress(workdir(repo)?, &args, on_progress)
}

pub fn delete_remote_tag(
    repo: &mut Repository,
    remote: &str,
    name: &str,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<WorkspaceSnapshot> {
    let remote = remote.trim();
    let name = name.trim();
    if remote.is_empty() || name.is_empty() {
        return Err(AppError::msg("A remote and tag name are required"));
    }
    let spec = format!("refs/tags/{name}");
    run_git_ok_progress(
        workdir(repo)?,
        &["push", "--progress", "--delete", "--", remote, &spec],
        on_progress,
    )?;
    snapshot(repo)
}

/// The full ref `branch` tracks on `remote`, when its upstream is on that remote.
/// It can differ from the local name, e.g. `feature` tracking `origin/feat-x`.
pub(super) fn tracked_ref_on(repo: &Repository, branch: &str, remote: &str) -> Option<String> {
    let tracked_remote = config_get(repo, &format!("branch.{branch}.remote"))?;
    if tracked_remote != remote {
        return None;
    }
    config_get(repo, &format!("branch.{branch}.merge")).filter(|merge| !merge.is_empty())
}

pub fn pull_remote(
    repo: &mut Repository,
    remote: Option<&str>,
    rebase: bool,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<WorkspaceSnapshot> {
    let mut args = vec![
        "pull".to_string(),
        "--progress".to_string(),
        if rebase { "--rebase" } else { "--no-rebase" }.to_string(),
    ];
    if let Some(remote) = remote.map(str::trim).filter(|name| !name.is_empty()) {
        let branch = symbolic_branch(repo)
            .ok_or_else(|| AppError::msg("Cannot pull while HEAD is detached"))?;
        let source = tracked_ref_on(repo, &branch, remote).unwrap_or(branch);
        args.push("--".to_string());
        args.push(remote.to_string());
        args.push(source);
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    if let Err(err) = run_git_ok_progress(workdir(repo)?, &arg_refs, on_progress) {
        return Err(operation_stop_error(repo, err));
    }
    snapshot(repo)
}

pub fn push_remote(
    repo: &mut Repository,
    remote: Option<&str>,
    force: bool,
    set_upstream: bool,
    expected_branch: Option<&str>,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<WorkspaceSnapshot> {
    let branch =
        symbolic_branch(repo).ok_or_else(|| AppError::msg("Cannot push while HEAD is detached"))?;
    if expected_branch.is_some_and(|expected| expected != branch) {
        return Err(AppError::msg(
            "The checked-out branch changed. Review it before pushing.",
        ));
    }
    let mut args = vec!["push".to_string(), "--progress".to_string()];
    if force {
        args.push("--force-with-lease".to_string());
    }
    if set_upstream {
        args.push("--set-upstream".to_string());
    }
    if let Some(remote) = remote.map(str::trim).filter(|name| !name.is_empty()) {
        let refspec = match tracked_ref_on(repo, &branch, remote) {
            Some(target) if !set_upstream => format!("{branch}:{target}"),
            _ => branch,
        };
        args.push("--".to_string());
        args.push(remote.to_string());
        args.push(refspec);
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run_git_ok_progress(workdir(repo)?, &arg_refs, on_progress)?;
    snapshot(repo)
}

pub fn clone_repository(
    url: &str,
    destination: &str,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<String> {
    let url = url.trim();
    if url.is_empty() {
        return Err(AppError::msg("A repository URL is required"));
    }
    let destination = destination.trim();
    let dest = Path::new(destination);
    if dest.as_os_str().is_empty() {
        return Err(AppError::msg("A destination folder is required"));
    }
    let parent = dest
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| AppError::msg("A destination folder is required"))?;
    if !parent.is_dir() {
        return Err(AppError::msg("The parent folder does not exist"));
    }
    if dest.exists() {
        if !dest.is_dir() {
            return Err(AppError::msg("Destination already exists"));
        }
        let mut entries = fs::read_dir(dest).map_err(|err| AppError::msg(err.to_string()))?;
        if entries.next().is_some() {
            return Err(AppError::msg("Destination already exists and is not empty"));
        }
    }
    // Let Git clean up its own interrupted clone. By the time we see a
    // cancellation, the destination may already contain another writer's files.
    run_git_progress(
        None,
        &["clone", "--progress", "--", url, destination],
        on_progress,
    )?;
    let canonical = dest.canonicalize().unwrap_or_else(|_| dest.to_owned());
    Ok(strip_verbatim_prefix(&canonical.to_string_lossy()))
}

pub fn list_remotes(repo: &Repository) -> AppResult<Vec<RemoteInfo>> {
    let stdout = run_git_stdout(workdir(repo)?, &["remote", "-v"])?;
    Ok(parse_remotes(&String::from_utf8_lossy(&stdout)))
}

fn parse_remotes(output: &str) -> Vec<RemoteInfo> {
    let mut remotes = Vec::new();
    let mut positions = HashMap::new();
    for line in output.lines() {
        let Some((name, rest)) = line.split_once('\t') else {
            continue;
        };
        let (url, push) = if let Some(url) = rest.strip_suffix(" (fetch)") {
            (url, false)
        } else if let Some(url) = rest.strip_suffix(" (push)") {
            (url, true)
        } else if let Some((url, _)) = rest
            .strip_suffix(']')
            .and_then(|line| line.rsplit_once(" (fetch) ["))
        {
            // Partial clones append the active filter, e.g. (fetch) [blob:none].
            (url, false)
        } else {
            continue;
        };
        let position = *positions.entry(name).or_insert_with(|| {
            remotes.push(RemoteInfo {
                name: name.to_owned(),
                url: None,
                push_url: None,
            });
            remotes.len() - 1
        });
        let remote = &mut remotes[position];
        let target = if push {
            &mut remote.push_url
        } else {
            &mut remote.url
        };
        target.get_or_insert_with(|| url.to_owned());
    }
    for remote in &mut remotes {
        if remote.push_url == remote.url {
            remote.push_url = None;
        }
    }
    remotes.sort_by_cached_key(|remote| {
        (
            !remote.name.eq_ignore_ascii_case("origin"),
            remote.name.to_lowercase(),
        )
    });
    remotes
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProbe {
    pub heads: usize,
}

pub fn probe_remote_url(repo: &Repository, url: &str) -> AppResult<RemoteProbe> {
    let url = url.trim();
    if url.is_empty() {
        return Err(AppError::msg("Remote URL is required"));
    }
    let git = require_git()?;
    let mut command = git_command(git);
    command.arg("-C").arg(workdir(repo)?);
    command.args([
        "-c",
        "http.lowSpeedLimit=1000",
        "-c",
        "http.lowSpeedTime=20",
        "ls-remote",
        "--heads",
        "--",
        url,
    ]);
    command.env("GIT_TERMINAL_PROMPT", "0");
    command.env(
        "GIT_SSH_COMMAND",
        "ssh -o BatchMode=yes -o ConnectTimeout=15",
    );
    run_remote_probe(&mut command)
}

fn run_remote_probe(command: &mut Command) -> AppResult<RemoteProbe> {
    let probe = CommandProbe {
        deadline: Instant::now() + Duration::from_secs(60),
        timeout: "Remote connection test timed out.",
        cancel: crate::activity::current_cancel().map(|(_, flag)| flag),
    };
    let (status, (heads, stdout), (_, stderr)) =
        probe.run(command, git_start_error, read_probe_output)?;
    if !status.success() {
        return Err(git_diagnostic_error(
            &stderr,
            &stdout,
            "Could not reach this remote",
        ));
    }
    Ok(RemoteProbe { heads })
}

/// A successful ls-remote prints one hash and ref per line. Count the first
/// non-whitespace byte of each record, even across reads or without a final LF.
fn read_probe_output(mut pipe: impl Read) -> AppResult<(usize, Vec<u8>)> {
    let mut count = 0;
    let mut in_record = false;
    let diagnostic = read_diagnostic(&mut pipe, |chunk| {
        for &byte in chunk {
            if byte == b'\n' {
                in_record = false;
            } else if !in_record && !byte.is_ascii_whitespace() {
                count += 1;
                in_record = true;
            }
        }
    })?;
    Ok((count, diagnostic))
}

pub fn add_remote(repo: &Repository, name: &str, url: &str) -> AppResult<()> {
    let name = name.trim();
    let url = url.trim();
    if name.is_empty() || url.is_empty() {
        return Err(AppError::msg("Remote name and URL are required"));
    }
    if !is_valid_remote_name(name) {
        return Err(AppError::msg(
            "Remote name can only contain letters, numbers, dots, hyphens, and underscores",
        ));
    }
    if remote_names(repo)?.iter().any(|existing| existing == name) {
        return Err(AppError::msg(format!("Remote `{name}` already exists")));
    }
    run_git_stdout(workdir(repo)?, &["remote", "add", "--", name, url])?;
    Ok(())
}

pub(super) fn is_valid_remote_name(name: &str) -> bool {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.starts_with('-')
        || name.ends_with('.')
    {
        return false;
    }
    name.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub fn set_remote_url(repo: &Repository, name: &str, url: &str) -> AppResult<()> {
    let url = url.trim();
    if url.is_empty() {
        return Err(AppError::msg("Remote URL is required"));
    }
    run_git_stdout(workdir(repo)?, &["remote", "set-url", "--", name, url])?;
    Ok(())
}

pub fn rename_remote(repo: &Repository, name: &str, new_name: &str) -> AppResult<()> {
    let new_name = new_name.trim();
    if !is_valid_remote_name(new_name) {
        return Err(AppError::msg(
            "Remote name can only contain letters, numbers, dots, hyphens, and underscores",
        ));
    }
    let names = remote_names(repo)?;
    if !names.iter().any(|current| current == name) {
        return Err(AppError::msg(format!("Remote `{name}` no longer exists")));
    }
    if names.iter().any(|current| current == new_name) {
        return Err(AppError::msg(format!("Remote `{new_name}` already exists")));
    }
    // Git updates tracking refs, symbolic HEAD and branch upstream settings as
    // one native remote rename. Recreating the remote would lose those links.
    run_git_stdout(workdir(repo)?, &["remote", "rename", "--", name, new_name])?;
    Ok(())
}

pub fn delete_remote(repo: &Repository, name: &str) -> AppResult<()> {
    run_git_stdout(workdir(repo)?, &["remote", "remove", "--", name])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probing_a_local_repository_counts_branches_and_excludes_tags() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        run_git_stdout(path, &["init", "-q", "-b", "main"]).unwrap();
        let repo = open_at(path).unwrap();
        assert_eq!(probe_remote_url(&repo, " . ").unwrap().heads, 0);
        run_git_stdout(
            path,
            &[
                "-c",
                "user.name=Example",
                "-c",
                "user.email=git@example.invalid",
                "commit",
                "--allow-empty",
                "--no-gpg-sign",
                "-qm",
                "Initial commit",
            ],
        )
        .unwrap();
        run_git_stdout(path, &["branch", "topic/nested"]).unwrap();
        run_git_stdout(path, &["tag", "--no-sign", "example"]).unwrap();
        assert_eq!(probe_remote_url(&repo, ".").unwrap().heads, 2);
        assert!(probe_remote_url(&repo, "  ").is_err());
        assert!(probe_remote_url(&repo, "./missing").is_err());
    }

    #[test]
    fn probing_counts_every_branch_without_retaining_the_entire_listing() {
        let line = b"0123456789abcdef\trefs/heads/branch\r\n \t\n";
        let mut data = line.repeat(100_000);
        data.extend_from_slice(b"abcdef\trefs/heads/");
        data.extend(std::iter::repeat_n(b'x', 30_000));
        data.extend_from_slice(b"\xff");
        let (count, diagnostic) = read_probe_output(data.as_slice()).unwrap();
        assert_eq!(count, 100_001);
        assert!(diagnostic.len() < 300_000);
        assert!(diagnostic.starts_with(line));
        assert!(diagnostic.ends_with(b"x\xff"));
    }

    #[cfg(unix)]
    #[test]
    fn failed_remote_probes_preserve_the_command_diagnostic_or_fallback() {
        for (script, expected) in [
            ("echo details; echo failure >&2; exit 3", "failure\ndetails"),
            ("exit 2", "Could not reach this remote"),
        ] {
            let mut command = git_command("/bin/sh");
            command.args(["-c", script]);
            assert_eq!(
                run_remote_probe(&mut command).unwrap_err().to_string(),
                expected
            );
        }
    }

    #[test]
    fn a_cancelled_remote_probe_never_starts_a_command() {
        let id = "cancelled-remote-probe";
        let error = with_cancel(Some(id), || {
            assert!(cancel_activity(id));
            run_remote_probe(&mut git_command("missing-remote-probe-program"))
        })
        .unwrap_err();
        assert!(error.is_cancelled());
    }

    #[test]
    fn partial_clone_filters_do_not_hide_fetch_urls_or_replace_the_first_push_url() {
        let root = tempfile::tempdir().unwrap();
        run_git_stdout(root.path(), &["init", "-q"]).unwrap();
        let repo = open_at(root.path()).unwrap();
        let address = "https://git.example.invalid/group/project.git";
        add_remote(&repo, "origin", address).unwrap();
        config_set_local(&repo, "remote.origin.promisor", "true").unwrap();
        config_set_local(&repo, "remote.origin.partialclonefilter", "blob:none").unwrap();
        for target in ["first destination", "second destination"] {
            run_git_stdout(
                root.path(),
                &["config", "--add", "remote.origin.pushurl", target],
            )
            .unwrap();
        }
        let remotes = list_remotes(&repo).unwrap();
        assert_eq!(remotes.len(), 1);
        assert_eq!(remotes[0].url.as_deref(), Some(address));
        assert_eq!(remotes[0].push_url.as_deref(), Some("first destination"));
    }

    #[test]
    fn remote_labels_respect_case_and_ignore_only_the_trailing_fetch_annotation() {
        let remotes = parse_remotes(
            "work\tone (fetch) [saved] (fetch) [tree:0]\r\n\
             Work\tfolder (push) (fetch)\r\n\
             origin\tbare name (fetch) [blob:none]\r\n\
             Work\tfolder (push) (push)\r\n\
             work\tdestination (push)\r\n\
             origin\tbare name (push)\r\n",
        );
        let entries: Vec<_> = remotes
            .iter()
            .map(|item| {
                (
                    item.name.as_str(),
                    item.url.as_deref(),
                    item.push_url.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            entries,
            [
                ("origin", Some("bare name"), None),
                ("work", Some("one (fetch) [saved]"), Some("destination")),
                ("Work", Some("folder (push)"), None),
            ]
        );
    }
}
