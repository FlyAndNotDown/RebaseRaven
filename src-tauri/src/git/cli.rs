use super::*;
use crate::command_io::{read_bounded_bytes, read_record, CaptureLimits, OwnedChild, Record};
use crate::locate::Tool::Git;

use crate::activity::current_cancel;
use crate::diagnostics::{self, Capture, Code, CommandOutput, CommandTrace, LoggedChild, Status};
use crate::error::GIT_BACKGROUND_TIMEOUT as BACKGROUND_TIMEOUT;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Instant;

const MAX_DIAGNOSTIC_BYTES: usize = 64 * 1024;
const MAX_PROGRESS_LINES: usize = 8;

thread_local! {
    static BACKGROUND: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Runs `f` with prompts turned off: no askpass dialog, no ssh passphrase
/// prompt, and no credential-manager window, so work nobody asked for fails
/// quietly instead of interrupting.
pub fn with_background<T>(background: bool, f: impl FnOnce() -> T) -> T {
    if !background || BACKGROUND.get() {
        return f();
    }
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            BACKGROUND.set(false);
        }
    }
    BACKGROUND.set(true);
    let _reset = Reset;
    f()
}

/// Streams take ownership of stdout. Keep a separate handle so closing a view
/// can interrupt a read even when its worker is waiting for the first byte.
#[derive(Default)]
pub(super) struct ReadProcesses {
    closed: AtomicBool,
    children: Mutex<Vec<std::sync::Weak<Mutex<LoggedChild>>>>,
}

impl ReadProcesses {
    pub(super) fn active(&self) -> AppResult<()> {
        if self.closed.load(Ordering::Acquire) {
            Err(AppError::cancelled())
        } else {
            Ok(())
        }
    }

    pub(super) fn track(&self, child: LoggedChild) -> AppResult<Arc<Mutex<LoggedChild>>> {
        let mut children = self.children.lock().unwrap_or_else(|e| e.into_inner());
        self.active()?;
        let child = Arc::new(Mutex::new(child));
        children.retain(|entry| entry.strong_count() > 0);
        children.push(Arc::downgrade(&child));
        Ok(child)
    }

    pub(super) fn wait_checked(&self, child: &Mutex<LoggedChild>, failure: &str) -> AppResult<()> {
        self.wait_until(child, |child| child.try_wait_checked(failure))
    }

    pub(super) fn wait_until(
        &self,
        child: &Mutex<LoggedChild>,
        poll: impl Fn(&mut LoggedChild) -> AppResult<bool>,
    ) -> AppResult<()> {
        // EOF can precede exit. Release the handle between checks so close()
        // can still interrupt the process even after the last byte arrived.
        let mut delay = Duration::from_micros(50);
        loop {
            self.active()?;
            let done = poll(&mut child.lock().unwrap_or_else(|err| err.into_inner()));
            self.active()?;
            if done? {
                return Ok(());
            }
            thread::sleep(delay);
            delay = (delay * 2).min(Duration::from_millis(10));
        }
    }

    /// Read a complete result or return None once it exceeds the byte limit.
    /// Keep stdout outside the child lock so a closed view can interrupt a read.
    pub(super) fn read_bounded(
        &self,
        root: &Path,
        args: &[&str],
        limit: u64,
        failure: &str,
    ) -> AppResult<Option<Vec<u8>>> {
        self.active()?;
        self.read_result(spawn_git_stdout(root, args)?, limit, failure)
    }

    /// Feed stdin outside the process lock. Both pipes can fill, and closing a
    /// reader must still interrupt a command blocked on either end.
    pub(super) fn read_with_input(
        &self,
        root: &Path,
        args: &[&str],
        input: &[u8],
        limit: u64,
        failure: &str,
    ) -> AppResult<Option<Vec<u8>>> {
        use std::io::Write;

        self.active()?;
        let mut child = spawn_git_stream(root, args, &[], Stdio::piped())?;
        let mut stdin = child.take_stdin().expect("piped Git input");
        thread::scope(move |scope| {
            let writer =
                thread::Builder::new().spawn_scoped(scope, move || stdin.write_all(input))?;
            // Drop or stop the child before joining the writer on early return.
            let bytes = self.read_result(child, limit, failure)?;
            let sent = writer
                .join()
                .map_err(|_| AppError::msg("Git input writer failed"))?;
            if bytes.is_some() {
                sent?;
            }
            Ok(bytes)
        })
    }

    fn read_result(
        &self,
        mut child: LoggedChild,
        limit: u64,
        failure: &str,
    ) -> AppResult<Option<Vec<u8>>> {
        let reader = child.stdout.take().expect("piped Git output");
        let child = self.track(child)?;
        let bytes = read_bounded_bytes(reader, limit)?;
        self.active()?;
        if bytes.is_none() {
            child
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .finish_preview();
        } else {
            self.wait_checked(&child, failure)?;
        }
        Ok(bytes)
    }

    pub(super) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        let children =
            std::mem::take(&mut *self.children.lock().unwrap_or_else(|e| e.into_inner()));
        for child in children.into_iter().filter_map(|weak| weak.upgrade()) {
            child.lock().unwrap_or_else(|e| e.into_inner()).cancel();
        }
    }
}

/// Keep the caller's error messages for tool-specific output formats. The
/// logged child owns cleanup on early return, including read failures.
pub(super) fn read_git_response(
    mut child: LoggedChild,
    limit: u64,
    failure: &str,
    overflow: &str,
) -> AppResult<Vec<u8>> {
    let stdout = child.stdout.take().expect("piped Git output");
    let bytes = read_bounded_bytes(stdout, limit)?.ok_or_else(|| AppError::msg(overflow))?;
    if !child.wait()?.success() {
        return Err(AppError::msg(failure));
    }
    Ok(bytes)
}

pub(super) fn git_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    crate::platform::background_command(program)
}

fn git_subcommand<'a, 'b>(mut tail: &'a [&'b str]) -> &'a [&'b str] {
    while let Some((arg, rest)) = tail.split_first() {
        match *arg {
            "-c" | "-C" => tail = rest.get(1..).unwrap_or_default(),
            "--no-optional-locks"
            | "--literal-pathspecs"
            | "--no-literal-pathspecs"
            | "--no-pager" => tail = rest,
            _ => break,
        }
    }
    tail
}

