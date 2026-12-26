//! Shared ownership and streaming for cancellable command-line tools.

use crate::error::{AppError, AppResult};
use crate::platform::{kill_process_tree, spawn_probe_command, ProbeProcessTreeGuard};
use std::ffi::OsStr;
use std::io::{self, BufRead, Read, Write};
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

/// Drain output concurrently with stdin. Both directions can exceed pipe
/// capacity, and a scoped writer can borrow even a large form or path list.
pub(crate) fn output_with_input(
    command: &mut Command,
    input: &[u8],
    start_error: impl FnOnce(&OsStr, io::Error) -> AppError,
) -> AppResult<Output> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| start_error(command.get_program(), error))?;
    if input.is_empty() {
        return Ok(child.wait_with_output()?);
    }
    let mut stdin = child.stdin.take().expect("piped stdin");
    thread::scope(|scope| {
        let writer =
            match thread::Builder::new().spawn_scoped(scope, move || stdin.write_all(input)) {
                Ok(writer) => writer,
                Err(error) => {
                    drop(OwnedChild::new(child, None));
                    return Err(error.into());
                }
            };
        let output = child.wait_with_output()?;
        let sent = writer
            .join()
            .map_err(|_| AppError::msg("Command input writer failed."))?;
        // An early rejection often closes stdin. Preserve the command's
        // diagnostic instead of replacing it with a broken pipe error.
        if output.status.success() {
            sent?;
        }
        Ok(output)
    })
}

/// Keep the launcher unreaped while helpers may still hold pipes. After
/// try_wait succeeds, never signal a PID that the OS may have recycled.
pub(crate) struct OwnedChild {
    pub(crate) child: Child,
    tree: Option<ProbeProcessTreeGuard>,
    reaped: bool,
}

impl OwnedChild {
    pub(crate) fn new(child: Child, tree: Option<ProbeProcessTreeGuard>) -> Self {
        Self {
            child,
            tree,
            reaped: false,
        }
    }

    pub(crate) fn pipes(&mut self) -> [(bool, Box<dyn Read + Send>); 2] {
        [
            (
                true,
                Box::new(self.child.stdout.take().expect("piped stdout")),
            ),
            (
                false,
                Box::new(self.child.stderr.take().expect("piped stderr")),
            ),
        ]
    }

    pub(crate) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let status = self.child.try_wait()?;
        self.reaped = status.is_some();
        Ok(status)
    }

    pub(crate) fn disarm(&self) -> io::Result<()> {
        if let Some(tree) = &self.tree {
            tree.disarm()?;
        }
        Ok(())
    }

    pub(crate) fn terminate(&mut self) {
        if self.reaped {
            return;
        }
        let pid = self.child.id();
        if !self.tree.as_ref().is_some_and(|tree| tree.terminate(pid)) {
            kill_process_tree(pid);
        }
        let _ = self.child.kill();
    }

    pub(crate) fn reap_later(mut self) {
        if self.reaped {
            return;
        }
        self.terminate();
        // A background timeout must not block the caller on an OS wait.
        std::thread::spawn(move || self.wait());
    }

    fn wait(&mut self) {
        let _ = self.child.wait();
        self.reaped = true;
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        if !self.reaped {
            self.terminate();
            self.wait();
        }
    }
}

/// Independent byte limits for stdout and stderr, with one deadline for both
/// pipes and process exit. Keep the launcher unreaped until the pipes close.
#[derive(Clone, Copy)]
pub(crate) struct CaptureLimits {
    pub(crate) bytes: usize,
    pub(crate) timeout: &'static str,
    pub(crate) overflow: &'static str,
}

impl CaptureLimits {
    pub(crate) fn run(
        self,
        command: &mut Command,
        deadline: Instant,
        start_error: impl FnOnce(&OsStr, io::Error) -> AppError,
    ) -> AppResult<Output> {
        let probe = CommandProbe {
            deadline,
            timeout: self.timeout,
            cancel: None,
        };
        let (status, stdout, stderr) = probe.run(command, start_error, move |pipe| {
            read_bounded_bytes(pipe, self.bytes as u64)?.ok_or_else(|| AppError::msg(self.overflow))
        })?;
        Ok(Output {
            status,
            stdout,
            stderr,
        })
    }
}

/// Drain both pipes concurrently, keeping the launcher available for tree
/// cancellation until the readers finish. The deadline also covers child exit.
pub(crate) struct CommandProbe {
    pub(crate) deadline: Instant,
    pub(crate) timeout: &'static str,
    pub(crate) cancel: Option<Arc<AtomicBool>>,
}

