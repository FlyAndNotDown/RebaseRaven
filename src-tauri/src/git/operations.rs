use super::*;

mod rebase_messages;

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedCheckout {
    pub branch: Option<String>,
    pub head_id: Option<String>,
}

pub(super) fn verify_checkout(
    repo: &Repository,
    branch: Option<&str>,
    head: Option<&str>,
) -> AppResult<()> {
    if (branch.is_none() && head.is_none())
        || repo::checked_branch(repo)?.as_deref() != branch
        || repo::checked_revision(repo, "HEAD")?.as_deref() != head
    {
        return Err(AppError::StaleReview(
            "The checked-out branch or its tip changed. Review the operation again.",
        ));
    }
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedHead {
    pub branch: String,
    pub head_id: String,
}

impl ReviewedHead {
    pub(super) fn verify(&self, repo: &Repository) -> AppResult<()> {
        verify_checkout(repo, Some(&self.branch), Some(&self.head_id))
    }
}

pub fn reset_to_commit(
    repo: &mut Repository,
    spec: &str,
    mode: &str,
    expected: &ReviewedHead,
) -> AppResult<WorkspaceSnapshot> {
    let flag = reset_flag(mode)?;
    let oid = peel_commit(repo, spec)?.id;
    expected.verify(repo)?;
    run_git_stdout(workdir(repo)?, &["reset", flag, &oid])?;
    snapshot(repo)
}

pub(super) fn reset_flag(mode: &str) -> AppResult<&'static str> {
    match mode.trim() {
        "soft" => Ok("--soft"),
        "mixed" => Ok("--mixed"),
        "hard" => Ok("--hard"),
        "merge" => Ok("--merge"),
        "keep" => Ok("--keep"),
        _ => Err(AppError::msg(
            "Choose a reset mode: soft, mixed, hard, merge, or keep",
        )),
    }
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReplayAction {
    CherryPick,
    Revert,
}

pub fn replay_commit(
    repo: &mut Repository,
    spec: &str,
    action: ReplayAction,
    expected: &ReviewedCheckout,
) -> AppResult<WorkspaceSnapshot> {
    let commit = peel_commit(repo, spec)?;
    ensure_clean_for_replay(repo)?;
    let mut args = match action {
        ReplayAction::CherryPick => vec!["cherry-pick"],
        ReplayAction::Revert => vec!["revert", "--no-edit"],
    };
    if commit.is_merge() {
        args.extend(["-m", "1"]);
    }
    args.push(&commit.id);
    verify_checkout(
        repo,
        expected.branch.as_deref(),
        expected.head_id.as_deref(),
    )?;
    run_git_stdout(workdir(repo)?, &args).map_err(|err| operation_stop_error(repo, err))?;
    snapshot(repo)
}

pub fn rebase_plan(repo: &Repository, onto: &str) -> AppResult<Vec<RebaseCommit>> {
    ensure_rebase_ready(repo)?;
    let onto_id = peel_commit(repo, onto)?.id;
    commits_to_replay(repo, &onto_id)
}

impl ReviewedHead {
    fn verify_idle(&self, repo: &Repository) -> AppResult<()> {
        ensure_idle(repo)?;
        self.verify(repo)
    }

    pub fn rebase_onto(
        &self,
        repo: &mut Repository,
        onto: &str,
        upstream: Option<&str>,
    ) -> AppResult<WorkspaceSnapshot> {
        self.verify_idle(repo)?;
        let onto = onto.trim();
        if onto.is_empty() {
            return Err(AppError::msg("Choose a rebase target"));
        }
        // Pass the selected ref to Git itself, including its identity for hooks.
        // Git owns the dirty-worktree check and honors rebase.autoStash.
        let root = workdir(repo)?;
        let result = match upstream.map(str::trim).filter(|value| !value.is_empty()) {
            Some(old_base) => run_git_stdout(root, &["rebase", "--onto", onto, "--", old_base]),
            None => run_git_stdout(root, &["rebase", "--", onto]),
        };
        if let Err(err) = result {
            return Err(operation_stop_error(repo, err));
        }
        snapshot(repo)
    }

    pub fn rebase_interactive(
        &self,
        repo: &mut Repository,
        onto: &str,
        steps: &[RebaseStep],
    ) -> AppResult<WorkspaceSnapshot> {
        let onto_id = peel_commit(repo, onto)?.id;
        let commits = commits_to_replay(repo, &onto_id)?;
        if commits.is_empty() {
            return Err(AppError::msg("Nothing to rebase"));
        }
        let todo = rebase_todo(&commits, steps)?;
        self.verify_idle(repo)?;
        let result = run_interactive_rebase(workdir(repo)?, &onto_id, &todo);
        if let Err(err) = result {
            rebase_messages::save_on_pause(repo, steps)?;
            return Err(operation_stop_error(repo, err));
        }
        snapshot(repo)
    }

    pub fn merge_ref(&self, repo: &mut Repository, spec: &str) -> AppResult<WorkspaceSnapshot> {
        ensure_clean_for_replay(repo)?;
        let target = peel_commit(repo, spec)?.id;
        self.verify_idle(repo)?;
        run_git_stdout(workdir(repo)?, &["merge", "--no-edit", &target])
            .map_err(|err| operation_stop_error(repo, err))?;
        snapshot(repo)
    }
}

pub fn rebase_continue(repo: &mut Repository) -> AppResult<WorkspaceSnapshot> {
    rebase_control(repo, "--continue")
}

pub fn rebase_skip(repo: &mut Repository) -> AppResult<WorkspaceSnapshot> {
    rebase_control(repo, "--skip")
}

pub fn rebase_abort(repo: &mut Repository) -> AppResult<WorkspaceSnapshot> {
    rebase_control(repo, "--abort")
}

/// Finishes the current step. An edited `message` replaces the one git prepared.
pub fn operation_continue(
    repo: &mut Repository,
    message: Option<&str>,
) -> AppResult<WorkspaceSnapshot> {
    let command = operation_command(repo)?;
    let message = message.map(str::trim).filter(|value| !value.is_empty());
    if let Some(message) = message {
        if command == "rebase" {
            let body = format!("{message}\n");
            let git_dir = repo.path();
            if git_dir.join("rebase-merge").is_dir() {
                fs::write(git_dir.join("rebase-merge/message"), &body)?;
                fs::write(git_dir.join("MERGE_MSG"), &body)?;
            } else if git_dir.join("rebase-apply/rebasing").is_file() {
                fs::write(git_dir.join("rebase-apply/final-commit"), &body)?;
            } else {
                return Err(AppError::msg("No rebase is in progress"));
            }
        } else {
            // Commit the edited message with the original parent or author.
            // A multi-commit cherry-pick or revert still needs Git to advance
            // the sequencer, just as it would for an unedited continuation.
            commit(repo, message, false)?;
            if command == "merge" || !repo.path().join("sequencer/todo").is_file() {
                return snapshot(repo);
            }
        }
    }
    run_operation(repo, &[command, "--continue"], message)
}

pub fn operation_abort(repo: &mut Repository) -> AppResult<WorkspaceSnapshot> {
    let command = operation_command(repo)?;
    run_operation(repo, &[command, "--abort"], None)
}

fn operation_command(repo: &Repository) -> AppResult<&'static str> {
    let operation = git_operation(repo)
        .ok_or_else(|| AppError::msg("No merge, rebase, cherry-pick, or revert is in progress"))?;
    match operation.kind.as_str() {
        "rebase" => Ok("rebase"),
        "merge" => Ok("merge"),
        "cherry-pick" => Ok("cherry-pick"),
        "revert" => Ok("revert"),
        _ => Err(AppError::msg("No operation is in progress")),
    }
}

