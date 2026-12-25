//! Runs the `p4` executable the same way a terminal would.
//!
//! Flags on the command line carry the workspace (`-p`, `-u`, `-c`), so an
//! inherited `P4CONFIG` cannot silently switch servers mid-command.

pub(in crate::p4) mod read_session;

use crate::command_io::{read_record, OwnedChild, Record};
use crate::locate::Tool::Perforce;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::thread;
use std::time::{Duration, Instant};

use crate::activity;
use crate::diagnostics::{Code, CommandOutput, CommandTrace, Status};
use crate::error::{AppError, AppResult, P4_PROBE_TIMEOUT as PROBE_TIMEOUT};

struct P4Bin {
    selected: String,
    resolved: Option<PathBuf>,
    loaded: bool,
}

fn p4_bin() -> &'static Mutex<P4Bin> {
    static BIN: OnceLock<Mutex<P4Bin>> = OnceLock::new();
    BIN.get_or_init(|| {
        Mutex::new(P4Bin {
            selected: String::new(),
            resolved: None,
            loaded: false,
        })
    })
}

pub fn set_p4_executable(selected: &str) {
    let mut selected = selected.trim().to_string();
    if !selected.is_empty() && !Perforce.matches(Path::new(&selected)) {
        selected.clear();
    }
    let mut bin = p4_bin().lock().unwrap_or_else(|err| err.into_inner());
    if bin.loaded
        && bin.selected == selected
        && bin
            .resolved
            .as_ref()
            .is_some_and(|path| crate::locate::is_executable(path))
    {
        return;
    }
    let resolved = resolve_p4(&selected);
    *bin = P4Bin {
        selected,
        resolved,
        loaded: true,
    };
}

fn resolve_p4(selected: &str) -> Option<PathBuf> {
    if selected.is_empty() {
        return crate::locate::which("p4");
    }
    let path = PathBuf::from(selected);
    if Perforce.matches(&path) && crate::locate::is_executable(&path) {
        Some(path)
    } else {
        None
    }
}

fn find_p4() -> Option<PathBuf> {
    let mut bin = p4_bin().lock().unwrap_or_else(|err| err.into_inner());
    if bin
        .resolved
        .as_ref()
        .is_some_and(|path| crate::locate::is_executable(path))
    {
        return bin.resolved.clone();
    }
    let resolved = resolve_p4(&bin.selected);
    bin.resolved = resolved.clone();
    bin.loaded = true;
    resolved
}

pub fn p4_on_path() -> Option<String> {
    crate::locate::which("p4").map(|path| path.to_string_lossy().into_owned())
}

pub fn active_p4() -> Option<String> {
    find_p4().map(|path| path.to_string_lossy().into_owned())
}

pub fn require_p4() -> AppResult<PathBuf> {
    find_p4().ok_or(AppError::P4Missing)
}

pub fn prepare_p4_prefs(path: &str, extras: Vec<String>) -> AppResult<(String, Vec<String>)> {
    Perforce.prepare(path, extras, p4_on_path())
}

pub fn check_p4_executable(path: &str) -> AppResult<()> {
    Perforce.validate(path)?;
    let path = path.trim();
    if path.is_empty() {
        return Err(AppError::P4Missing);
    }
    let output = p4_version_output(path)?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = format!("{stdout}{stderr}").to_ascii_lowercase();
    if output.status.success() && (combined.contains("perforce") || combined.contains("rev. p4")) {
        Ok(())
    } else {
        Err(AppError::msg("That file is not a p4 executable."))
    }
}

fn p4_version_output(path: &str) -> AppResult<std::process::Output> {
    let mut command = p4_command(path);
    command.arg("-V");
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut trace = CommandTrace::new(Code::PerforceInfo, &command);
    let child = command
        .spawn()
        .map_err(|_| trace.failed(AppError::msg("That file is not a p4 executable.")))?;
    let pid = child.id();
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let _ = sender.send(child.wait_with_output());
    });
    let result = match receiver.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(output)) => Ok(output),
        _ => {
            kill_pid(pid);
            Err(AppError::msg("That file is not a p4 executable."))
        }
    };
    trace.output(&result);
    result
}

pub(crate) fn kill_pid(pid: u32) {
    crate::platform::kill_process_tree(pid);
}

/// One `p4` invocation that a newer call can cancel.
///
/// Depot filename search scans a large `db.rev` range. Typing again has to
/// kill the previous child or several full scans pile up on the server.
pub struct P4Job {
    generation: AtomicU64,
    pid: Mutex<Option<u32>>,
}

impl P4Job {
    pub const fn new() -> Self {
        Self {
            generation: AtomicU64::new(0),
            pid: Mutex::new(None),
        }
    }

    pub fn cancel(&self) {
        self.advance();
    }

    pub fn begin(&self) -> u64 {
        self.advance()
    }