fn configure_git_args(command: &mut Command, root: Option<&Path>, args: &[&str]) -> AppResult<()> {
    #[cfg(any(windows, test))]
    {
        #[cfg(test)]
        let force_helper = std::env::var_os("REBASERAVEN_GIT_SUBMODULE_TRANSPORT_TEST").is_some();
        #[cfg(not(test))]
        let force_helper = false;
        let tail = git_subcommand(args);
        if (cfg!(windows) || force_helper) && tail.first() == Some(&"submodule") {
            // Prefer a public native builtin. Legacy Git uses a shell wrapper;
            // dispatch to that wrapper's native helper so MSYS cannot reinterpret
            // paths, quotes or backslashes. Preserve its transport policy too.
            let mut probe = git_command(command.get_program());
            if let Some(root) = root {
                probe.current_dir(root);
            }
            probe.arg("--list-cmds=builtins").stdin(Stdio::null());
            let mut trace = CommandTrace::new(Code::GitMetadata, &probe);
            let output = probe
                .output()
                .map_err(|error| git_start_error(probe.get_program(), error));
            trace.output(&output);
            let output = output?;
            if !output.status.success() {
                return Err(git_output_error(output));
            }
            let builtins = String::from_utf8_lossy(&output.stdout);
            let public = !force_helper
                && builtins
                    .split_ascii_whitespace()
                    .any(|verb| verb == "submodule");
            let helper = builtins
                .split_ascii_whitespace()
                .any(|verb| verb == "submodule--helper");
            if !public && !helper {
                return Err(AppError::msg("This Git installation has no native submodule command. Update Git before managing submodules."));
            }
            if let Some(root) = root {
                command.arg("-C").arg(root);
            }
            let offset = args.len() - tail.len();
            command
                .args(&args[..offset])
                .arg(if public {
                    "submodule"
                } else {
                    "submodule--helper"
                })
                .args(&tail[1..]);
            if !public {
                command.env("GIT_PROTOCOL_FROM_USER", "0");
            }
            return Ok(());
        }
    }
    if let Some(root) = root {
        command.arg("-C").arg(root);
    }
    command.args(args);
    Ok(())
}

fn diagnostic_code(subcommand: &[&str], background: bool) -> Code {
    let Some((&verb, rest)) = subcommand.split_first() else {
        return Code::GitMetadata;
    };
    match verb {
        "status" => Code::GitStatus,
        "diff" => Code::GitDiff,
        "log" | "show" => Code::GitHistory,
        "fetch" if background => Code::GitBackgroundFetch,
        "fetch" => Code::GitFetch,
        "pull" => Code::GitPull,
        "push" => Code::GitPush,
        "clone" => Code::GitClone,
        "commit" => Code::GitCommit,
        "add" | "rm" | "apply" => Code::GitStage,
        "branch" | "tag" if rest.contains(&"--") => Code::GitWorkspace,
        "remote" if matches!(rest.first(), Some(&"add" | &"set-url" | &"remove")) => {
            Code::GitWorkspace
        }
        "worktree" if matches!(rest.first(), Some(&"add" | &"remove" | &"prune")) => {
            Code::GitWorkspace
        }
        "checkout" | "switch" | "restore" | "reset" | "clean" | "merge" | "rebase" | "revert"
        | "cherry-pick" | "mv" | "submodule" | "update-ref" => Code::GitWorkspace,
        "stash" if !matches!(rest.first(), Some(&"list" | &"show")) => Code::GitStash,
        _ => Code::GitMetadata,
    }
}

fn accepts_exit_one(subcommand: &[&str]) -> bool {
    match subcommand {
        ["check-ignore", ..] => true,
        ["diff", args @ ..] => args
            .iter()
            .take_while(|arg| **arg != "--")
            .any(|arg| matches!(*arg, "--no-index" | "--exit-code" | "--quiet")),
        _ => false,
    }
}

fn trace_command(command: &Command, args: &[&str], background: bool) -> CommandTrace {
    let subcommand = git_subcommand(args);
    let mut trace = CommandTrace::new(diagnostic_code(subcommand, background), command);
    if accepts_exit_one(subcommand) {
        trace.accept_exit_code(1);
    }
    trace
}

pub(super) fn run_git(root: &Path, args: &[&str]) -> AppResult<std::process::Output> {
    run_git_env(root, args, &[])
}

pub(super) fn run_git_env(
    root: &Path,
    args: &[&str],
    env: &[(&str, &str)],
) -> AppResult<std::process::Output> {
    git_output(root, args, env, None)
}

pub(super) fn run_git_probe(
    root: &Path,
    args: &[&str],
    deadline: Instant,
    limits: CaptureLimits,
) -> AppResult<std::process::Output> {
    git_output(root, args, &[], Some((deadline, limits)))
}

fn git_output(
    root: &Path,
    args: &[&str],
    env: &[(&str, &str)],
    bounded: Option<(Instant, CaptureLimits)>,
) -> AppResult<std::process::Output> {
    let git = require_git()?;
    let mut command = git_command(git);
    configure_git_args(&mut command, Some(root), args)?;
    command.env("GIT_TERMINAL_PROMPT", "0");
    command.envs(env.iter().copied());
    let mut trace = trace_command(&command, args, BACKGROUND.get());
    let output = match bounded {
        Some((deadline, limits)) => limits.run(&mut command, deadline, git_start_error),
        None => command
            .output()
            .map_err(|err| git_start_error(command.get_program(), err)),
    };
    trace.output(&output);
    output
}

/// Runs git with `input` on stdin and returns the raw output, including a
/// non-zero status. `git check-ignore` uses exit code 1 when nothing matches.
pub(super) fn run_git_input_output(
    root: &Path,
    args: &[&str],
    input: &[u8],
) -> AppResult<std::process::Output> {
    let git = require_git()?;
    let mut command = git_command(git);
    configure_git_args(&mut command, Some(root), args)?;
    command.env("GIT_TERMINAL_PROMPT", "0");
    let mut trace = trace_command(&command, args, false);
    let output = crate::command_io::output_with_input(&mut command, input, git_start_error);
    trace.output(&output);
    output
}

/// Runs git with `input` on stdin, so messages and path lists never hit the
/// command-line length limit or need quoting.
pub(super) fn run_git_input(root: &Path, args: &[&str], input: &[u8]) -> AppResult<Vec<u8>> {
    let output = run_git_input_output(root, args, input)?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    Err(git_output_error(output))
}