fn run_operation(
    repo: &mut Repository,
    args: &[&str],
    message: Option<&str>,
) -> AppResult<WorkspaceSnapshot> {
    let resumed = if matches!(args, ["rebase", "--continue" | "--skip"]) {
        rebase_messages::editor(repo, message)?
    } else {
        None
    };
    // Git recognizes ":" as a no-op editor on every platform.
    let editor = resumed
        .as_ref()
        .map_or(":", |(_, command)| command.as_str());
    let result = run_git_env(workdir(repo)?, args, &[("GIT_EDITOR", editor)]);
    match result {
        Ok(output) if output.status.success() => snapshot(repo),
        Ok(output) => Err(operation_stop_error(repo, git_output_error(output))),
        Err(err) => Err(operation_stop_error(repo, err)),
    }
}

pub(super) fn rebase_control(repo: &mut Repository, flag: &str) -> AppResult<WorkspaceSnapshot> {
    if rebase_progress(repo).is_none() {
        return Err(AppError::msg("No rebase is in progress"));
    }
    run_operation(repo, &["rebase", flag], None)
}

pub(super) fn commits_to_replay(repo: &Repository, onto: &str) -> AppResult<Vec<RebaseCommit>> {
    let range = format!("{onto}...HEAD");
    let root = workdir(repo)?;
    let bytes = run_git_stdout(
        root,
        &[
            "-c",
            "log.showSignature=false",
            "-c",
            "i18n.logOutputEncoding=utf-8",
            "log",
            "--reverse",
            "--topo-order",
            "--cherry-mark",
            "--right-only",
            "--no-merges",
            "--no-patch",
            "--no-notes",
            "--no-decorate",
            "-z",
            "--format=%m%x00%H%x00%s%x00%B",
            &range,
            "--",
        ],
    )?;
    let text = String::from_utf8_lossy(&bytes);
    let mut fields = text.split_terminator('\0');
    let mut commits = Vec::new();
    let mut equivalent = String::new();
    while let Some(mark) = fields.next() {
        let (Some(id), Some(summary), Some(message)) =
            (fields.next(), fields.next(), fields.next())
        else {
            return Err(AppError::msg("Could not read the rebase plan"));
        };
        if mark == "=" {
            equivalent.push_str(id);
            equivalent.push('\n');
        }
        commits.push(RebaseCommit {
            id: id.to_owned(),
            short_id: short_id(id),
            summary: summary.trim().to_owned(),
            message: message.trim().to_owned(),
        });
    }
    // Git skips patches already upstream but keeps commits that started empty.
    // diff-tree emits only the nonempty commits among these candidates.
    if !equivalent.is_empty() {
        let output = run_git_input(
            root,
            &[
                "diff-tree",
                "--stdin",
                "--root",
                "--no-renames",
                "--no-patch",
                "--format=%H",
            ],
            equivalent.as_bytes(),
        )?;
        let output = String::from_utf8_lossy(&output);
        let skip: HashSet<_> = output.lines().collect();
        commits.retain(|commit| !skip.contains(commit.id.as_str()));
    }
    Ok(commits)
}