    pub fn current(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    pub fn run(&self, env: &P4Env, args: &[&str], generation: u64) -> AppResult<Option<String>> {
        if self.current() != generation {
            return Ok(None);
        }
        let Some(output) = self.spawn_wait(env, args, generation)? else {
            return Ok(None);
        };
        if self.current() != generation {
            return Ok(None);
        }
        match finish(output) {
            Ok(text) if self.current() == generation => Ok(Some(text)),
            Ok(_) => Ok(None),
            Err(_) if self.current() != generation => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn advance(&self) -> u64 {
        let mut current = self.pid.lock().unwrap_or_else(|err| err.into_inner());
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let previous = current.take();
        drop(current);
        if let Some(pid) = previous {
            kill_pid(pid);
        }
        generation
    }

    fn clear_pid(&self, pid: u32) {
        let mut current = self.pid.lock().unwrap_or_else(|err| err.into_inner());
        if *current == Some(pid) {
            *current = None;
        }
    }

    fn spawn_wait(
        &self,
        env: &P4Env,
        args: &[&str],
        generation: u64,
    ) -> AppResult<Option<std::process::Output>> {
        if self.current() != generation {
            return Ok(None);
        }
        let program = require_p4()?;
        let mut command = prepared(program, env, args);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut trace = CommandTrace::new(diagnostic_code(args), &command);
        let mut child = command
            .spawn()
            .map_err(|err| trace.failed(p4_start_error(command.get_program(), err)))?;
        let pid = child.id();
        let mut current = self.pid.lock().unwrap_or_else(|err| err.into_inner());
        if self.current() != generation {
            drop(current);
            kill_pid(pid);
            let _ = child.wait();
            return Ok(None);
        }
        *current = Some(pid);
        drop(current);
        match child.wait_with_output() {
            Ok(output) => {
                trace.finish(
                    if self.current() != generation {
                        Status::Cancelled
                    } else if output.status.success() {
                        Status::Success
                    } else {
                        Status::Failure
                    },
                    (&output).into(),
                    None,
                );
                self.clear_pid(pid);
                if self.current() != generation {
                    Ok(None)
                } else {
                    Ok(Some(output))
                }
            }
            Err(err) => {
                self.clear_pid(pid);
                if self.current() != generation {
                    Ok(None)
                } else {
                    Err(AppError::msg(err.to_string()))
                }
            }
        }
    }
}

#[derive(Default)]
struct P4Jobs {
    jobs: Mutex<HashMap<P4Env, Weak<P4Job>>>,
}

impl P4Jobs {
    fn get(&self, env: &P4Env) -> Arc<P4Job> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|err| err.into_inner());
        jobs.retain(|_, job| job.strong_count() != 0);
        if let Some(job) = jobs.get(env).and_then(Weak::upgrade) {
            return job;
        }
        let job = Arc::new(P4Job::new());
        jobs.insert(env.clone(), Arc::downgrade(&job));
        job
    }

    fn cancel(&self, env: &P4Env) {
        let job = self
            .jobs
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .get(env)
            .and_then(Weak::upgrade);
        if let Some(job) = job {
            job.cancel();
        }
    }
}

fn depot_search_jobs() -> &'static P4Jobs {
    static JOBS: OnceLock<P4Jobs> = OnceLock::new();
    JOBS.get_or_init(P4Jobs::default)
}

pub fn depot_search_job(env: &P4Env) -> Arc<P4Job> {
    depot_search_jobs().get(env)
}

pub fn cancel_depot_search(env: &P4Env) {
    depot_search_jobs().cancel(env);
}

fn p4_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    crate::platform::background_command(program)
}

#[derive(Clone, Eq, Hash, PartialEq)]
pub struct P4Env {
    pub cwd: PathBuf,
    pub port: String,
    pub user: String,
    pub client: String,
    pub charset: String,
}

pub fn run_p4(env: &P4Env, args: &[&str], input: Option<&str>) -> AppResult<std::process::Output> {
    run_once(env, args, input)
}

fn diagnostic_code(args: &[&str]) -> Code {
    let args = match args {
        ["-b", _, "-x", _, rest @ ..] => rest,
        _ => args,
    };
    let verb = args.iter().copied().find(|arg| !arg.starts_with('-'));
    match verb {
        Some("info") => Code::PerforceInfo,
        Some("opened" | "fstat") => Code::PerforceStatus,
        Some("changes" | "describe" | "filelog") => Code::PerforceHistory,
        Some("diff" | "diff2") => Code::PerforceDiff,
        Some("sync") if args.contains(&"-n") => Code::PerforceSyncPreview,
        Some("sync") if !args.contains(&"-N") => Code::PerforceSync,
        Some("submit") => Code::PerforceSubmit,
        Some("login") => Code::PerforceLogin,
        Some("resolve") if !args.contains(&"-n") => Code::PerforceResolve,
        Some("change") if args.contains(&"-i") || args.contains(&"-d") => Code::PerforceChange,
        Some("shelve" | "unshelve") => Code::PerforceShelf,
        Some("revert") => Code::PerforceRevert,
        Some(
            "edit" | "add" | "delete" | "reopen" | "move" | "reconcile" | "integrate" | "undo",
        ) if !args.contains(&"-n") => Code::PerforceOpen,
        _ => Code::PerforceOperation,
    }
}

pub fn run_p4_ok(env: &P4Env, args: &[&str], input: Option<&str>) -> AppResult<String> {
    run_p4(env, args, input).and_then(finish)
}

const DIRECT_FILE_BATCH: usize = 40;

fn list_safe(path: &str, utf8: bool) -> bool {
    (utf8 || path.is_ascii())
        && !path.is_empty()
        && path.trim() == path
        && !path.contains(['\r', '\n', '\0'])
}

pub(super) fn file_batches(paths: &[String]) -> std::slice::Chunks<'_, String> {
    // Older clients decode argument files in the host code page. Bound both
    // the count and the combined native argument length for these reads.
    let size = if paths.iter().all(|path| list_safe(path, false)) {
        512
    } else {
        let longest = paths.iter().map(|path| path.len() + 3).max().unwrap_or(1);
        (24_000 / longest).clamp(1, DIRECT_FILE_BATCH)
    };
    paths.chunks(size)
}

fn with_file_args<T>(
    args: &[&str],
    paths: &[String],
    utf8: bool,
    run: impl FnOnce(&[&str]) -> AppResult<T>,
) -> AppResult<T> {
    let small = paths.len() <= DIRECT_FILE_BATCH
        && paths.iter().map(|path| path.len() + 3).sum::<usize>() <= 24_000;
    if small || !paths.iter().all(|path| list_safe(path, utf8)) {
        let argv: Vec<_> = args
            .iter()
            .copied()
            .chain(paths.iter().map(String::as_str))
            .collect();
        return run(&argv);
    }
    let mut list = tempfile::NamedTempFile::new()?;
    {
        let mut writer = BufWriter::new(list.as_file_mut());
        for path in paths {
            writeln!(writer, "{path}")?;
        }
        writer.flush()?;
    }
    let file = list
        .path()
        .to_str()
        .ok_or_else(|| AppError::msg("Could not read the Perforce file list."))?;
    // Keep both halves of moves and all selected files in one invocation.
    // Without -b, p4 can issue a separate write for every 128 arguments.
    let count = paths.len().to_string();
    let argv: Vec<_> = ["-b", count.as_str(), "-x", file]
        .into_iter()
        .chain(args.iter().copied())
        .collect();
    run(&argv)
}