impl CommandProbe {
    fn remaining(&self) -> AppResult<Duration> {
        if self
            .cancel
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
        {
            return Err(AppError::cancelled());
        }
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(AppError::msg(self.timeout));
        }
        Ok(remaining)
    }

    pub(crate) fn run<T: Send + 'static>(
        self,
        command: &mut Command,
        start_error: impl FnOnce(&OsStr, io::Error) -> AppError,
        read: impl Fn(Box<dyn Read + Send>) -> AppResult<T> + Copy + Send + 'static,
    ) -> AppResult<(ExitStatus, T, T)> {
        self.remaining()?;
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (child, tree) =
            spawn_probe_command(command).map_err(|err| start_error(command.get_program(), err))?;
        self.capture(child, tree, read)
    }

    fn capture<T: Send + 'static>(
        self,
        child: Child,
        tree: ProbeProcessTreeGuard,
        read: impl Fn(Box<dyn Read + Send>) -> AppResult<T> + Copy + Send + 'static,
    ) -> AppResult<(ExitStatus, T, T)> {
        let mut process = OwnedChild::new(child, Some(tree));
        let (sender, receiver) = mpsc::channel();
        for (stdout, pipe) in process.pipes() {
            let sender = sender.clone();
            thread::Builder::new().spawn(move || {
                let _ = sender.send((stdout, read(pipe)));
            })?;
        }
        drop(sender);
        let receive = || loop {
            let mut wait = self.remaining()?;
            if self.cancel.is_some() {
                wait = wait.min(Duration::from_millis(30));
            }
            match receiver.recv_timeout(wait) {
                Ok((stdout, result)) => return result.map(|value| (stdout, value)),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(AppError::msg("Command output reader failed."));
                }
            }
        };
        let (stdout_first, first) = receive()?;
        let (_, second) = receive()?;
        let (stdout, stderr) = if stdout_first {
            (first, second)
        } else {
            (second, first)
        };
        let status = loop {
            let remaining = self.remaining()?;
            if let Some(status) = process.try_wait()? {
                break status;
            }
            thread::sleep(remaining.min(Duration::from_millis(5)));
        };
        Ok((status, stdout, stderr))
    }
}

/// Return a complete response or None on overflow. Read at most one extra byte,
/// even if the tool continues producing output.
pub(crate) fn read_bounded_bytes(reader: impl Read, limit: u64) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    reader
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= limit).then_some(bytes))
}

#[derive(Clone, Copy)]
pub(crate) enum Record {
    /// CR or LF separates progress updates. Ignore blanks and drain excess bytes.
    Progress,
    /// Preserve LF and reject oversized records rather than forwarding partial paths.
    Line,
}