pub(super) fn rebase_todo(commits: &[RebaseCommit], steps: &[RebaseStep]) -> AppResult<RebaseTodo> {
    if steps.len() != commits.len() {
        return Err(AppError::msg(
            "The rebase plan does not match the commits on this branch",
        ));
    }
    let mut remaining: HashMap<_, _> = commits
        .iter()
        .map(|commit| (commit.id.as_str(), commit))
        .collect();
    let mut has_pick = false;
    let mut lines = Vec::new();
    let mut messages = Vec::new();
    let mut squash_message = None;
    for step in steps {
        let action = step.action.trim().to_ascii_lowercase();
        if !matches!(
            action.as_str(),
            "pick" | "reword" | "squash" | "fixup" | "drop"
        ) {
            return Err(AppError::msg(format!("Unknown rebase action: {action}")));
        }
        if matches!(action.as_str(), "squash" | "fixup") && !has_pick {
            return Err(AppError::msg(
                "Squash and fixup need a picked or reworded commit before them",
            ));
        }
        let id = step.id.trim();
        let commit = remaining.remove(id).ok_or_else(|| {
            AppError::msg("The rebase plan does not match the commits on this branch")
        })?;
        has_pick |= action != "drop";
        let subject = commit.summary.replace(['\r', '\n'], " ");
        lines.push(format!("{action} {id} {subject}"));
        // Git opens the editor once for a whole squash chain. Neither fixup
        // nor drop ends it, and each squash replaces the combined message.
        if matches!(action.as_str(), "pick" | "reword") {
            messages.extend(squash_message.take());
        }
        if matches!(action.as_str(), "reword" | "squash") {
            let message = step.message.trim();
            if message.is_empty() {
                return Err(AppError::msg("Reword and squash need a commit message"));
            }
            if action == "squash" {
                squash_message = Some(message.to_owned());
            } else {
                messages.push(message.to_owned());
            }
        }
    }
    messages.extend(squash_message);
    if !has_pick {
        return Err(AppError::msg(
            "Dropping every commit leaves nothing to rebase",
        ));
    }
    Ok(RebaseTodo { lines, messages })
}