/// Runs a git command that takes pathspecs, passing them NUL-separated on
/// stdin and matching them literally.
pub(super) fn run_git_pathspecs(
    root: &Path,
    args: &[&str],
    paths: &[String],
) -> AppResult<Vec<u8>> {
    let mut argv = vec!["--literal-pathspecs"];
    argv.extend_from_slice(args);
    argv.extend_from_slice(&["--pathspec-from-file=-", "--pathspec-file-nul"]);
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    run_git_input(root, &argv, &input)
}

pub(super) fn run_git_ok_progress(
    root: &Path,
    args: &[&str],
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    run_git_progress(Some(root), args, on_progress)
}

pub(super) fn run_git_progress(
    root: Option<&Path>,
    args: &[&str],
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    run_git_progress_stdin(root, args, None, on_progress)
}

pub(super) fn run_git_file_progress(
    root: &Path,
    args: &[&str],
    input: fs::File,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    run_git_progress_stdin(Some(root), args, Some(input), on_progress)
}

fn run_git_progress_stdin(
    root: Option<&Path>,
    args: &[&str],
    input: Option<fs::File>,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    run_git_progress_io(root, args, input, None, on_progress)
}

pub(super) fn run_git_progress_output(
    root: &Path,
    args: &[&str],
    output: fs::File,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    run_git_progress_io(Some(root), args, None, Some(output), on_progress)
}

fn run_git_progress_io(
    root: Option<&Path>,
    args: &[&str],
    input: Option<fs::File>,
    output: Option<fs::File>,
    mut on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    let timer = Instant::now();
    let background = BACKGROUND.get();
    let start_error = |error: &AppError| {
        let code = diagnostic_code(git_subcommand(args), background);
        diagnostics::record_cli_start_error(code, args, timer, error);
    };
    let git = require_git().inspect_err(start_error)?;
    let mut command = git_command(git);
    configure_git_args(&mut command, root, args).inspect_err(start_error)?;
    command.env("GIT_TERMINAL_PROMPT", "0");
    command
        .stdin(input.map_or_else(Stdio::null, Stdio::from))
        .stdout(output.map_or_else(Stdio::piped, Stdio::from))
        .stderr(Stdio::piped());
    let scope = current_cancel();
    if background {
        command.env("GIT_ASKPASS", "");
        command.env("SSH_ASKPASS", "");
        command.env("SSH_ASKPASS_REQUIRE", "never");
        command.env("GCM_INTERACTIVE", "never");
    } else {
        for (key, value) in crate::askpass::git_env(scope.as_ref().map(|(id, _)| id.as_str())) {
            command.env(key, value);
        }
    }
    let mut trace = trace_command(&command, args, background);
    let mut capture = ProgressCapture::default();
    let lfs_transfer = matches!(args, ["lfs", "fetch" | "pull" | "push" | "checkout", ..]);
    let result = run_progress_command(
        &mut command,
        lfs_transfer,
        scope.map(|(_, token)| token),
        background.then_some(ProgressLimits::BACKGROUND),
        &mut on_progress,
        Some(&mut capture),
    );
    trace.finish(
        Status::of(&result),
        CommandOutput {
            status: capture.status,
            stdout: &capture.stdout,
            stderr: capture.stderr.as_bytes(),
        },
        result.as_ref().err(),
    );
    result
}

#[derive(Clone, Copy)]
struct ProgressLimits {
    idle: Duration,
    total: Duration,
}

impl ProgressLimits {
    const BACKGROUND: Self = Self {
        idle: Duration::from_secs(120),
        total: Duration::from_secs(15 * 60),
    };
}

const PROGRESS_POLL: Duration = Duration::from_millis(30);
const CANCEL_GRACE: Duration = Duration::from_millis(100);
const STOP_DRAIN_TIMEOUT: Duration = Duration::from_secs(1);

struct ProgressReader<R> {
    pipe: R,
    activity: Arc<AtomicU64>,
}

impl<R: Read> Read for ProgressReader<R> {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        let read = self.pipe.read(bytes)?;
        if read > 0 {
            self.activity.fetch_add(read as u64, Ordering::Relaxed);
        }
        Ok(read)
    }
}

enum ProgressEvent {
    Line(String),
    LfsProgress(String),
    StderrDone,
    StdoutDone(Vec<u8>),
}

#[derive(Clone, Copy)]
enum ProgressStop {
    Cancelled,
    TimedOut,
}

#[derive(Default)]
struct ProgressCapture {
    status: Option<std::process::ExitStatus>,
    stdout: Vec<u8>,
    stderr: String,
}