pub(super) fn run_p4_files(
    env: &P4Env,
    args: &[&str],
    paths: &[String],
) -> AppResult<std::process::Output> {
    with_file_args(
        args,
        paths,
        env.charset.eq_ignore_ascii_case("utf8"),
        |argv| run_p4(env, argv, None),
    )
}

pub(super) fn run_file_action(env: &P4Env, args: &[String], file_count: usize) -> AppResult<()> {
    let (flags, files) = args.split_at(args.len() - file_count);
    let flags: Vec<_> = flags.iter().map(String::as_str).collect();
    run_p4_ok_files(env, &flags, files).map(drop)
}

pub(super) fn run_p4_ok_files(env: &P4Env, args: &[&str], paths: &[String]) -> AppResult<String> {
    run_p4_files(env, args, paths).and_then(finish)
}

// Passive repository discovery must never wait for an unrelated server or a
// selected executable wrapper. Keep its limits separate from user operations.
const PROBE_OUTPUT_LIMIT: usize = 65_536;

pub(super) fn run_p4_probe(env: &P4Env, args: &[&str], deadline: Instant) -> AppResult<String> {
    if !matches!(args, ["set"] | ["-ztag", "info"]) {
        return Err(AppError::msg("That command is not a repository probe."));
    }
    let mut command = prepared(require_p4()?, env, args);
    let mut trace = CommandTrace::new(Code::PerforceInfo, &command);
    let output = probe_output(&mut command, deadline);
    trace.output(&output);
    output.and_then(finish)
}

fn probe_output(command: &mut Command, deadline: Instant) -> AppResult<std::process::Output> {
    if Instant::now() >= deadline {
        return Err(AppError::msg(PROBE_TIMEOUT));
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (child, tree) = crate::platform::spawn_probe_command(command)
        .map_err(|err| p4_start_error(command.get_program(), err))?;
    probe_child(child, tree, deadline)
}

fn probe_child(
    child: Child,
    tree: crate::platform::ProbeProcessTreeGuard,
    deadline: Instant,
) -> AppResult<std::process::Output> {
    capture_child(
        child,
        tree,
        deadline,
        CaptureLimits {
            bytes: PROBE_OUTPUT_LIMIT,
            timeout: PROBE_TIMEOUT,
            overflow: "Perforce workspace discovery output is too large.",
        },
    )
}

#[derive(Clone, Copy)]
struct CaptureLimits {
    bytes: usize,
    timeout: &'static str,
    overflow: &'static str,
}

fn capture_child(
    child: Child,
    tree: crate::platform::ProbeProcessTreeGuard,
    deadline: Instant,
    limits: CaptureLimits,
) -> AppResult<std::process::Output> {
    let mut process = OwnedChild::new(child, Some(tree));
    let (sender, receiver) = mpsc::channel();
    for (stdout, pipe) in process.pipes() {
        let sender = sender.clone();
        thread::spawn(move || {
            let mut bytes = Vec::with_capacity(limits.bytes + 1);
            let result = pipe.take((limits.bytes + 1) as u64).read_to_end(&mut bytes);
            let _ = sender.send((stdout, result.map(|_| bytes)));
        });
    }
    drop(sender);
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    for _ in 0..2 {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let (is_stdout, bytes) = receiver
            .recv_timeout(remaining)
            .map_err(|_| AppError::msg(limits.timeout))?;
        let bytes = bytes?;
        if bytes.len() > limits.bytes {
            return Err(AppError::msg(limits.overflow));
        }
        if is_stdout {
            stdout = bytes;
        } else {
            stderr = bytes;
        }
    }
    let status = loop {
        if let Some(status) = process.try_wait()? {
            break status;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(AppError::msg(limits.timeout));
        }
        thread::sleep(remaining.min(Duration::from_millis(5)));
    };
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

/// Label previews have no server-side result limit. Stop oversized or stalled
/// read-only commands before their output can grow without a bound.
pub(super) fn run_label_preview(env: &P4Env, args: &[&str]) -> AppResult<String> {
    if args.first() != Some(&"labelsync") || !args.contains(&"-n") {
        return Err(AppError::msg("Expected a read-only label preview."));
    }
    let started = Instant::now();
    let program = require_p4()?;
    let mut command = prepared(program, env, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut trace = CommandTrace::new(Code::PerforceOperation, &command);
    let result = crate::platform::spawn_probe_command(&mut command)
        .map_err(|err| p4_start_error(command.get_program(), err))
        .and_then(|(child, tree)| {
            capture_child(
                child,
                tree,
                started + Duration::from_secs(30),
                CaptureLimits {
                    bytes: 524_288,
                    timeout: "Label preview timed out. Choose a narrower path and retry.",
                    overflow: "Too many label changes. Choose a narrower path.",
                },
            )
        });
    trace.output(&result);
    result.and_then(finish)
}

pub(super) fn unified_diff(ignore_whitespace: bool) -> &'static str {
    if ignore_whitespace {
        "-duw"
    } else {
        "-du"
    }
}

/// File previews are bounded independently of normal command and progress output.
pub fn read_file_prefix(env: &P4Env, spec: &str, limit: usize) -> AppResult<(Vec<u8>, bool)> {
    read_p4_prefix(env, &["print", "-q", spec], limit, None)
}

pub(super) fn preview_diff(
    env: &P4Env,
    args: &[&str],
    path: &str,
) -> AppResult<crate::diff::FileDiff> {
    let (mut bytes, truncated) = read_p4_prefix(
        env,
        args,
        2_000_000,
        Some(super::parse::MAX_DIFF_LINES * 2 + 16),
    )?;
    if truncated && !bytes.ends_with(b"\n") {
        bytes.truncate(bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1));
    }
    let mut diff = super::parse::parse_single_diff(&String::from_utf8_lossy(&bytes), path);
    diff.truncated |= truncated;
    Ok(diff)
}

fn read_prefix(
    mut reader: impl BufRead,
    limit: usize,
    line_limit: Option<usize>,
) -> std::io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    let mut lines = 0;
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            return Ok((bytes, false));
        }
        let mut count = chunk.len().min(limit - bytes.len());
        if let Some(max) = line_limit {
            if lines == max {
                return Ok((bytes, true));
            }
            for (index, byte) in chunk[..count].iter().enumerate() {
                if *byte == b'\n' {
                    lines += 1;
                    if lines == max {
                        count = index + 1;
                        break;
                    }
                }
            }
        }
        bytes.extend_from_slice(&chunk[..count]);
        if count < chunk.len() {
            return Ok((bytes, true));
        }
        reader.consume(count);
    }
}