pub(super) struct RebaseTodo {
    lines: Vec<String>,
    messages: Vec<String>,
}

fn run_interactive_rebase(root: &Path, onto: &str, todo: &RebaseTodo) -> AppResult<()> {
    let scratch = tempfile::Builder::new()
        .prefix("rebaseraven-rebase-")
        .tempdir()?;
    let sequence = sequence_editor(scratch.path(), &todo.lines)?;
    let message = message_editor(scratch.path(), &todo.messages)?;
    let output = run_git_env(
        root,
        &["rebase", "-i", onto],
        &[
            ("GIT_SEQUENCE_EDITOR", sequence.as_str()),
            ("GIT_EDITOR", message.as_str()),
        ],
    )?;
    if output.status.success() {
        return Ok(());
    }
    Err(git_output_error(output))
}

fn sequence_editor(scratch: &Path, lines: &[String]) -> AppResult<String> {
    let mut body = lines.join("\n");
    body.push('\n');
    fs::write(scratch.join("todo"), body)?;
    write_editor(
        scratch,
        "sequence-editor",
        r#"cp "$dir/todo" "$1""#,
        r#"Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'todo') -Destination $dest -Force"#,
    )
}

fn message_editor(scratch: &Path, messages: &[String]) -> AppResult<String> {
    for (index, message) in messages.iter().enumerate() {
        let mut body = message.trim().to_string();
        body.push('\n');
        fs::write(scratch.join(format!("msg-{index}")), body)?;
    }
    fs::write(scratch.join("counter"), "0")?;
    write_editor(
        scratch,
        "message-editor",
        r#"n=$(cat "$dir/counter")
case "$n" in ''|*[!0-9]*) exit 1;; esac
cp "$dir/msg-$n" "$1"
echo $((n + 1)) > "$dir/counter""#,
        r#"$counter = Join-Path $PSScriptRoot 'counter'
$n = Get-Content -LiteralPath $counter -Raw
if ($n -notmatch '^[0-9]+$') { exit 1 }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "msg-$n") -Destination $dest -Force
Set-Content -LiteralPath $counter -Value ([int]$n + 1) -NoNewline -Encoding ASCII"#,
    )
}

// Git treats exit code zero as approval to use the edited file. Stop on the
// first failed read or copy, before advancing any commit message counter.
fn write_editor(scratch: &Path, name: &str, shell: &str, powershell: &str) -> AppResult<String> {
    if cfg!(windows) {
        let script = scratch.join(format!("{name}.ps1"));
        fs::write(
            &script,
            format!("$ErrorActionPreference = 'Stop'\n$dest = $args[-1]\n{powershell}\n"),
        )?;
        Ok(format!(
            "powershell.exe -NoProfile -ExecutionPolicy Bypass -File {}",
            crate::locate::quote_shell(&script.to_string_lossy())
        ))
    } else {
        let script = scratch.join(name);
        fs::write(
            &script,
            format!("#!/bin/sh\nset -eu\ndir=$(dirname \"$0\")\n{shell}\n"),
        )?;
        Ok(unix_editor_command(&script))
    }
}

fn unix_editor_command(script: &Path) -> String {
    // `/bin/sh script` reads the file, so this still works when the temp
    // directory is mounted `noexec`, and the quotes survive paths with spaces.
    format!(
        "/bin/sh {}",
        crate::locate::quote_shell(&script.to_string_lossy())
    )
}