fn run_progress_command(
    command: &mut Command,
    lfs_transfer: bool,
    cancel: Option<Arc<AtomicBool>>,
    limits: Option<ProgressLimits>,
    on_progress: &mut (impl FnMut(&str) + Send),
    capture: Option<&mut ProgressCapture>,
) -> AppResult<()> {
    if cancel
        .as_ref()
        .is_some_and(|token| token.load(Ordering::Relaxed))
    {
        return Err(AppError::cancelled());
    }
    if lfs_transfer {
        command.env("GIT_LFS_FORCE_PROGRESS", "1");
    }
    let (child, tree) = if limits.is_some() {
        let (child, tree) = crate::platform::spawn_probe_command(command)
            .map_err(|err| git_start_error(command.get_program(), err))?;
        (child, Some(tree))
    } else {
        let child = command
            .spawn()
            .map_err(|err| git_start_error(command.get_program(), err))?;
        (child, None)
    };
    let mut process = OwnedChild::new(child, tree);
    let started = Instant::now();
    let activity = Arc::new(AtomicU64::new(0));
    let stdout = process.child.stdout.take();
    let stderr = process.child.stderr.take();
    let mut stdout_done = stdout.is_none();
    let mut stderr_done = stderr.is_none();
    let (tx, rx) = mpsc::sync_channel::<ProgressEvent>(64);

    let stderr_thread = stderr.map(|pipe| {
        let tx = tx.clone();
        let activity = activity.clone();
        thread::spawn(move || {
            let mut reader = BufReader::new(ProgressReader { pipe, activity });
            let mut buf = Vec::new();
            while read_progress_line(&mut reader, &mut buf).unwrap_or(0) > 0 {
                let line = String::from_utf8_lossy(&buf);
                if !line.trim().is_empty()
                    && tx.send(ProgressEvent::Line(line.into_owned())).is_err()
                {
                    return;
                }
            }
            let _ = tx.send(ProgressEvent::StderrDone);
        })
    });
    let stdout_thread = stdout.map(|pipe| {
        let tx = tx.clone();
        let activity = activity.clone();
        thread::spawn(move || {
            let mut reader = ProgressReader { pipe, activity };
            let bytes = if lfs_transfer {
                lfs_stdout(&mut reader, &tx)
            } else {
                read_diagnostic(&mut reader, |_| {})
            }
            .unwrap_or_default();
            let _ = tx.send(ProgressEvent::StdoutDone(bytes));
        })
    });
    drop(tx);

    let mut logs = VecDeque::new();
    let mut stdout_bytes = Vec::new();
    let mut diagnostic_stderr = Capture::default();
    let mut seen_activity = 0;
    let mut last_activity = started;
    let mut stopped = None;
    let mut stopped_at = None;
    let mut force_at = None;
    let status = loop {
        let now = Instant::now();
        let bytes = activity.load(Ordering::Relaxed);
        if bytes != seen_activity {
            seen_activity = bytes;
            last_activity = now;
        }
        if stopped.is_none() {
            let reason = if cancel
                .as_ref()
                .is_some_and(|token| token.load(Ordering::Relaxed))
            {
                Some(ProgressStop::Cancelled)
            } else if limits.is_some_and(|limits| {
                now.duration_since(started) >= limits.total
                    || now.duration_since(last_activity) >= limits.idle
            }) {
                Some(ProgressStop::TimedOut)
            } else {
                None
            };
            if let Some(reason) = reason {
                // Git knows which locks belong to it. File timestamps cannot
                // distinguish them from those of a concurrent writer.
                if matches!(reason, ProgressStop::Cancelled)
                    && crate::platform::request_process_tree_exit(process.child.id())
                {
                    force_at = Some(now + CANCEL_GRACE);
                } else {
                    process.terminate();
                }
                stopped = Some(reason);
                stopped_at = Some(now);
            }
        }
        if force_at.is_some_and(|deadline| now >= deadline) {
            process.terminate();
            force_at = None;
        }
        // Keep the launcher unreaped until all signals have been sent and
        // helpers have closed the pipes, so its PID cannot be recycled.
        if force_at.is_none() && stdout_done && stderr_done {
            match process.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) => {}
                Err(error) => {
                    if limits.is_some() {
                        process.reap_later();
                    }
                    return Err(AppError::msg(error.to_string()));
                }
            }
        }
        if stopped_at.is_some_and(|since| now.duration_since(since) >= STOP_DRAIN_TIMEOUT) {
            break None;
        }
        match rx.recv_timeout(PROGRESS_POLL) {
            Ok(ProgressEvent::Line(line)) => {
                diagnostic_stderr.append(line.as_bytes());
                diagnostic_stderr.append(b"\n");
                remember_progress(&mut logs, &line);
                on_progress(&crate::error::redact_credentials(line.trim()));
            }
            Ok(ProgressEvent::LfsProgress(line)) => {
                on_progress(&crate::error::redact_credentials(line.trim()));
            }
            Ok(ProgressEvent::StderrDone) => stderr_done = true,
            Ok(ProgressEvent::StdoutDone(bytes)) => {
                stdout_bytes = bytes;
                stdout_done = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            // Both readers can close their pipes before Git itself exits.
            Err(mpsc::RecvTimeoutError::Disconnected) => thread::sleep(PROGRESS_POLL),
        }
    };
    // Join only after readers report EOF. A broken or escaped helper must not
    // turn a bounded stop back into an unbounded wait for an inherited pipe.
    if stderr_done {
        if let Some(handle) = stderr_thread {
            let _ = handle.join();
        }
    }
    if stdout_done {
        if let Some(handle) = stdout_thread {
            let _ = handle.join();
        }
    }
    if let Some(capture) = capture {
        capture.status = status;
        capture.stdout.clone_from(&stdout_bytes);
        capture.stderr = String::from_utf8_lossy(&diagnostic_stderr.take()).into_owned();
    }
    if let Some(reason) = stopped {
        if limits.is_some() {
            process.reap_later();
        }
        return Err(match reason {
            ProgressStop::Cancelled => AppError::cancelled(),
            ProgressStop::TimedOut => AppError::msg(BACKGROUND_TIMEOUT),
        });
    }
    process.disarm().map_err(|error| {
        AppError::msg(format!("Could not release Git process helpers: {error}"))
    })?;
    if status.is_some_and(|status| status.success()) {
        return Ok(());
    }
    let stdout = String::from_utf8_lossy(&stdout_bytes);
    let stderr = logs
        .iter()
        .map(|line| line.trim())
        .collect::<Vec<_>>()
        .join("\n");
    let message = [stderr.trim(), stdout.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    Err(AppError::msg(if message.is_empty() {
        "Git command failed".to_string()
    } else {
        message
    }))
}

fn remember_progress(logs: &mut VecDeque<String>, line: &str) {
    if logs.len() == MAX_PROGRESS_LINES {
        logs.pop_front();
    }
    logs.push_back(line.to_string());
}

// Git LFS writes its meter to stdout. Keep diagnostics bounded and never
// forward arbitrary stdout (e.g. file names or lock data) to the activity.
fn lfs_stdout(
    reader: &mut impl Read,
    tx: &mpsc::SyncSender<ProgressEvent>,
) -> std::io::Result<Vec<u8>> {
    let mut reader = BufReader::new(reader);
    let mut capture = Capture::default();
    let mut buf = Vec::new();
    while read_progress_line(&mut reader, &mut buf)? > 0 {
        capture.append(&buf);
        capture.append(b"\n");
        if buf.windows(3).any(|part| part == b"% (") {
            let line = String::from_utf8_lossy(&buf).into_owned();
            if tx.send(ProgressEvent::LfsProgress(line)).is_err() {
                break;
            }
        }
    }
    Ok(capture.take())
}