fn read_p4_prefix(
    env: &P4Env,
    args: &[&str],
    limit: usize,
    line_limit: Option<usize>,
) -> AppResult<(Vec<u8>, bool)> {
    let mut command = prepared(require_p4()?, env, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut trace = CommandTrace::new(diagnostic_code(args), &command);
    let (output, truncated) =
        collect_preview(&mut command, limit, line_limit).map_err(|error| trace.failed(error))?;
    let std::process::Output {
        stdout: bytes,
        status,
        stderr,
    } = output;
    let is_diff = line_limit.is_some();
    let result = if status.success() || truncated && !is_diff {
        Ok(())
    } else if is_diff {
        finish_diff(
            false,
            decode_p4_text(&bytes).into_owned(),
            decode_p4_text(&stderr).into_owned(),
        )
        .map(drop)
    } else {
        finish_parts(false, String::new(), decode_p4_text(&stderr).into_owned()).map(drop)
    };
    trace.finish(
        Status::of(&result),
        CommandOutput {
            status: Some(status),
            stdout: &bytes,
            stderr: &stderr,
        },
        None,
    );
    result?;
    Ok((bytes, truncated))
}

// Keep cancellation responsive while either pipe is silent. The same byte and
// line caps apply to normal and cancellable reads, including p4 print.
fn collect_preview(
    command: &mut Command,
    limit: usize,
    line_limit: Option<usize>,
) -> AppResult<(std::process::Output, bool)> {
    activity::check_cancelled()?;
    let (child, tree) = crate::platform::spawn_probe_command(command)
        .map_err(|err| p4_start_error(command.get_program(), err))?;
    let mut process = OwnedChild::new(child, Some(tree));
    let (sender, receiver) = mpsc::channel();
    for (stdout, mut pipe) in process.pipes() {
        let sender = sender.clone();
        thread::spawn(move || {
            let result = if stdout {
                read_prefix(BufReader::new(pipe), limit, line_limit)
            } else {
                let mut bytes = Vec::new();
                let _ = pipe.by_ref().take(65_536).read_to_end(&mut bytes);
                let _ = std::io::copy(&mut pipe, &mut std::io::sink());
                Ok((bytes, false))
            };
            let _ = sender.send((stdout, result));
        });
    }
    drop(sender);
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut truncated = false;
    let mut streams = 2;
    while streams > 0 {
        activity::check_cancelled()?;
        match receiver.recv_timeout(Duration::from_millis(25)) {
            Ok((is_stdout, result)) => {
                let (bytes, clipped) = result?;
                if is_stdout {
                    stdout = bytes;
                    if clipped {
                        truncated = true;
                        process.terminate();
                    }
                } else {
                    stderr = bytes;
                }
                streams -= 1;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(AppError::msg("Could not read Perforce preview."))
            }
        }
    }
    let status = loop {
        activity::check_cancelled()?;
        if let Some(status) = process.try_wait()? {
            break status;
        }
        thread::sleep(Duration::from_millis(2));
    };
    process.disarm()?;
    Ok((
        std::process::Output {
            status,
            stdout,
            stderr,
        },
        truncated,
    ))
}

fn finish_diff(ok: bool, stdout: String, stderr: String) -> AppResult<String> {
    if ok || looks_like_diff(&stdout) {
        return Ok(stdout);
    }
    finish_parts(false, stdout, stderr)
}

pub fn run_p4_stream(
    env: &P4Env,
    args: &[&str],
    mut on_line: impl FnMut(&str) -> bool,
) -> AppResult<bool> {
    let mut command = prepared(require_p4()?, env, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut trace = CommandTrace::new(diagnostic_code(args), &command);
    let mut auth_error = None;
    let result = collect_activity_output(
        &mut command,
        Some(&mut |line| {
            if on_line(line) {
                return;
            }
            if let Err(error) = reject_untrusted_server(line) {
                auth_error = Some(error);
            } else if auth_error.is_none() && needs_login(line) {
                auth_error = Some(AppError::P4Login);
            }
        }),
    );
    trace.output(&result);
    let output = result?;
    if !output.status.success() {
        if let Some(error) = auth_error {
            return Err(error);
        }
        let message = combine(
            &String::from_utf8_lossy(&output.stderr),
            &String::from_utf8_lossy(&output.stdout),
        );
        reject_untrusted_server(&message)?;
        if needs_login(&message) {
            return Err(AppError::P4Login);
        }
    }
    Ok(output.status.success())
}

fn finish(output: std::process::Output) -> AppResult<String> {
    let stdout = decode_p4_text(&output.stdout).into_owned();
    let stderr = decode_p4_text(&output.stderr).into_owned();
    finish_parts(output.status.success(), stdout, stderr)
}

fn finish_parts(ok: bool, stdout: String, stderr: String) -> AppResult<String> {
    let message = combine(&stderr, &stdout);
    if !ok {
        reject_untrusted_server(&message)?;
    }
    if !ok && needs_login(&message) {
        return Err(AppError::P4Login);
    }
    if !ok {
        return Err(AppError::msg(if message.is_empty() {
            "p4 command failed".to_string()
        } else {
            message
        }));
    }
    Ok(stdout)
}

fn run_once(env: &P4Env, args: &[&str], input: Option<&str>) -> AppResult<std::process::Output> {
    let program = require_p4()?;
    let mut command = prepared(program, env, args);
    command.stdin(if input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut trace = CommandTrace::new(diagnostic_code(args), &command);
    // Sync estimates, revision lookups and auto-resolve run inside the same
    // scope as the transfer. They have no input and must stop with it.
    if input.is_none() && activity::current_cancel().is_some() {
        let result = collect_activity_output(&mut command, None);
        trace.output(&result);
        return result;
    }
    let result = (|| {
        let mut child = command
            .spawn()
            .map_err(|err| p4_start_error(command.get_program(), err))?;
        if let Some(text) = input {
            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(text.as_bytes())
                    .map_err(|err| AppError::msg(err.to_string()))?;
            }
        }
        child
            .wait_with_output()
            .map_err(|err| AppError::msg(err.to_string()))
    })();
    trace.output(&result);
    result
}

enum ActivityOutput {
    Bytes { stdout: bool, bytes: Vec<u8> },
    End,
}

fn decode_p4_text(bytes: &[u8]) -> std::borrow::Cow<'_, str> {
    #[cfg(windows)]
    {
        if let Ok(text) = std::str::from_utf8(bytes) {
            return text.into();
        }
        // Legacy Windows clients can emit tagged paths and diagnostics in the
        // system ANSI code page. Decode before using a path on disk.
        use windows_sys::Win32::Globalization::{MultiByteToWideChar, CP_ACP};
        if let Ok(len) = i32::try_from(bytes.len()) {
            let mut wide = vec![0u16; bytes.len()];
            // Input and output buffers are valid for the provided lengths.
            let used = unsafe {
                MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), len)
            };
            if used > 0 {
                return String::from_utf16_lossy(&wide[..used as usize]).into();
            }
        }
    }
    String::from_utf8_lossy(bytes)
}