#[cfg(test)]
pub(super) fn make_executable(path: &Path) -> AppResult<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(path)?.permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions)?;
    }
    let _ = path;
    Ok(())
}

pub(super) fn rebase_progress(repo: &Repository) -> Option<RebaseProgress> {
    let git_dir = repo.path();
    let merge = git_dir.join("rebase-merge");
    let (dir, step, total) = if merge.is_dir() {
        (merge, "msgnum", "end")
    } else {
        // Plain `git am` also uses rebase-apply, without the rebasing marker.
        let apply = git_dir.join("rebase-apply");
        if !apply.join("rebasing").is_file() {
            return None;
        }
        (apply, "next", "last")
    };
    let read = |name: &str| {
        fs::read_to_string(dir.join(name))
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    Some(RebaseProgress {
        onto: read("onto"),
        head_name: read("head-name").map(|name| {
            name.strip_prefix("refs/heads/")
                .or_else(|| name.strip_prefix("refs/remotes/"))
                .unwrap_or(&name)
                .to_string()
        }),
        step: read(step).and_then(|value| value.parse().ok()),
        total: read(total).and_then(|value| value.parse().ok()),
    })
}

pub(super) fn git_operation(repo: &Repository) -> Option<GitOperation> {
    operation_with_progress(repo, rebase_progress(repo).as_ref())
}

pub(super) fn operation_with_progress(
    repo: &Repository,
    rebase: Option<&RebaseProgress>,
) -> Option<GitOperation> {
    let git_dir = repo.path();
    if let Some(rebase) = rebase {
        let message = rebase_messages::paused_message(repo)
            .or_else(|| read_commit_message(repo, "rebase-merge/message"))
            .or_else(|| {
                // The apply backend has already removed the patch and comments.
                // A leading '#' in this file is part of the actual message.
                fs::read_to_string(git_dir.join("rebase-apply/final-commit"))
                    .ok()
                    .map(|text| text.trim().to_owned())
                    .filter(|text| !text.is_empty())
            })
            .or_else(|| read_commit_message(repo, "MERGE_MSG"));
        return Some(GitOperation {
            kind: "rebase".to_string(),
            head_name: rebase.head_name.clone(),
            onto: rebase.onto.clone(),
            step: rebase.step,
            total: rebase.total,
            message,
        });
    }
    let marker = [
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ]
    .into_iter()
    .find(|(name, _)| git_dir.join(name).is_file());
    let marker = marker?;
    let onto = fs::read_to_string(git_dir.join(marker.0))
        .ok()
        .map(|value| value.trim().chars().take(7).collect())
        .filter(|value: &String| !value.is_empty());
    Some(GitOperation {
        kind: marker.1.to_string(),
        head_name: None,
        onto,
        step: None,
        total: None,
        message: read_commit_message(repo, "MERGE_MSG"),
    })
}

/// Git writes its conflict list using the last configured comment prefix.
/// Query both aliases in config order only when a prepared message exists.
fn read_commit_message(repo: &Repository, relative: &str) -> Option<String> {
    let text = fs::read_to_string(repo.path().join(relative)).ok()?;
    let config = run_git_stdout(
        repo.workdir(),
        &[
            "config",
            "--null",
            "--get-regexp",
            r"^core\.comment(char|string)$",
        ],
    )
    .unwrap_or_default();
    let prefix = std::str::from_utf8(&config)
        .ok()
        .and_then(|entries| entries.split_terminator('\0').next_back())
        .and_then(|entry| entry.split_once('\n'))
        .map(|(_, value)| value)
        .filter(|value| !value.is_empty())
        .unwrap_or("#");
    clean_prepared_message(&text, prefix)
}

fn clean_prepared_message(text: &str, prefix: &str) -> Option<String> {
    let automatic = prefix.eq_ignore_ascii_case("auto");
    let prefix = if automatic { "#" } else { prefix };
    let scissors = format!("{prefix} ------------------------ >8");
    let mut kept: Vec<&str> = text
        .lines()
        .take_while(|line| !line.starts_with(&scissors))
        .filter(|line| automatic || !line.starts_with(prefix))
        .collect();
    // In auto mode Git chooses an unused marker when editing, but the
    // prepared file already contains a '#' conflict footer. Only remove
    // the trailing heading and its tab-indented paths, not authored headings.
    if automatic {
        if let Some(heading) = kept.iter().rposition(|line| !line.starts_with("#\t")) {
            if heading + 1 < kept.len()
                && kept[heading].starts_with("# ")
                && kept[heading].ends_with(':')
                && (heading == 0 || kept[heading - 1].is_empty())
            {
                kept.truncate(heading);
            }
        }
    }
    let message = kept.join("\n").trim().to_string();
    (!message.is_empty()).then_some(message)
}

fn ensure_idle(repo: &Repository) -> AppResult<()> {
    if git_operation(repo).is_some() {
        return Err(AppError::msg("Finish or abort the current operation first"));
    }
    Ok(())
}

fn ensure_rebase_ready(repo: &Repository) -> AppResult<()> {
    ensure_idle(repo)?;
    if symbolic_branch(repo).is_none() || head_oid(repo).is_none() {
        return Err(AppError::msg("Rebase needs a checked-out branch"));
    }
    Ok(())
}

pub(super) fn operation_stop_error(repo: &Repository, err: AppError) -> AppError {
    if err.is_cancelled() {
        return err;
    }
    let Some(operation) = git_operation(repo) else {
        return err;
    };
    let name = match operation.kind.as_str() {
        "merge" => "Merge",
        "cherry-pick" => "Cherry-pick",
        "revert" => "Revert",
        _ => "Rebase",
    };
    AppError::msg(format!(
        "{name} stopped with conflicts. Resolve them on Changes, then continue or abort.\n{err}"
    ))
}

pub fn write_commit_patch(repo: &Repository, spec: &str, dest: &str) -> AppResult<()> {
    use std::io::Seek;

    if dest.trim().is_empty() {
        return Err(AppError::msg("A patch path is required"));
    }
    let commit = peel_commit(repo, spec)?;
    // By default format-patch skips merges and walks back to a different commit.
    // Match the first-parent comparison used by the commit details view.
    let mut args = vec!["format-patch", "-1", "--stdout", "--no-walk"];
    if commit.is_merge() {
        args.extend(["--no-max-parents", "--diff-merges=first-parent"]);
    }
    args.extend([commit.id.as_str(), "--"]);

    // Keep large patches out of memory and leave the destination intact if Git fails.
    let mut patch = tempfile::tempfile()?;
    run_git_progress_output(workdir(repo)?, &args, patch.try_clone()?, |_| {})?;
    if patch.metadata()?.len() == 0 {
        return Err(AppError::msg("Git produced an empty patch"));
    }
    patch.rewind()?;
    std::io::copy(&mut patch, &mut fs::File::create(dest)?)?;
    Ok(())
}

pub fn apply_patch(repo: &mut Repository, patch_path: &str) -> AppResult<WorkspaceSnapshot> {
    let path = Path::new(patch_path);
    if !path.is_file() {
        return Err(AppError::msg("Patch file was not found"));
    }
    let path = std::path::absolute(path)?;
    let mail = is_mail_patch(fs::File::open(&path)?)?;
    let root = workdir(repo)?;
    let path = path.to_string_lossy();
    if mail {
        ensure_clean_for_replay(repo)?;
        run_git_stdout(root, &["am", "--3way", "--", &path])?;
    } else {
        // --3way implies --index. A file saved and restored byte-for-byte can
        // still have stale stat data. Refresh it without staging local edits.
        run_git_stdout(root, &["update-index", "-q", "--refresh"])?;
        run_git_stdout(root, &["apply", "--3way", "--", &path])?;
    }
    snapshot(repo)
}

fn is_mail_patch(input: impl Read) -> AppResult<bool> {
    let mut header = Vec::new();
    input.take(2048).read_to_end(&mut header)?;
    if header.is_empty() {
        return Err(AppError::msg("Patch file is empty"));
    }
    let header = header.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&header);
    Ok(header
        .split(|&byte| byte == b'\n')
        .any(|line| line.starts_with(b"From ")))
}