/// Inspect the complete stream while retaining only a bounded diagnostic.
pub(super) fn read_diagnostic(
    reader: &mut impl Read,
    mut inspect: impl FnMut(&[u8]),
) -> std::io::Result<Vec<u8>> {
    let mut capture = Capture::default();
    let mut chunk = [0; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => return Ok(capture.take()),
            Ok(count) => {
                inspect(&chunk[..count]);
                capture.append(&chunk[..count]);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

pub(super) fn read_progress_line(
    reader: &mut impl BufRead,
    buf: &mut Vec<u8>,
) -> std::io::Result<usize> {
    read_record(reader, buf, Record::Progress, MAX_DIAGNOSTIC_BYTES)
}

pub(super) fn run_git_stdout(root: &Path, args: &[&str]) -> AppResult<Vec<u8>> {
    let output = run_git(root, args)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_output_error(output))
    }
}

pub(super) fn require_git() -> AppResult<PathBuf> {
    find_git().ok_or(AppError::GitMissing)
}

struct GitBin {
    /// Empty selects the `git` executable on PATH.
    selected: String,
    resolved: Option<PathBuf>,
    loaded: bool,
}

fn git_bin() -> &'static Mutex<GitBin> {
    static BIN: OnceLock<Mutex<GitBin>> = OnceLock::new();
    BIN.get_or_init(|| {
        Mutex::new(GitBin {
            selected: String::new(),
            resolved: None,
            loaded: false,
        })
    })
}

fn find_git() -> Option<PathBuf> {
    let mut bin = git_bin().lock().unwrap_or_else(|err| err.into_inner());
    if bin
        .resolved
        .as_ref()
        .is_some_and(|path| crate::locate::is_executable(path))
    {
        return bin.resolved.clone();
    }
    let resolved = resolve_git(&bin.selected);
    bin.resolved = resolved.clone();
    bin.loaded = true;
    resolved
}

/// `selected` is empty to use PATH, or the full path of a chosen executable.
/// A missing chosen file does not fall back to PATH.
pub fn set_git_executable(selected: &str) {
    let mut selected = selected.trim().to_string();
    if !selected.is_empty() && !Git.matches(Path::new(&selected)) {
        selected.clear();
    }
    let mut bin = git_bin().lock().unwrap_or_else(|err| err.into_inner());
    if bin.loaded
        && bin.selected == selected
        && bin
            .resolved
            .as_ref()
            .is_some_and(|path| crate::locate::is_executable(path))
    {
        return;
    }
    let resolved = resolve_git(&selected);
    *bin = GitBin {
        selected,
        resolved,
        loaded: true,
    };
}

fn resolve_git(selected: &str) -> Option<PathBuf> {
    if selected.is_empty() {
        return which("git");
    }
    let path = PathBuf::from(selected);
    if Git.matches(&path) && crate::locate::is_executable(&path) {
        Some(path)
    } else {
        None
    }
}

pub fn git_on_path() -> Option<String> {
    which("git").map(|path| path.to_string_lossy().into_owned())
}

pub fn active_git() -> Option<String> {
    find_git().map(|path| path.to_string_lossy().into_owned())
}

pub fn prepare_git_prefs(path: &str, extras: Vec<String>) -> AppResult<(String, Vec<String>)> {
    Git.prepare(path, extras, git_on_path())
}

pub fn check_git_executable(path: &str) -> AppResult<()> {
    Git.check_version(path)
}

pub(super) fn which(name: &str) -> Option<PathBuf> {
    crate::locate::which(name)
}

pub(super) fn spawn_git_stdout(root: &Path, args: &[&str]) -> AppResult<LoggedChild> {
    spawn_git_stdout_env(root, args, &[])
}

pub(super) fn spawn_git_stdout_env(
    root: &Path,
    args: &[&str],
    env: &[(&str, &str)],
) -> AppResult<LoggedChild> {
    spawn_git_stream(root, args, env, Stdio::null())
}

pub(super) fn spawn_git_stream(
    root: &Path,
    args: &[&str],
    env: &[(&str, &str)],
    stdin: Stdio,
) -> AppResult<LoggedChild> {
    let git = require_git()?;
    let mut command = git_command(git);
    command.arg("-C").arg(root).args(args);
    command.env("GIT_TERMINAL_PROMPT", "0");
    command.envs(env.iter().copied());
    command
        .stdin(stdin)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let program = command.get_program().to_owned();
    trace_command(&command, args, false)
        .spawn(command)
        .map_err(|error| match error {
            AppError::Io(error) => git_start_error(&program, error),
            other => other,
        })
}

pub(super) fn git_start_error(program: &std::ffi::OsStr, error: std::io::Error) -> AppError {
    if matches!(
        error.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
    ) && !crate::locate::is_executable(Path::new(program))
    {
        AppError::GitMissing
    } else {
        AppError::msg(format!("Could not start Git: {error}"))
    }
}

/// Read one NUL-terminated field. Empty fields are valid, and EOF is only
/// clean between fields. Paths can include tabs, newlines and non-UTF-8 bytes.
pub(super) fn read_git_field(reader: &mut impl BufRead, buf: &mut Vec<u8>) -> AppResult<bool> {
    buf.clear();
    if reader.read_until(0, buf)? == 0 {
        return Ok(false);
    }
    if buf.pop() != Some(0) {
        return Err(AppError::msg("Incomplete Git output field"));
    }
    Ok(true)
}

pub(super) fn read_git_line(reader: &mut impl BufRead, buf: &mut Vec<u8>) -> AppResult<bool> {
    loop {
        buf.clear();
        let read = reader
            .read_until(b'\n', buf)
            .map_err(|err| AppError::msg(err.to_string()))?;
        if read == 0 {
            return Ok(false);
        }
        while matches!(buf.last(), Some(b'\n' | b'\r')) {
            buf.pop();
        }
        if !buf.is_empty() {
            return Ok(true);
        }
    }
}

pub(super) fn git_output_error(output: std::process::Output) -> AppError {
    git_diagnostic_error(&output.stderr, &output.stdout, "Git command failed")
}