pub(crate) fn read_record(
    reader: &mut impl BufRead,
    buf: &mut Vec<u8>,
    kind: Record,
    limit: usize,
) -> io::Result<usize> {
    buf.clear();
    let progress = matches!(kind, Record::Progress);
    loop {
        let bytes = match reader.fill_buf() {
            Ok([]) => return Ok(buf.len()),
            Ok(bytes) => bytes,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        let end = bytes
            .iter()
            .position(|&b| b == b'\n' || (progress && b == b'\r'));
        let consumed = end.map_or(bytes.len(), |at| at + 1);
        let data = if progress {
            end.unwrap_or(consumed)
        } else {
            consumed
        };
        let remaining = limit - buf.len();
        if !progress && data > remaining {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Command output line exceeds the size limit.",
            ));
        }
        buf.extend_from_slice(&bytes[..data.min(remaining)]);
        reader.consume(consumed);
        if end.is_some() && !buf.is_empty() {
            return Ok(buf.len());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufReader;

    #[cfg(unix)]
    #[test]
    fn early_rejection_keeps_the_command_error_but_partial_success_is_not_silent() {
        let input = vec![b'x'; 2 * 1024 * 1024];
        let run = |script: &str| {
            let mut command = crate::platform::background_command("/bin/sh");
            command.args(["-c", script]);
            output_with_input(&mut command, &input, |_, error| error.into())
        };
        let output = run("exec 0<&-; printf 'invalid form' >&2; exit 3").unwrap();
        assert_eq!(output.status.code(), Some(3));
        assert_eq!(output.stderr, b"invalid form");
        assert!(run("exec 0<&-; exit 0").is_err());
    }

    #[test]
    fn command_drains_output_before_the_child_accepts_large_input() {
        const SIZE: usize = 2 * 1024 * 1024;
        const CHILD: &str = "REBASERAVEN_TEST_DUPLEX";
        if std::env::var_os(CHILD).is_some() {
            // A regression should fail rather than hang the entire test suite.
            thread::spawn(|| {
                thread::sleep(Duration::from_secs(5));
                std::process::exit(2);
            });
            io::stderr().write_all(&vec![b'e'; SIZE]).unwrap();
            io::stdout().write_all(&vec![b'o'; SIZE]).unwrap();
            let mut received = Vec::new();
            io::stdin().read_to_end(&mut received).unwrap();
            assert!(received.len() == SIZE && received.iter().all(|byte| *byte == b'i'));
            return;
        }

        let mut command = crate::platform::background_command(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "command_io::tests::command_drains_output_before_the_child_accepts_large_input",
                "--nocapture",
            ])
            .env(CHILD, "1");
        let output =
            output_with_input(&mut command, &vec![b'i'; SIZE], |_, err| err.into()).unwrap();
        assert!(output.status.success());
        assert!(output.stdout.len() >= SIZE);
        assert!(output.stderr.len() >= SIZE);
    }

    #[cfg(unix)]
    #[test]
    fn cancelling_a_probe_stops_both_blocked_readers_and_a_child_wait_after_eof() {
        for script in [
            "printf ready > \"$1\"; exec sleep 5",
            "exec 1>&- 2>&-; printf ready > \"$1\"; exec sleep 5",
        ] {
            let temporary = tempfile::tempdir().unwrap();
            let marker = temporary.path().join("started");
            let mut command = crate::platform::background_command("/bin/sh");
            command.args(["-c", script, "probe-fixture"]).arg(&marker);
            let cancel = Arc::new(AtomicBool::new(false));
            let started = Instant::now();
            thread::scope(|scope| {
                scope.spawn(|| {
                    while !marker.exists() {
                        assert!(started.elapsed() < Duration::from_secs(2));
                        thread::sleep(Duration::from_millis(5));
                    }
                    thread::sleep(Duration::from_millis(50));
                    cancel.store(true, Ordering::Relaxed);
                });
                let error = CommandProbe {
                    deadline: started + Duration::from_secs(4),
                    timeout: "Timeout",
                    cancel: Some(cancel.clone()),
                }
                .run(
                    &mut command,
                    |_, err| err.into(),
                    |pipe| Ok(io::read_to_string(pipe)?),
                )
                .unwrap_err();
                assert!(error.is_cancelled());
                assert!(started.elapsed() < Duration::from_secs(2));
            });
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_probe_keeps_the_streams_separate_regardless_of_completion_order() {
        for script in [
            "printf problem >&2; exec 2>&-; printf result",
            "printf result; exec 1>&-; printf problem >&2",
        ] {
            let mut command = crate::platform::background_command("/bin/sh");
            command.args(["-c", script]);
            let output = CaptureLimits {
                bytes: 64,
                timeout: "Timeout",
                overflow: "Overflow",
            }
            .run(
                &mut command,
                Instant::now() + Duration::from_secs(2),
                |_, err| err.into(),
            )
            .unwrap();
            assert!(output.status.success());
            assert_eq!(output.stdout, b"result");
            assert_eq!(output.stderr, b"problem");
        }
    }

    #[cfg(unix)]
    #[test]
    fn capture_deadline_also_limits_the_wait_after_both_pipes_close() {
        let mut command = crate::platform::background_command("/bin/sh");
        command.args(["-c", "exec 1>&- 2>&-; sleep 5"]);
        let started = Instant::now();
        let error = CaptureLimits {
            bytes: 1024,
            timeout: "Timed out",
            overflow: "Overflow",
        }
        .run(
            &mut command,
            started + Duration::from_millis(100),
            |_, err| err.into(),
        )
        .unwrap_err();
        assert_eq!(error.to_string(), "Timed out");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn capture_deadline_cancels_children_and_helpers_holding_output_pipes() {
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
        let error = CommandProbe {
            deadline: started + Duration::from_millis(75),
            timeout: "Timeout",
            cancel: None,
        }
        .capture(child, tree, |pipe| Ok(io::read_to_string(pipe)?))
        .unwrap_err();
        assert_eq!(error.to_string(), "Timeout");
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid as i32), None).is_err());
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            !marker.exists(),
            "the probe left its pipe-holding helper running"
        );
    }

    #[test]
    fn bounded_responses_stop_after_one_extra_byte_and_never_return_partial_data() {
        let mut input = b"abcdef".as_slice();
        assert_eq!(read_bounded_bytes(&mut input, 2).unwrap(), None);
        assert_eq!(input, b"def");
        assert_eq!(read_bounded_bytes(&mut input, 3).unwrap().unwrap(), b"def");
        assert_eq!(read_bounded_bytes(&mut input, 0).unwrap(), Some(Vec::new()));
        assert_eq!(read_bounded_bytes(&b"x"[..], 0).unwrap(), None);
        assert_eq!(
            read_bounded_bytes(&b"x"[..], u64::MAX).unwrap().unwrap(),
            b"x"
        );
    }

    #[test]
    fn lines_preserve_crlf_blank_lines_and_unterminated_paths() {
        let mut reader = BufReader::with_capacity(2, &b"a\r\n\nfile"[..]);
        let mut buf = Vec::new();
        for expected in [b"a\r\n".as_slice(), b"\n", b"file", b""] {
            assert_eq!(
                read_record(&mut reader, &mut buf, Record::Line, 4).unwrap(),
                expected.len()
            );
            assert_eq!(buf, expected);
        }
    }

    #[test]
    fn oversized_paths_fail_while_progress_drains_to_the_next_record() {
        let mut reader = BufReader::with_capacity(2, &b"abcdef\r\nok"[..]);
        let mut buf = Vec::new();
        assert_eq!(
            read_record(&mut reader, &mut buf, Record::Line, 3)
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
        assert!(buf.len() <= 3);
        let mut reader = BufReader::with_capacity(2, &b"abcdef\r\nok"[..]);
        read_record(&mut reader, &mut buf, Record::Progress, 3).unwrap();
        assert_eq!(buf, b"abc");
        read_record(&mut reader, &mut buf, Record::Progress, 3).unwrap();
        assert_eq!(buf, b"ok");
    }
}