pub(super) fn ensure_clean_for_replay(repo: &Repository) -> AppResult<()> {
    let status = status_snapshot(repo)?;
    if !status.staged.is_empty() || status.unstaged.iter().any(|file| file.kind != "untracked") {
        return Err(AppError::msg("Commit or stash your changes first"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    fn editor_repo(prefix: &str) -> tempfile::TempDir {
        let scratch = tempfile::Builder::new().prefix(prefix).tempdir().unwrap();
        super::run_git_stdout(scratch.path(), &["init", "-q"]).unwrap();
        scratch
    }

    fn run_editor(dir: &Path, editor: &str) -> bool {
        // Let Git invoke the editor with the platform's actual shell quoting.
        super::run_git_env(
            dir,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--no-gpg-sign",
                "--allow-empty",
                "-m",
                "original",
                "--edit",
            ],
            &[("GIT_EDITOR", editor)],
        )
        .unwrap()
        .status
        .success()
    }

    #[test]
    fn automatic_comments_preserve_authored_hash_lines() {
        let body = "#12 Title\n\n# Heading\n#\tExample";
        assert_eq!(
            super::clean_prepared_message(body, "auto").as_deref(),
            Some(body)
        );
    }

    #[test]
    fn prepared_messages_preserve_non_comment_headings_and_stop_at_scissors() {
        let body = "#42 Update\r\n// note\r\n\r\n# heading\r\n// ------------------------ >8 ------------------------\r\npatch";
        assert_eq!(
            super::clean_prepared_message(body, "//").as_deref(),
            Some("#42 Update\n\n# heading")
        );
        assert_eq!(
            super::clean_prepared_message("# Conflicts:\n#\tfile\n", "#"),
            None
        );
    }

    #[test]
    fn sequence_editor_reports_a_missing_plan_to_git() {
        let scratch = editor_repo("plan 'one' ");
        let dir = scratch.path();
        let editor = super::sequence_editor(dir, &["pick abc123".into()]).unwrap();
        assert!(run_editor(dir, &editor));
        std::fs::remove_file(dir.join("todo")).unwrap();
        assert!(!run_editor(dir, &editor));
    }

    #[test]
    fn message_editor_keeps_failed_messages_pending() {
        let scratch = editor_repo("messages [one] ");
        let dir = scratch.path();
        let editor = super::message_editor(dir, &["first".into(), "second".into()]).unwrap();
        assert!(run_editor(dir, &editor));
        std::fs::remove_file(dir.join("msg-1")).unwrap();
        assert!(!run_editor(dir, &editor));
        assert_eq!(
            std::fs::read_to_string(dir.join("counter")).unwrap().trim(),
            "1"
        );
        std::fs::write(dir.join("msg-1"), "second\n").unwrap();
        assert!(run_editor(dir, &editor));
        let log = super::run_git_stdout(dir, &["log", "--format=%s"]).unwrap();
        assert_eq!(
            String::from_utf8_lossy(&log).lines().collect::<Vec<_>>(),
            ["second", "first"]
        );
    }

    #[test]
    fn mail_patch_detection_reads_only_the_header() {
        let bytes = [b'x'; 8192];
        let mut input = &bytes[..];
        assert!(!super::is_mail_patch(&mut input).unwrap());
        assert_eq!(input.len(), bytes.len() - 2048);
        assert!(super::is_mail_patch(&b"\xef\xbb\xbfFrom abc\n"[..]).unwrap());
        assert!(super::is_mail_patch(&b"preamble\nFrom abc\n"[..]).unwrap());
        assert!(!super::is_mail_patch(&b"diff --git a/x b/x\n+From abc\n"[..]).unwrap());
    }

    #[test]
    fn runs_editor_scripts_through_the_shell() {
        assert_eq!(
            super::unix_editor_command(Path::new("/tmp/rebaseraven/message-editor")),
            "/bin/sh '/tmp/rebaseraven/message-editor'"
        );
        assert_eq!(
            super::unix_editor_command(Path::new("/tmp/my dir/script")),
            "/bin/sh '/tmp/my dir/script'"
        );
    }
}