pub(super) fn git_diagnostic_error(stderr: &[u8], stdout: &[u8], fallback: &str) -> AppError {
    let stderr = String::from_utf8_lossy(stderr);
    let stdout = String::from_utf8_lossy(stdout);
    let message = [stderr.trim(), stdout.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    AppError::msg(if message.is_empty() {
        fallback.to_string()
    } else {
        message
    })
}

#[cfg(test)]
mod git_executable_tests {
    use super::Git;
    use std::path::Path;

    #[test]
    fn accepts_only_a_file_named_git() {
        assert!(Git.matches(Path::new("git")));
        assert!(Git.matches(Path::new("git.exe")));
        assert!(Git.matches(Path::new("GIT.EXE")));
        assert!(Git.matches(Path::new("git.cmd")));
        assert!(Git.matches(Path::new("/usr/bin/git")));
        #[cfg(windows)]
        assert!(Git.matches(Path::new(r"C:\Program Files\Git\cmd\git.exe")));
        assert!(!Git.matches(Path::new("git-lfs.exe")));
        assert!(!Git.matches(Path::new("gitk.exe")));
        assert!(!Git.matches(Path::new("git.exe.bak")));
    }

    #[test]
    fn rejects_a_missing_or_misnamed_choice() {
        assert!(Git.validate("").is_ok());
        assert!(Git.validate("   ").is_ok());
        assert_eq!(
            Git.validate("gitk.exe").unwrap_err().to_string(),
            "Choose a file named git."
        );
        assert_eq!(
            Git.validate("rebaseraven-no-such-dir/git.exe")
                .unwrap_err()
                .to_string(),
            crate::error::GIT_MISSING
        );
    }

    #[test]
    fn keeps_distinct_git_executables() {
        let paths = Git
            .prepare(
                "",
                vec![
                    "/opt/first/git".into(),
                    "/opt/first/git".into(),
                    "git-lfs.exe".into(),
                    "/usr/bin/git".into(),
                    "  ".into(),
                ],
                None,
            )
            .unwrap()
            .1;
        assert_eq!(
            paths,
            vec!["/opt/first/git".to_string(), "/usr/bin/git".to_string()]
        );
    }

    #[cfg(windows)]
    #[test]
    fn keeps_the_on_disk_extension_case() {
        let dir = std::env::temp_dir().join(format!("rebaseraven-git-case-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("git.exe");
        std::fs::write(&real, b"").unwrap();
        let found = crate::locate::on_disk_name(dir.join("git.EXE"));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            found.file_name().and_then(|name| name.to_str()),
            Some("git.exe")
        );
    }

    #[test]
    fn checks_the_git_on_path() {
        let Some(path) = super::git_on_path() else {
            return;
        };
        assert!(super::check_git_executable(&path).is_ok());
    }

    #[test]
    fn rejects_a_file_that_is_not_git() {
        let dir = std::env::temp_dir().join(format!("rebaseraven-not-git-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(if cfg!(windows) { "git.exe" } else { "git" });
        std::fs::write(&path, b"not a git executable").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let text = path.to_string_lossy().into_owned();
        let message = super::check_git_executable(&text).unwrap_err().to_string();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(message, "That file is not a Git executable.");
    }

    #[test]
    fn reports_a_removed_git_executable_with_the_recovery_error() {
        let message = super::git_start_error(
            Path::new("rebaseraven-missing-executable/git").as_os_str(),
            std::io::Error::from(std::io::ErrorKind::NotFound),
        );
        assert_eq!(message.to_string(), crate::error::GIT_MISSING);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_unix_git_files_without_execute_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("rebaseraven-git-mode-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("git");
        std::fs::write(&path, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            Git.validate(&path.to_string_lossy())
                .unwrap_err()
                .to_string(),
            crate::error::GIT_MISSING
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod stream_tests {
    use super::*;
    use std::io::Cursor;

    #[cfg(unix)]
    fn tracked_reader(
        processes: &ReadProcesses,
        script: &str,
    ) -> (Arc<Mutex<LoggedChild>>, impl Read) {
        let mut command = git_command("/bin/sh");
        command
            .args(["-c", script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = CommandTrace::new(Code::GitHistory, &command)
            .spawn(command)
            .unwrap();
        let reader = child.stdout.take().unwrap();
        (processes.track(child).unwrap(), reader)
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_reader_interrupts_git_while_its_input_pipe_is_full() {
        let dir = tempfile::tempdir().unwrap();
        run_git_stdout(dir.path(), &["init", "-q"]).unwrap();
        let processes = ReadProcesses::default();
        thread::scope(|scope| {
            let waiting = scope.spawn(|| {
                processes.read_with_input(
                    dir.path(),
                    &["-c", "alias.slow=!touch ready && exec sleep 4", "slow"],
                    &vec![b'x'; 2 * 1024 * 1024],
                    256,
                    "failed",
                )
            });
            let start = Instant::now();
            while !dir.path().join("ready").exists() {
                assert!(!waiting.is_finished() && start.elapsed() < Duration::from_secs(3));
                thread::sleep(Duration::from_millis(5));
            }
            let start = Instant::now();
            processes.close();
            assert!(waiting.join().unwrap().unwrap_err().is_cancelled());
            assert!(start.elapsed() < Duration::from_secs(2));
        });
    }

    #[test]
    fn bounded_git_input_drains_both_pipes_and_stops_on_overflow() {
        let dir = tempfile::tempdir().unwrap();
        run_git_stdout(dir.path(), &["init", "-q"]).unwrap();
        let processes = ReadProcesses::default();
        let input = b"notes.txt\n".repeat(16384);
        let read = |limit| {
            processes
                .read_with_input(
                    dir.path(),
                    &["check-attr", "--stdin", "reviewed"],
                    &input,
                    limit,
                    "failed",
                )
                .unwrap()
        };
        assert!(read(128).is_none());
        let bytes = read(1024 * 1024).unwrap();
        let output = std::str::from_utf8(&bytes).unwrap();
        assert_eq!(output.lines().count(), 16384);
        assert!(output
            .lines()
            .all(|line| line.starts_with("notes.txt: reviewed: ")));
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_reader_interrupts_the_wait_after_stdout_closes() {
        let processes = ReadProcesses::default();
        let (child, mut reader) = tracked_reader(&processes, "exec 1>&-; exec sleep 3");
        assert_eq!(reader.read(&mut [0]).unwrap(), 0);
        let start = Instant::now();
        let result = thread::scope(|scope| {
            let waiting = scope.spawn(|| processes.wait_checked(&child, "failed"));
            thread::sleep(Duration::from_millis(60));
            processes.close();
            waiting.join().unwrap()
        });
        assert!(start.elapsed() < Duration::from_secs(2));
        assert!(result.unwrap_err().is_cancelled());
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_reader_stops_helpers_still_holding_stdout() {
        let processes = ReadProcesses::default();
        let (_child, mut reader) = tracked_reader(&processes, "sleep 3 & printf ready; exit 0");
        reader.read_exact(&mut [0; 5]).unwrap();
        thread::sleep(Duration::from_millis(60));
        let start = Instant::now();
        processes.close();
        assert_eq!(reader.read(&mut [0]).unwrap(), 0);
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn checked_read_preserves_a_diagnostic_written_after_stdout_closes() {
        let processes = ReadProcesses::default();
        let (child, mut reader) = tracked_reader(
            &processes,
            "exec 1>&-; printf 'unknown revision\\n' >&2; exit 1",
        );
        assert_eq!(reader.read(&mut [0]).unwrap(), 0);
        let error = processes.wait_checked(&child, "failed").unwrap_err();
        assert_eq!(error.to_string(), "unknown revision");
        processes.close();
    }

    #[test]
    fn diagnostics_distinguish_query_results_from_failed_commands_and_literal_paths() {
        let args = [
            "--literal-pathspecs",
            "-C",
            "submodule",
            "-c",
            "diff.noprefix=false",
            "diff",
            "--no-index",
            "--",
            "old",
            "new",
        ];
        let command = git_subcommand(&args);
        assert_eq!(diagnostic_code(command, false), Code::GitDiff);
        assert!(accepts_exit_one(command));
        assert!(accepts_exit_one(&["diff", "--cached", "--quiet"]));
        assert!(accepts_exit_one(&["diff", "--exit-code"]));
        assert!(accepts_exit_one(&["check-ignore", "--stdin", "-z"]));
        assert!(!accepts_exit_one(&["diff", "--", "--no-index", "--quiet"]));
        assert!(!accepts_exit_one(&["switch", "--quiet", "main"]));
        assert!(git_subcommand(&["--no-pager", "-c"]).is_empty());
    }

    #[test]
    fn nul_fields_keep_empty_values_and_reject_incomplete_output() {
        let mut input = BufReader::with_capacity(2, &b"\0a\tb\n\xff\0"[..]);
        let mut field = Vec::new();
        assert!(read_git_field(&mut input, &mut field).unwrap());
        assert!(field.is_empty());
        assert!(read_git_field(&mut input, &mut field).unwrap());
        assert_eq!(field, b"a\tb\n\xff");
        assert!(!read_git_field(&mut input, &mut field).unwrap());
        assert!(field.is_empty());
        assert!(read_git_field(&mut &b"partial"[..], &mut field).is_err());
    }

    #[test]
    fn skips_many_empty_records_without_recursing() {
        let mut bytes = vec![b'\n'; 200_000];
        bytes.extend_from_slice(b"record\r\n");
        let mut input = Cursor::new(bytes);
        let mut line = Vec::new();
        assert!(read_git_line(&mut input, &mut line).unwrap());
        assert_eq!(line, b"record");
        assert!(!read_git_line(&mut input, &mut line).unwrap());
    }

    #[test]
    fn retains_only_recent_progress_and_bounded_diagnostics() {
        let mut logs = VecDeque::new();
        for index in 0..100 {
            remember_progress(&mut logs, &index.to_string());
        }
        assert_eq!(logs.len(), MAX_PROGRESS_LINES);
        assert_eq!(logs.front().map(String::as_str), Some("92"));
        let mut output = vec![b'x'; 256 * 1024 * 3];
        output.extend_from_slice(b"last error");
        let tail = read_diagnostic(&mut Cursor::new(output), |_| {}).unwrap();
        assert!(tail.len() <= 256 * 1024);
        assert!(String::from_utf8_lossy(&tail).contains("output bytes omitted"));
        assert!(tail.ends_with(b"last error"));
    }

    #[test]
    fn progress_lines_span_pipe_reads_and_stop_at_carriage_returns() {
        let mut input =
            BufReader::with_capacity(3, &b"Receiving objects:  42% (42/100)\r\ndone"[..]);
        let mut line = Vec::new();
        read_progress_line(&mut input, &mut line).unwrap();
        assert_eq!(line, b"Receiving objects:  42% (42/100)");
        read_progress_line(&mut input, &mut line).unwrap();
        assert_eq!(line, b"done");
    }

    #[test]
    fn lfs_stdout_forwards_only_meter_updates_and_keeps_diagnostics() {
        let mut input =
            &b"fetch: main\nDownloading LFS objects:  25% (1/4), 1 MB\rFetching failed"[..];
        let (tx, rx) = mpsc::sync_channel(4);
        let diagnostics = lfs_stdout(&mut input, &tx).unwrap();
        assert!(
            matches!(rx.try_recv(), Ok(ProgressEvent::LfsProgress(line)) if line.contains("25%"))
        );
        assert!(rx.try_recv().is_err());
        assert!(diagnostics.ends_with(b"Fetching failed\n"));
    }

    #[test]
    fn consumes_oversized_progress_records_without_growing_the_buffer() {
        let mut bytes = vec![b'x'; MAX_DIAGNOSTIC_BYTES * 2];
        bytes.extend_from_slice(b"\nnext\n");
        let mut input = Cursor::new(bytes);
        let mut line = Vec::new();
        assert_eq!(
            read_progress_line(&mut input, &mut line).unwrap(),
            MAX_DIAGNOSTIC_BYTES
        );
        assert_eq!(read_progress_line(&mut input, &mut line).unwrap(), 4);
        assert_eq!(line, b"next");
    }
}

#[cfg(test)]
mod progress_tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn nested_background_work_keeps_prompts_disabled_until_the_outer_scope_ends() {
        assert!(!BACKGROUND.get());
        with_background(true, || {
            with_background(false, || assert!(BACKGROUND.get()));
            with_background(true, || assert!(BACKGROUND.get()));
            assert!(BACKGROUND.get());
            let result = std::panic::catch_unwind(|| {
                with_background(true, || panic!("worker failed"));
            });
            assert!(result.is_err());
            assert!(BACKGROUND.get());
        });
        assert!(!BACKGROUND.get());
    }

    const FIXTURE_ENV: &str = "REBASERAVEN_GIT_PROGRESS_FIXTURE";
    const FIXTURE_TEST: &str = "git::cli::progress_tests::progress_fixture";

    fn fixture(mode: &str) -> Command {
        let mut command = git_command(std::env::current_exe().unwrap());
        command
            .args(["--exact", FIXTURE_TEST, "--nocapture"])
            .env(FIXTURE_ENV, mode)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }

    fn short_limits() -> ProgressLimits {
        ProgressLimits {
            idle: Duration::from_millis(120),
            total: Duration::from_secs(2),
        }
    }

    fn active_limits() -> ProgressLimits {
        ProgressLimits {
            idle: Duration::from_millis(600),
            total: Duration::from_secs(5),
        }
    }

    #[test]
    fn progress_fixture() {
        let Ok(mode) = std::env::var(FIXTURE_ENV) else {
            return;
        };
        match mode.as_str() {
            "silent" => thread::sleep(Duration::from_secs(60)),
            "manual" => thread::sleep(Duration::from_millis(240)),
            "stdout" | "stderr" => {
                for _ in 0..20 {
                    if mode == "stdout" {
                        std::io::stdout().write_all(b"x").unwrap();
                        std::io::stdout().flush().unwrap();
                    } else {
                        std::io::stderr().write_all(b"x").unwrap();
                        std::io::stderr().flush().unwrap();
                    }
                    thread::sleep(Duration::from_millis(50));
                }
            }
            "flood" => loop {
                eprintln!("transfer progress {}", "x".repeat(1000));
            },
            "inherited-stdout" | "inherited-stderr" => {
                // A descendant of the command inherits its owned job/process
                // group. Do not give this fixture another process group.
                let mut child = Command::new(std::env::current_exe().unwrap());
                child
                    .args(["--exact", FIXTURE_TEST, "--nocapture"])
                    .env(FIXTURE_ENV, "silent")
                    .stdin(Stdio::null())
                    .stdout(if mode == "inherited-stdout" {
                        Stdio::inherit()
                    } else {
                        Stdio::null()
                    })
                    .stderr(if mode == "inherited-stderr" {
                        Stdio::inherit()
                    } else {
                        Stdio::null()
                    });
                // The runner owns and terminates this intentionally surviving
                // fixture, even after this launcher has exited.
                let helper = child.spawn().unwrap();
                if let Some(path) = std::env::var_os("REBASERAVEN_GIT_PROGRESS_HELPER_PID") {
                    fs::write(path, helper.id().to_string()).unwrap();
                }
                std::process::exit(0);
            }
            _ => panic!("Unknown fixture mode"),
        }
    }

    #[test]
    fn background_fetch_stops_a_silent_helper() {
        let started = Instant::now();
        let error = run_progress_command(
            &mut fixture("silent"),
            false,
            None,
            Some(short_limits()),
            &mut |_| {},
            None,
        )
        .unwrap_err();
        assert_eq!(error.to_string(), BACKGROUND_TIMEOUT);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn background_fetch_timeout_keeps_polling_after_both_pipes_close() {
        let mut command = fixture("silent");
        command.stdout(Stdio::null()).stderr(Stdio::null());
        let started = Instant::now();
        let error = run_progress_command(
            &mut command,
            false,
            None,
            Some(short_limits()),
            &mut |_| {},
            None,
        )
        .unwrap_err();
        assert_eq!(error.to_string(), BACKGROUND_TIMEOUT);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn background_fetch_bounds_helpers_that_keep_only_one_pipe_open() {
        for mode in ["inherited-stdout", "inherited-stderr"] {
            let temporary = tempfile::tempdir().unwrap();
            let helper_pid = temporary.path().join("helper-pid");
            let mut independent = fixture("silent")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let started = Instant::now();
            let result = run_progress_command(
                fixture(mode).env("REBASERAVEN_GIT_PROGRESS_HELPER_PID", &helper_pid),
                false,
                None,
                Some(active_limits()),
                &mut |_| {},
                None,
            );
            let unrelated_alive = independent.try_wait().unwrap().is_none();
            let _ = independent.kill();
            independent.wait().unwrap();
            assert_eq!(result.unwrap_err().to_string(), BACKGROUND_TIMEOUT);
            assert!(started.elapsed() < Duration::from_secs(3));
            assert!(unrelated_alive, "An unrelated process must not be stopped");
            assert!(
                helper_pid.exists(),
                "The launcher must create its inherited-pipe helper"
            );
        }
    }

    #[test]
    fn background_fetch_counts_stdout_and_unterminated_stderr_as_activity() {
        for mode in ["stdout", "stderr"] {
            run_progress_command(
                &mut fixture(mode),
                false,
                None,
                Some(active_limits()),
                &mut |_| {},
                None,
            )
            .unwrap();
        }
    }

    #[test]
    fn background_fetch_has_a_total_limit_even_while_output_continues() {
        let error = run_progress_command(
            &mut fixture("stdout"),
            false,
            None,
            Some(ProgressLimits {
                idle: Duration::from_secs(2),
                total: Duration::from_millis(600),
            }),
            &mut |_| {},
            None,
        )
        .unwrap_err();
        assert_eq!(error.to_string(), BACKGROUND_TIMEOUT);
    }

    #[test]
    fn a_manual_operation_has_no_background_deadline() {
        run_progress_command(&mut fixture("manual"), false, None, None, &mut |_| {}, None).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_still_stops_a_helper_that_ignores_termination() {
        let mut command = git_command("sh");
        command
            .args(["-c", "trap '' TERM; echo ready >&2; exec sleep 5"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let cancel = Arc::new(AtomicBool::new(false));
        let started = Instant::now();
        let result = run_progress_command(
            &mut command,
            false,
            Some(cancel.clone()),
            None,
            &mut |line| {
                if line == "ready" {
                    cancel.store(true, Ordering::Relaxed);
                }
            },
            None,
        );
        assert!(result.unwrap_err().is_cancelled());
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn cancellation_keeps_polling_after_stderr_or_both_pipes_close() {
        for close_stdout in [false, true] {
            let cancel = Arc::new(AtomicBool::new(false));
            let trigger = cancel.clone();
            let cancellation = thread::spawn(move || {
                thread::sleep(Duration::from_millis(80));
                trigger.store(true, Ordering::Relaxed);
            });
            let mut command = fixture("silent");
            command.stderr(Stdio::null());
            if close_stdout {
                command.stdout(Stdio::null());
            }
            let started = Instant::now();
            let result =
                run_progress_command(&mut command, false, Some(cancel), None, &mut |_| {}, None);
            cancellation.join().unwrap();
            assert!(result.unwrap_err().is_cancelled());
            assert!(started.elapsed() < Duration::from_secs(3));
        }
    }

    #[test]
    fn a_saturated_progress_channel_does_not_block_cancellation() {
        let cancel = Arc::new(AtomicBool::new(false));
        let trigger = cancel.clone();
        let mut received = 0;
        let result = run_progress_command(
            &mut fixture("flood"),
            false,
            Some(cancel),
            Some(active_limits()),
            &mut |_| {
                received += 1;
                if received >= 5 {
                    trigger.store(true, Ordering::Relaxed);
                }
            },
            None,
        );
        assert!(received >= 5);
        assert!(result.unwrap_err().is_cancelled());
    }
}
