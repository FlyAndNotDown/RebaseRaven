//! Runs the `p4` executable the same way a terminal would.
//!
//! Flags on the command line carry the workspace (`-p`, `-u`, `-c`), so an
//! inherited `P4CONFIG` cannot silently switch servers mid-command.

pub(in crate::p4) mod read_session;

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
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
use crate::git::{DiffOptions, DiffWhitespace};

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
    if !selected.is_empty() && !is_p4_executable_name(Path::new(&selected)) {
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
    if is_p4_executable_name(&path) && crate::locate::is_executable(&path) {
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

fn is_p4_executable_name(path: &Path) -> bool {
    path.file_stem()
        .and_then(|stem| stem.to_str())
        .is_some_and(|stem| stem.eq_ignore_ascii_case("p4"))
}

fn same_p4_path(left: &str, right: &str) -> bool {
    fold_p4_path(left) == fold_p4_path(right)
}

fn fold_p4_path(path: &str) -> String {
    let slash = if cfg!(windows) {
        path.trim().replace('\\', "/")
    } else {
        path.trim().to_string()
    };
    let trimmed = slash.trim_end_matches('/');
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
}

pub fn validate_p4_choice(path: &str) -> AppResult<()> {
    let path = path.trim();
    if path.is_empty() {
        return Ok(());
    }
    let file = Path::new(path);
    if !is_p4_executable_name(file) {
        return Err(AppError::msg("Choose a file named p4."));
    }
    if !crate::locate::is_executable(file) {
        return Err(AppError::P4Missing);
    }
    Ok(())
}

pub fn normalize_extra_p4_paths(paths: Vec<String>) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    for raw in paths {
        let path = raw.trim();
        if path.is_empty() || !is_p4_executable_name(Path::new(path)) {
            continue;
        }
        if kept.iter().any(|existing| same_p4_path(existing, path)) {
            continue;
        }
        kept.push(path.to_string());
    }
    kept
}

pub fn prepare_p4_prefs(p4_path: &str, extras: Vec<String>) -> AppResult<(String, Vec<String>)> {
    let mut p4_path = p4_path.trim().to_string();
    let on_path = p4_on_path();
    if !p4_path.is_empty() {
        if let Some(found) = &on_path {
            if same_p4_path(&p4_path, found) {
                p4_path.clear();
            }
        }
    }
    validate_p4_choice(&p4_path)?;
    let mut extras = normalize_extra_p4_paths(extras);
    if let Some(found) = &on_path {
        extras.retain(|path| !same_p4_path(path, found));
    }
    if !p4_path.is_empty() && !extras.iter().any(|path| same_p4_path(path, &p4_path)) {
        extras.insert(0, p4_path.clone());
    }
    Ok((p4_path, extras))
}

pub fn check_p4_executable(path: &str) -> AppResult<()> {
    validate_p4_choice(path)?;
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

pub(super) fn file_batches(paths: &[String]) -> std::slice::Chunks<'_, String> {
    // Older clients decode argument files in the host code page. Keep native
    // argument passing for Unicode and any whitespace significant to the path.
    let argument_file = paths.iter().all(|path| {
        path.is_ascii() && !path.contains(['\r', '\n']) && !path.ends_with(char::is_whitespace)
    });
    paths.chunks(if argument_file {
        512
    } else {
        DIRECT_FILE_BATCH
    })
}

pub(super) fn run_p4_files(
    env: &P4Env,
    args: &[&str],
    paths: &[String],
) -> AppResult<std::process::Output> {
    if paths.len() <= DIRECT_FILE_BATCH {
        let argv: Vec<_> = args
            .iter()
            .copied()
            .chain(paths.iter().map(String::as_str))
            .collect();
        return run_p4(env, &argv, None);
    }
    let mut list = tempfile::NamedTempFile::new()?;
    for path in paths {
        writeln!(list, "{path}")?;
    }
    let file = list
        .path()
        .to_str()
        .ok_or_else(|| AppError::msg("Could not read the Perforce file list."))?;
    let argv: Vec<_> = ["-x", file]
        .into_iter()
        .chain(args.iter().copied())
        .collect();
    run_p4(env, &argv, None)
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

/// Own the child until its result is collected, so a stop never targets a
/// recycled PID after an exited parent leaves its helpers holding the pipes.
struct OwnedChild {
    child: Child,
    tree: crate::platform::ProbeProcessTreeGuard,
    reaped: bool,
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        if !self.reaped {
            self.tree.terminate(self.child.id());
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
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
    let mut process = OwnedChild {
        child,
        tree,
        reaped: false,
    };
    let (sender, receiver) = mpsc::channel();
    for (stdout, pipe) in [
        (
            true,
            Box::new(process.child.stdout.take().expect("piped stdout")) as Box<dyn Read + Send>,
        ),
        (
            false,
            Box::new(process.child.stderr.take().expect("piped stderr")) as Box<dyn Read + Send>,
        ),
    ] {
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
        if let Some(status) = process.child.try_wait()? {
            process.reaped = true;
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

pub(super) fn unified_diff(options: DiffOptions) -> String {
    let context = if options.full_context {
        crate::git::FULL_CONTEXT_LINES
    } else {
        ""
    };
    match options.whitespace {
        DiffWhitespace::None => format!("-du{context}"),
        DiffWhitespace::Eol => format!("-du{context}l"),
        DiffWhitespace::All => format!("-du{context}w"),
    }
}

/// `p4 diff` can exit non-zero when the files differ. A diff body is still a result.
pub fn run_p4_diff(env: &P4Env, args: &[&str]) -> AppResult<String> {
    let output = run_once(env, args, None)?;
    finish_diff(
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

/// File previews are bounded independently of normal command and progress output.
pub fn read_file_prefix(env: &P4Env, spec: &str, limit: usize) -> AppResult<(Vec<u8>, bool)> {
    read_p4_prefix(env, &["print", "-q", spec], limit, None)
}

pub(super) fn preview_diff(
    env: &P4Env,
    args: &[&str],
    path: &str,
    limits: crate::git::DiffLimits,
) -> AppResult<crate::diff::FileDiff> {
    if activity::current_cancel().is_some() {
        return Ok(super::parse::parse_single_diff_limited(
            &run_p4_diff(env, args)?,
            path,
            limits.lines,
        ));
    }
    let (mut bytes, truncated) =
        read_p4_prefix(env, args, limits.bytes, Some(limits.lines * 2 + 16))?;
    if truncated && !bytes.ends_with(b"\n") {
        bytes.truncate(bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1));
    }
    let mut diff = super::parse::parse_single_diff_limited(
        &String::from_utf8_lossy(&bytes),
        path,
        limits.lines,
    );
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
    let mut child = command
        .spawn()
        .map_err(|err| trace.failed(p4_start_error(command.get_program(), err)))?;
    let stderr = child.stderr.take();
    let errors = thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = stderr {
            let _ = pipe.by_ref().take(65_536).read_to_end(&mut bytes);
            let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        }
        bytes
    });
    let read = read_prefix(
        BufReader::new(child.stdout.take().expect("piped stdout")),
        limit,
        line_limit,
    );
    let truncated = matches!(&read, Ok((_, true)));
    if truncated || read.is_err() {
        kill_pid(child.id());
    }
    let status = child.wait();
    let stderr = errors.join().unwrap_or_default();
    let native_status = status.as_ref().ok().copied();
    let (bytes, _) = read?;
    let status = status?;
    let is_diff = line_limit.is_some();
    let valid_patch = is_diff && looks_like_diff(&String::from_utf8_lossy(&bytes));
    let success = status.success() || valid_patch || truncated && !is_diff;
    trace.finish(
        if success {
            Status::Success
        } else {
            Status::Failure
        },
        CommandOutput {
            status: native_status,
            stdout: &bytes,
            stderr: &stderr,
        },
        None,
    );
    if !success {
        finish_parts(
            false,
            if is_diff {
                decode_p4_text(&bytes).into_owned()
            } else {
                String::new()
            },
            decode_p4_text(&stderr).into_owned(),
        )?;
    }
    Ok((bytes, truncated))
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
    let mut process = OwnedChild {
        child,
        tree,
        reaped: false,
    };
    let (sender, receiver) = mpsc::sync_channel(32);
    // Read both pipes without blocking the loop that checks cancellation.
    for (stdout, pipe) in [
        (
            true,
            Box::new(process.child.stdout.take().expect("piped stdout")) as Box<dyn Read + Send>,
        ),
        (
            false,
            Box::new(process.child.stderr.take().expect("piped stderr")) as Box<dyn Read + Send>,
        ),
    ] {
        let sender = sender.clone();
        let lines = on_line.is_some();
        thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut read = || -> std::io::Result<()> {
                loop {
                    let bytes = if lines {
                        let mut line = Vec::new();
                        reader.read_until(b'\n', &mut line)?;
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
        if let Some(status) = process.child.try_wait()? {
            process.reaped = true;
            break status;
        }
        activity::check_cancelled()?;
        thread::sleep(poll);
    };
    process.tree.disarm()?;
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
    use super::{
        is_p4_executable_name, normalize_extra_p4_paths, prepared, validate_p4_choice, P4Env,
        P4Jobs,
    };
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
        assert!(is_p4_executable_name(Path::new("p4")));
        assert!(is_p4_executable_name(Path::new("p4.exe")));
        assert!(is_p4_executable_name(Path::new("P4.CMD")));
        assert!(!is_p4_executable_name(Path::new("p4v.exe")));
        assert!(!is_p4_executable_name(Path::new("p4d.exe")));
        assert!(validate_p4_choice("").is_ok());
        assert!(validate_p4_choice("p4v.exe").is_err());
    }

    #[test]
    fn extra_paths_drop_duplicates_and_other_tools() {
        let extras = normalize_extra_p4_paths(vec![
            "/opt/perforce/p4".into(),
            "/opt/perforce/p4".into(),
            "/opt/perforce/p4v".into(),
        ]);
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
    fn keeps_unix_executable_paths_distinct_by_case() {
        assert_eq!(
            super::same_p4_path("/work/P4/p4", "/work/p4/p4"),
            cfg!(windows)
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
            validate_p4_choice(&path.to_string_lossy())
                .unwrap_err()
                .to_string(),
            crate::error::P4_MISSING
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