fn collect_activity_output(
    command: &mut Command,
    mut on_line: Option<&mut dyn FnMut(&str)>,
) -> AppResult<std::process::Output> {
    activity::check_cancelled()?;
    let (child, tree) = crate::platform::spawn_probe_command(command)
        .map_err(|err| p4_start_error(command.get_program(), err))?;
    let mut process = OwnedChild::new(child, Some(tree));
    let (sender, receiver) = mpsc::sync_channel(32);
    // Read both pipes without blocking the loop that checks cancellation.
    for (stdout, pipe) in process.pipes() {
        let sender = sender.clone();
        let lines = on_line.is_some();
        thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut read = || -> std::io::Result<()> {
                loop {
                    let bytes = if lines {
                        let mut line = Vec::new();
                        read_record(&mut reader, &mut line, Record::Line, 1024 * 1024)?;
                        line
                    } else {
                        let chunk = reader.fill_buf()?.to_vec();
                        reader.consume(chunk.len());
                        chunk
                    };
                    if bytes.is_empty()
                        || sender
                            .send(Ok(ActivityOutput::Bytes { stdout, bytes }))
                            .is_err()
                    {
                        return Ok(());
                    }
                }
            };
            let _ = sender.send(read().map(|()| ActivityOutput::End));
        });
    }
    drop(sender);

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut stdout_excerpt = crate::diagnostics::Capture::default();
    let mut stderr_excerpt = crate::diagnostics::Capture::default();
    let poll = Duration::from_millis(30);
    let mut streams = 2;
    while streams > 0 {
        activity::check_cancelled()?;
        match receiver.recv_timeout(poll) {
            Ok(Ok(ActivityOutput::Bytes {
                stdout: is_stdout,
                bytes,
            })) => {
                if let Some(on_line) = on_line.as_mut() {
                    let excerpt = if is_stdout {
                        &mut stdout_excerpt
                    } else {
                        &mut stderr_excerpt
                    };
                    excerpt.append(&bytes);
                    let line = decode_p4_text(&bytes);
                    on_line(line.trim_end_matches(['\r', '\n']));
                } else if is_stdout {
                    stdout.extend(bytes);
                } else {
                    stderr.extend(bytes);
                }
            }
            Ok(Ok(ActivityOutput::End)) => streams -= 1,
            Ok(Err(error)) => return Err(error.into()),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(AppError::msg("Could not read Perforce output."));
            }
        }
    }
    // Keep the launcher unreaped while a helper can still own either pipe.
    let status = loop {
        if let Some(status) = process.try_wait()? {
            break status;
        }
        activity::check_cancelled()?;
        thread::sleep(poll);
    };
    process.disarm()?;
    if on_line.is_some() {
        stdout = stdout_excerpt.take();
        stderr = stderr_excerpt.take();
    }
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

// Windows CLI runtimes can expand bare wildcards before p4 parses its options.
// Keep server-side patterns quoted using the C runtime's argument encoding.
#[cfg(any(windows, test))]
fn quoted_windows_pattern(value: &str) -> String {
    let mut quoted = String::from("\"");
    let mut slashes = 0;
    for ch in value.chars() {
        if ch == '\\' {
            slashes += 1;
            continue;
        }
        quoted.extend(std::iter::repeat_n(
            '\\',
            slashes * if ch == '"' { 2 } else { 1 },
        ));
        if ch == '"' {
            quoted.push('\\');
        }
        quoted.push(ch);
        slashes = 0;
    }
    quoted.extend(std::iter::repeat_n('\\', slashes * 2));
    quoted.push('"');
    quoted
}

fn prepared(program: PathBuf, env: &P4Env, args: &[&str]) -> Command {
    let mut command = p4_command(program);
    if env.cwd.as_os_str().is_empty() {
        // Detection can run before a client root exists.
    } else if env.cwd.is_dir() {
        command.current_dir(&env.cwd);
        // On Unix p4 prefers an inherited PWD over the process working directory.
        command.arg("-d").arg(&env.cwd);
    }
    if !env.port.is_empty() {
        command.arg("-p").arg(&env.port);
    }
    if !env.user.is_empty() {
        command.arg("-u").arg(&env.user);
    }
    if !env.client.is_empty() {
        command.arg("-c").arg(&env.client);
    }
    if !env.charset.is_empty() {
        command.arg("-C").arg(&env.charset);
    }
    for arg in args {
        #[cfg(windows)]
        if arg.contains(['*', '?']) {
            use std::os::windows::process::CommandExt;
            command.raw_arg(quoted_windows_pattern(arg));
            continue;
        }
        command.arg(arg);
    }
    command.env_remove("P4PASSWD");
    command
}

fn p4_start_error(program: &std::ffi::OsStr, error: std::io::Error) -> AppError {
    if matches!(
        error.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
    ) && !crate::locate::is_executable(Path::new(program))
    {
        AppError::P4Missing
    } else {
        AppError::msg(format!("Could not start Perforce: {error}"))
    }
}

