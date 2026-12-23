//! Shared ownership and streaming for cancellable command-line tools.

use crate::platform::{kill_process_tree, ProbeProcessTreeGuard};
use std::io::{self, BufRead, Read};
use std::process::{Child, ExitStatus};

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