pub fn login(env: &P4Env, password: &str) -> AppResult<()> {
    if password.is_empty() {
        return Err(AppError::msg("Password is required."));
    }
    let mut bare = env.clone();
    bare.client.clear();
    let output = run_p4(&bare, &["login"], Some(&format!("{password}\n")))?;
    if output.status.success() {
        return Ok(());
    }
    let message = output_message(&output);
    let lower = message.to_ascii_lowercase();
    if lower.contains("password") || needs_login(&message) {
        return Err(AppError::msg("Perforce rejected that password."));
    }
    Err(AppError::msg(if message.is_empty() {
        "p4 login failed".to_string()
    } else {
        message
    }))
}

fn output_message(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    combine(&stderr, &stdout)
}

fn combine(stderr: &str, stdout: &str) -> String {
    [stderr.trim(), stdout.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn needs_trust(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("p4 trust") || lower.contains("authenticity of")
}

fn reject_untrusted_server(message: &str) -> AppResult<()> {
    if needs_trust(message) {
        return Err(AppError::msg(
            "Perforce server identity is not trusted. Verify the server fingerprint with your administrator, then establish trust with p4 before reconnecting.",
        ));
    }
    Ok(())
}

fn needs_login(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("please login")
        || lower.contains("session has expired")
        || lower.contains("ticket expired")
        || (lower.contains("password")
            && (lower.contains("invalid") || lower.contains("unset") || lower.contains("expired")))
}

fn looks_like_diff(text: &str) -> bool {
    text.lines().any(|line| {
        line.starts_with("@@")
            || line.starts_with("==== ")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn bulk_writes_preserve_flags_and_files_in_one_ephemeral_list() {
        let files: Vec<_> = (0..4096).map(|i| format!("//depot/file {i}.txt")).collect();
        let flags = ["shelve", "-f", "-c", "42"];
        let file = super::with_file_args(&flags, &files, false, |argv| {
            assert_eq!(&argv[..3], ["-b", "4096", "-x"]);
            assert_eq!(&argv[4..], flags);
            let text = std::fs::read_to_string(argv[3]).unwrap();
            assert!(text.lines().eq(files.iter().map(String::as_str)));
            Ok(std::path::PathBuf::from(argv[3]))
        })
        .unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn file_lists_keep_ambiguous_paths_native_and_limit_long_arguments() {
        let flags = ["revert", "-a"];
        for path in ["//depot/line\nbreak", "//depot/trailing ", "//depot/é.txt"] {
            let files = vec![path.to_string(); 128];
            super::with_file_args(&flags, &files, false, |argv| {
                assert_eq!(&argv[..2], flags);
                assert_eq!(&argv[2..], files);
                Ok(())
            })
            .unwrap();
        }
        let files = vec!["a".repeat(1500); 20];
        super::with_file_args(&flags, &files, false, |argv| {
            assert_eq!(&argv[..3], ["-b", "20", "-x"]);
            Ok(())
        })
        .unwrap();
        let unicode = vec!["é".repeat(500); 40];
        assert!(super::file_batches(&unicode).all(|chunk| chunk.len() < 40));
    }

    #[test]
    fn preview_prefix_distinguishes_an_exact_end_from_omitted_content() {
        use super::read_prefix;
        let bytes = b"one\r\ntwo\nthree";
        assert_eq!(
            read_prefix(&bytes[..], 100, Some(1)).unwrap(),
            (b"one\r\n".to_vec(), true)
        );
        assert_eq!(
            read_prefix(&bytes[..], 6, None).unwrap(),
            (b"one\r\nt".to_vec(), true)
        );
        assert_eq!(
            read_prefix(&bytes[..], bytes.len(), Some(3)).unwrap(),
            (bytes.to_vec(), false)
        );
        assert_eq!(
            read_prefix(&b"one\n"[..], 4, Some(1)).unwrap(),
            (b"one\n".to_vec(), false)
        );
    }
    #[cfg(unix)]
    use super::collect_activity_output;
    use super::{prepared, P4Env, P4Jobs, Perforce};
    #[cfg(unix)]
    use crate::activity;
    use std::path::Path;
    #[cfg(unix)]
    use std::process::Stdio;
    use std::sync::Arc;
    #[cfg(unix)]
    use std::thread;
    #[cfg(unix)]
    use std::time::{Duration, Instant};

    #[cfg(windows)]
    #[test]
    fn tagged_paths_preserve_the_windows_command_encoding() {
        use std::os::windows::process::ExitStatusExt;
        use windows_sys::Win32::Globalization::GetACP;

        // GetACP has no arguments or memory preconditions.
        let (name, bytes): (&str, &[u8]) = match unsafe { GetACP() } {
            936 => ("\u{6587}\u{4ef6}", b"\xce\xc4\xbc\xfe"),
            1252 => ("caf\u{e9}", b"caf\xe9"),
            _ => ("caf\u{e9}", "caf\u{e9}".as_bytes()),
        };
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: [b"... path C:\\workspace\\".as_slice(), bytes, b".txt\r\n"].concat(),
            stderr: Vec::new(),
        };
        assert_eq!(
            super::finish(output).unwrap(),
            format!("... path C:\\workspace\\{name}.txt\r\n")
        );
    }

    #[test]
    fn windows_patterns_stay_one_quoted_argument() {
        use super::quoted_windows_pattern;

        assert_eq!(quoted_windows_pattern("*"), r#""*""#);
        assert_eq!(quoted_windows_pattern("*release*"), r#""*release*""#);
        assert_eq!(quoted_windows_pattern("owner?*"), r#""owner?*""#);
        assert_eq!(
            quoted_windows_pattern("*release notes*"),
            r#""*release notes*""#
        );
        assert_eq!(quoted_windows_pattern(r#"*a"b*"#), r#""*a\"b*""#);
        assert_eq!(quoted_windows_pattern(r#"*a\"b*"#), r#""*a\\\"b*""#);
        assert_eq!(
            quoted_windows_pattern(r"C:\folder\*\"),
            r#""C:\folder\*\\""#
        );
    }

    #[test]
    fn prepared_preserves_server_patterns_without_local_expansion() {
        let env = P4Env {
            cwd: Default::default(),
            port: String::new(),
            user: String::new(),
            client: String::new(),
            charset: String::new(),
        };
        let command = prepared(
            "p4.exe".into(),
            &env,
            &["-ztag", "branches", "-E", "*", "-u", "owner?*", "-m", "201"],
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        #[cfg(windows)]
        assert_eq!(
            args,
            [
                "-ztag",
                "branches",
                "-E",
                r#""*""#,
                "-u",
                r#""owner?*""#,
                "-m",
                "201"
            ]
        );
        #[cfg(not(windows))]
        assert_eq!(
            args,
            ["-ztag", "branches", "-E", "*", "-u", "owner?*", "-m", "201"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn discovery_deadline_cancels_children_and_helpers_holding_output_pipes() {
        use std::process::Stdio;
        use std::time::{Duration, Instant};

        let temporary = tempfile::tempdir().unwrap();
        let marker = temporary.path().join("helper-survived");
        let mut command = crate::platform::background_command("/bin/sh");
        command
            .args([
                "-c",
                "(sleep 0.2; printf orphan > \"$1\") & exit 0",
                "probe-fixture",
            ])
            .arg(&marker)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (child, tree) = crate::platform::spawn_probe_command(&mut command).unwrap();
        let pid = child.id();
        let started = Instant::now();
        let error =
            super::probe_child(child, tree, started + Duration::from_millis(75)).unwrap_err();
        assert_eq!(error.to_string(), super::PROBE_TIMEOUT);
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid as i32), None).is_err());
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            !marker.exists(),
            "the probe left its pipe-holding helper running"
        );
    }

    #[cfg(unix)]
    #[test]
    fn oversized_sync_output_never_delivers_a_partial_file_record() {
        let mut command = crate::platform::background_command("/bin/sh");
        command
            .args(["-c", "printf '%1100000s' file"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut lines = Vec::new();
        let result =
            collect_activity_output(&mut command, Some(&mut |line| lines.push(line.len())));
        assert!(result.is_err());
        assert!(lines.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn activity_cancellation_stops_a_transfer_with_a_silent_pipe_holder() {
        let temporary = tempfile::tempdir().unwrap();
        let survived = temporary.path().join("helper-survived");
        let mut command = crate::platform::background_command("/bin/sh");
        command
            .args([
                "-c",
                "(sleep 1; printf orphan > \"$1\") & printf 'Syncing one file\\r\\n'; exit 0",
                "transfer-fixture",
            ])
            .arg(&survived)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let id = "test-p4-transfer";
        let mut lines = Vec::new();
        let result = activity::with_cancel(Some(id), || {
            let result = collect_activity_output(
                &mut command,
                Some(&mut |line| {
                    lines.push(line.to_string());
                    assert!(activity::cancel_activity(id));
                }),
            );
            assert!(result.unwrap_err().is_cancelled());
            // A later stage must not start after the transfer was cancelled.
            let mut next = crate::platform::background_command("not-an-executable");
            collect_activity_output(&mut next, None)
        });
        assert_eq!(lines, ["Syncing one file"]);
        assert!(result.unwrap_err().is_cancelled());
        assert!(!activity::cancel_activity(id));
        std::thread::sleep(Duration::from_millis(1100));
        assert!(!survived.exists());
    }

    #[cfg(unix)]
    #[test]
    fn preview_can_cancel_before_output_and_stop_at_the_byte_limit() {
        let command = |script: &str| {
            let mut command = crate::platform::background_command("/bin/sh");
            command
                .args(["-c", script])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            command
        };
        let id = "test-cancel-preview";
        let started = Instant::now();
        let cancelled = activity::with_cancel(Some(id), || {
            let cancel = thread::spawn(move || {
                thread::sleep(Duration::from_millis(100));
                activity::cancel_activity(id);
            });
            let result = super::collect_preview(&mut command("sleep 6"), 32, None);
            cancel.join().unwrap();
            result
        });
        assert!(cancelled.unwrap_err().is_cancelled());
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "silent preview was not cancelled"
        );
        let (output, truncated) =
            super::collect_preview(&mut command("yes abcdef"), 3, None).unwrap();
        assert!(truncated);
        assert_eq!(output.stdout, b"abc");
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[cfg(unix)]
    #[test]
    fn activity_cancellation_stops_a_silent_sync_estimate() {
        let temporary = tempfile::tempdir().unwrap();
        let started = temporary.path().join("started");
        let mut command = crate::platform::background_command("/bin/sh");
        command
            .args(["-c", "touch \"$1\"; sleep 5", "estimate-fixture"])
            .arg(&started)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let id = "test-p4-estimate";
        let other = "test-independent-activity";
        let result = activity::with_cancel(Some(other), || {
            let result = activity::with_cancel(Some(id), || {
                let cancel = thread::spawn(move || {
                    let deadline = Instant::now() + Duration::from_secs(2);
                    while !started.exists() && Instant::now() < deadline {
                        thread::sleep(Duration::from_millis(10));
                    }
                    assert!(started.exists());
                    assert!(activity::cancel_activity(id));
                });
                let start = Instant::now();
                let result = collect_activity_output(&mut command, None);
                cancel.join().unwrap();
                assert!(start.elapsed() < Duration::from_secs(4));
                result
            });
            assert!(result.unwrap_err().is_cancelled());
            assert!(!activity::cancel_activity(id));
            activity::check_cancelled()
        });
        assert!(result.is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn discovery_bounds_output_and_keeps_successful_output_intact() {
        use std::time::{Duration, Instant};

        let mut command = crate::platform::background_command("/bin/sh");
        command.args(["-c", "printf 'workspace\\n'; printf 'diagnostic\\n' >&2"]);
        let output =
            super::probe_output(&mut command, Instant::now() + Duration::from_secs(2)).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"workspace\n");
        assert_eq!(output.stderr, b"diagnostic\n");

        for pipe in ["", " >&2"] {
            let mut command = crate::platform::background_command("/bin/sh");
            command.args([
                "-c",
                &format!("while :; do printf '0123456789abcdef0123456789abcdef'{pipe}; done"),
            ]);
            let error = super::probe_output(&mut command, Instant::now() + Duration::from_secs(2))
                .unwrap_err();
            assert_eq!(
                error.to_string(),
                "Perforce workspace discovery output is too large."
            );
        }
    }

    #[test]
    fn discovery_does_not_launch_after_its_shared_deadline_or_accept_mutations() {
        let mut command = crate::platform::background_command("not-a-probe-executable");
        let error = super::probe_output(&mut command, std::time::Instant::now()).unwrap_err();
        assert_eq!(error.to_string(), super::PROBE_TIMEOUT);
        let env = P4Env {
            cwd: std::path::PathBuf::new(),
            port: String::new(),
            user: String::new(),
            client: String::new(),
            charset: String::new(),
        };
        for args in [
            &["set", "P4PORT=other.example.com:1666"][..],
            &["trust", "-y"][..],
            &["sync"][..],
        ] {
            let error = super::run_p4_probe(&env, args, std::time::Instant::now()).unwrap_err();
            assert_eq!(error.to_string(), "That command is not a repository probe.");
        }
    }

    #[test]
    fn workspace_commands_override_the_launch_directory_and_connection() {
        let temporary = tempfile::tempdir().unwrap();
        let env = P4Env {
            cwd: temporary.path().to_path_buf(),
            port: "ssl:perforce.example.com:1666".into(),
            user: "alice".into(),
            client: "dev-pc".into(),
            charset: "utf8".into(),
        };
        let command = prepared("p4".into(), &env, &["reconcile", "-e", "-a", "-d"]);
        let args: Vec<_> = command.get_args().collect();
        assert_eq!(command.get_current_dir(), Some(temporary.path()));
        assert!(!command.get_envs().any(|(key, _)| key == "P4CONFIG"));
        assert_eq!(args[0], "-d");
        assert_eq!(args[1], temporary.path());
        assert_eq!(
            &args[2..],
            [
                "-p",
                "ssl:perforce.example.com:1666",
                "-u",
                "alice",
                "-c",
                "dev-pc",
                "-C",
                "utf8",
                "reconcile",
                "-e",
                "-a",
                "-d",
            ]
        );
    }

    #[test]
    fn depot_search_replacements_and_cancellation_stay_in_their_workspace() {
        let jobs = P4Jobs::default();
        let first = P4Env {
            cwd: Path::new("/work/client").to_path_buf(),
            port: "ssl:perforce.example.com:1666".into(),
            user: "alice".into(),
            client: "dev-pc".into(),
            charset: "utf8".into(),
        };
        let first_job = jobs.get(&first);
        let first_generation = first_job.begin();

        let mut second = first.clone();
        second.client = "build-pc".into();
        let second_job = jobs.get(&second);
        let second_generation = second_job.begin();
        assert!(!Arc::ptr_eq(&first_job, &second_job));
        assert_eq!(first_job.current(), first_generation);

        let replacement = jobs.get(&first);
        assert!(Arc::ptr_eq(&first_job, &replacement));
        assert_ne!(replacement.begin(), first_generation);
        assert_eq!(second_job.current(), second_generation);

        jobs.cancel(&first);
        assert_eq!(second_job.current(), second_generation);
        jobs.cancel(&second);
        assert_ne!(second_job.current(), second_generation);

        for index in 0..4 {
            let mut different = first.clone();
            match index {
                0 => different.cwd = Path::new("/work/other").to_path_buf(),
                1 => different.port = "ssl:other.example.com:1666".into(),
                2 => different.user = "bob".into(),
                _ => different.charset.clear(),
            }
            assert!(!Arc::ptr_eq(&first_job, &jobs.get(&different)));
        }
    }

    #[test]
    fn accepts_only_a_file_named_p4() {
        assert!(Perforce.matches(Path::new("p4")));
        assert!(Perforce.matches(Path::new("p4.exe")));
        assert!(Perforce.matches(Path::new("P4.CMD")));
        assert!(!Perforce.matches(Path::new("p4v.exe")));
        assert!(!Perforce.matches(Path::new("p4d.exe")));
        assert!(Perforce.validate("").is_ok());
        assert!(Perforce.validate("p4v.exe").is_err());
    }

    #[test]
    fn extra_paths_drop_duplicates_and_other_tools() {
        let extras = Perforce
            .prepare(
                "",
                vec![
                    "/opt/perforce/p4".into(),
                    "/opt/perforce/p4".into(),
                    "/opt/perforce/p4v".into(),
                ],
                None,
            )
            .unwrap()
            .1;
        assert_eq!(extras, vec!["/opt/perforce/p4".to_string()]);
    }

    #[test]
    fn does_not_accept_unverified_tls_fingerprints() {
        let message = super::finish_parts(
            false,
            String::new(),
            "Run p4 trust to verify authenticity of the server.".into(),
        )
        .unwrap_err()
        .to_string();
        assert!(message.contains("Verify the server fingerprint"));
        assert!(!message.contains("trust -y"));
        assert!(super::finish_parts(true, "normal result".into(), String::new()).is_ok());
    }

    #[test]
    fn file_content_cannot_trigger_credential_or_trust_prompts() {
        let content = "@@ -1 +1 @@\n-session has expired\n+please login and run p4 trust\n";
        assert_eq!(
            super::finish_diff(false, content.into(), String::new()).unwrap(),
            content
        );
        assert_eq!(
            super::finish_parts(true, "please login".into(), String::new()).unwrap(),
            "please login"
        );
        assert_eq!(
            super::finish_diff(false, String::new(), "Your session has expired.".into())
                .unwrap_err()
                .to_string(),
            crate::error::P4_LOGIN
        );
    }

    #[test]
    fn reports_a_removed_p4_executable_with_the_recovery_error() {
        let error = super::p4_start_error(
            Path::new("rebaseraven-missing-executable/p4").as_os_str(),
            std::io::Error::from(std::io::ErrorKind::NotFound),
        );
        assert_eq!(error.to_string(), crate::error::P4_MISSING);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_unix_p4_files_without_execute_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("rebaseraven-p4-mode-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("p4");
        std::fs::write(&path, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            Perforce
                .validate(&path.to_string_lossy())
                .unwrap_err()
                .to_string(),
            crate::error::P4_MISSING
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
