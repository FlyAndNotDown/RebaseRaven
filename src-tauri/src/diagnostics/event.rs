use std::fmt;

use chrono::{DateTime, Local, NaiveDateTime};

use crate::error::AppResult;

use super::command::{write_detail, CommandReport};
use super::MAX_TIMESTAMP_MS;

const TIME_FORMAT: &str = "%Y-%m-%d %H:%M:%S%.3f";
const LEGACY_TIME_FORMAT: &str = "%Y-%m-%d %H:%M:%S%.3f %:z";
const MAX_LINE_BYTES: usize = 16 * 1024;

/// Internal event identifiers for filtering and rate limits.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Code {
    AppStarted,
    UiReady,
    SaveSession,
    SaveLayout,
    UpdateCheck,
    UpdateDownload,
    UpdateInstall,
    UpdateRestart,
    GitOpen,
    GitSnapshot,
    GitSnapshotWait,
    GitMetadata,
    GitOperation,
    GitStatus,
    GitDiff,
    GitHistory,
    GitFetch,
    GitBackgroundFetch,
    GitPull,
    GitPush,
    GitClone,
    GitCommit,
    GitStage,
    GitWorkspace,
    GitStash,
    PerforceOperation,
    PerforceInfo,
    PerforceLogin,
    PerforceStatus,
    PerforceHistory,
    PerforceDiff,
    PerforceSync,
    PerforceSyncPlan,
    PerforceSyncFirstFile,
    PerforceGetLatest,
    PerforceSyncPreview,
    PerforceResolve,
    PerforceSubmit,
    PerforceChange,
    PerforceShelf,
    PerforceRevert,
    PerforceOpen,
    DiagnosticsExport,
    DiagnosticsDropped,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Status {
    Started,
    Running,
    Output,
    Success,
    Failure,
    Cancelled,
}

impl Status {
    pub(crate) fn of<T>(result: &AppResult<T>) -> Self {
        match result {
            Ok(_) => Self::Success,
            Err(error) if error.is_cancelled() => Self::Cancelled,
            Err(_) => Self::Failure,
        }
    }
    pub(super) fn level(self) -> log::Level {
        match self {
            Self::Started | Self::Running | Self::Output | Self::Success => log::Level::Info,
            Self::Failure => log::Level::Error,
            Self::Cancelled => log::Level::Warn,
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Running => "is still running",
            Self::Output => "produced more output",
            Self::Success => "completed",
            Self::Failure => "failed",
            Self::Cancelled => "was cancelled",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Category {
    UI,
    Git,
    P4,
    Update,
    Diagnostics,
}

impl Code {
    pub(super) fn category(self) -> Category {
        match self {
            Self::AppStarted | Self::UiReady | Self::SaveSession | Self::SaveLayout => Category::UI,
            Self::UpdateCheck
            | Self::UpdateDownload
            | Self::UpdateInstall
            | Self::UpdateRestart => Category::Update,
            Self::GitOpen
            | Self::GitSnapshot
            | Self::GitSnapshotWait
            | Self::GitMetadata
            | Self::GitOperation
            | Self::GitStatus
            | Self::GitDiff
            | Self::GitHistory
            | Self::GitFetch
            | Self::GitBackgroundFetch
            | Self::GitPull
            | Self::GitPush
            | Self::GitClone
            | Self::GitCommit
            | Self::GitStage
            | Self::GitWorkspace
            | Self::GitStash => Category::Git,
            Self::DiagnosticsExport | Self::DiagnosticsDropped => Category::Diagnostics,
            _ => Category::P4,
        }
    }

    fn write_message(self, status: Status, log: &mut fmt::Formatter<'_>) -> fmt::Result {
        let operation = match self {
            Self::AppStarted => return log.write_str("Application started"),
            Self::UiReady => return log.write_str("Main window ready"),
            Self::SaveSession => "Saving the workspace session",
            Self::SaveLayout => "Saving the panel layout",
            Self::UpdateCheck => "Update check",
            Self::UpdateDownload => "Update download",
            Self::UpdateInstall => "Update installation",
            Self::UpdateRestart => return log.write_str("Restarting after the update"),
            Self::GitOpen if status == Status::Started => {
                return log.write_str("Opening the repository")
            }
            Self::GitOpen if status == Status::Success => {
                return log.write_str("Repository opened")
            }
            Self::GitOpen => "Opening the repository",
            Self::GitSnapshot => "Workspace refresh",
            Self::GitSnapshotWait => "Waiting for the workspace refresh",
            Self::GitHistory => "Commit history request",
            Self::GitMetadata => "Repository metadata request",
            Self::GitOperation => "Repository operation",
            Self::GitStatus => "Working tree status check",
            Self::GitDiff | Self::PerforceDiff => "Diff request",
            Self::GitFetch => "Fetch",
            Self::GitBackgroundFetch => "Background fetch",
            Self::GitPull => "Pull",
            Self::GitPush => "Push",
            Self::GitClone => "Repository clone",
            Self::GitCommit => "Commit",
            Self::GitStage => "Index update",
            Self::GitWorkspace => "Workspace update",
            Self::GitStash => "Stash update",
            Self::PerforceOperation => "Workspace command",
            Self::PerforceInfo => "Server information request",
            Self::PerforceLogin => "Login",
            Self::PerforceStatus => "File status request",
            Self::PerforceHistory => "File history request",
            Self::PerforceSync => "Workspace sync",
            Self::PerforceSyncPreview => "Sync preview",
            Self::PerforceSubmit => "Changelist submission",
            Self::PerforceChange => "Changelist update",
            Self::PerforceShelf => "Shelf update",
            Self::PerforceRevert => "Reverting files",
            Self::PerforceOpen => "Opening files",
            Self::PerforceResolve => "Conflict resolution check",
            Self::PerforceSyncPlan => "Sync preparation",
            Self::PerforceSyncFirstFile => return log.write_str("Received the first sync update"),
            Self::PerforceGetLatest => "Workspace update",
            Self::DiagnosticsExport => "Diagnostics export",
            Self::DiagnosticsDropped => return log.write_str("The diagnostic queue filled up"),
        };
        write!(log, "{operation} {}", status.message())
    }
}

#[derive(Debug)]
pub(super) struct Event {
    pub(super) time_unix_ms: u64,
    pub(super) code: Code,
    pub(super) status: Status,
    pub(super) duration_ms: Option<u64>,
    pub(super) reason: Option<String>,
    pub(super) command: Option<CommandReport>,
}

impl fmt::Display for Event {
    fn fmt(&self, log: &mut fmt::Formatter<'_>) -> fmt::Result {
        let time = DateTime::from_timestamp_millis(self.time_unix_ms as i64)
            .expect("bounded diagnostic timestamp")
            .with_timezone(&Local);
        write!(
            log,
            "[{}][{}][{:?}] ",
            time.format(TIME_FORMAT),
            self.status.level(),
            self.code.category(),
        )?;
        self.code.write_message(self.status, log)?;
        if let Some(ms) = self.duration_ms {
            let preposition = if self.status == Status::Success {
                "in"
            } else {
                "after"
            };
            if ms < 1000 {
                write!(log, " {preposition} {ms} ms")?;
            } else {
                write!(log, " {preposition} {} s", ms as f64 / 1000.0)?;
            }
        }
        if let Some(command) = &self.command {
            command.write_exit(log)?;
        }
        writeln!(log, ".")?;
        if let Some(command) = &self.command {
            // A trace records its invocation at start. Keep failures self-contained.
            if !command.has_context()
                || matches!(
                    self.status,
                    Status::Started | Status::Failure | Status::Cancelled
                )
            {
                command.write_context(log)?;
            }
        }
        if let Some(reason) = &self.reason {
            let stderr = self
                .command
                .as_ref()
                .and_then(|command| command.stderr.as_deref());
            if stderr.map(str::trim) != Some(reason.trim()) {
                write_detail(log, "Error", reason)?;
            }
        }
        if let Some(command) = &self.command {
            command.write_output(log)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum LineKind {
    Legacy,
    PipedHeader,
    PipedDetail,
    Header,
    Detail,
}

// Many consecutive timestamps share a second. Resolve local time once, then
// apply each record's milliseconds so the retention boundary stays precise.
#[derive(Default)]
struct LocalSecond {
    text: [u8; 19],
    millis: i64,
}

impl LocalSecond {
    fn parse(&mut self, time: &str) -> Option<i64> {
        let (second, fraction) = time.split_once('.')?;
        if second.len() != 19
            || fraction.len() != 3
            || !fraction.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        if self.text != second.as_bytes() {
            let local = NaiveDateTime::parse_from_str(second, "%Y-%m-%d %H:%M:%S").ok()?;
            // Keep both occurrences of a repeated hour until the later one expires.
            self.millis = local.and_local_timezone(Local).latest()?.timestamp_millis();
            self.text.copy_from_slice(second.as_bytes());
        }
        Some(self.millis + fraction.parse::<i64>().ok()?)
    }
}

fn detail_kind(detail: &str, previous: LineKind) -> Option<LineKind> {
    use LineKind::*;
    match previous {
        Legacy => None,
        Header | Detail => {
            if previous == Detail && detail.starts_with("    ") {
                return Some(Detail);
            }
            let (label, _) = detail.split_once(": ")?;
            matches!(
                label,
                "Command" | "Working directory" | "Error" | "Standard error" | "Output"
            )
            .then_some(Detail)
        }
        PipedHeader | PipedDetail => {
            let (label, _) = detail.split_once(" | ")?;
            if label.len() != 7 {
                return None;
            }
            let label = label.trim_end_matches(' ');
            (matches!(label, "command" | "cwd" | "error" | "stderr" | "stdout")
                || (previous == PipedDetail && label.is_empty()))
            .then_some(PipedDetail)
        }
    }
}

// Details inherit the timestamp of their header. A damaged or expired line
// breaks the block so its output cannot be attached to a different event.
fn retained_line(
    line: &[u8],
    cutoff: u64,
    previous: Option<LineKind>,
    local: &mut LocalSecond,
) -> Option<LineKind> {
    if line.len() > MAX_LINE_BYTES {
        return None;
    }
    let line = std::str::from_utf8(line.strip_suffix(b"\n")?).ok()?;
    if line.chars().any(|ch| ch.is_control() && ch != '\t') {
        return None;
    }
    if let Some(detail) = line.strip_prefix("    ") {
        return detail_kind(detail, previous?);
    }
    let (kind, time, level, rest) = if let Some(header) = line.strip_prefix('[') {
        let (time, rest) = header.split_once("][")?;
        let (level, rest) = rest.split_once("][")?;
        let kind = if time.len() == 23 {
            LineKind::Header
        } else {
            LineKind::Legacy
        };
        (kind, time, level, rest)
    } else {
        let (time, rest) = line.split_once("  ")?;
        let (level, rest) = rest.split_once("  [")?;
        (LineKind::PipedHeader, time, level.trim_end(), rest)
    };
    let (category, message) = rest.split_once("] ")?;
    let valid = match level {
        "INFO" | "WARN" | "ERROR" => {
            matches!(category, "UI" | "Git" | "P4" | "Update" | "Diagnostics")
        }
        "VERBOSE" => kind == LineKind::Legacy && category == "Commands",
        _ => false,
    };
    if !valid || message.is_empty() {
        return None;
    }
    let ms = if kind == LineKind::Header {
        local.parse(time)?
    } else {
        DateTime::parse_from_str(time, LEGACY_TIME_FORMAT)
            .ok()?
            .timestamp_millis()
    };
    (cutoff..=MAX_TIMESTAMP_MS)
        .contains(&u64::try_from(ms).ok()?)
        .then_some(kind)
}

pub(super) fn sanitize(mut contents: Vec<u8>, cutoff: u64) -> (Vec<u8>, usize) {
    let mut local = LocalSecond::default();
    let mut skipped = 0;
    let mut previous = None;
    let mut start = 0;
    let mut written = 0;
    // Compact in place. A damaged line must not double the segment's memory use.
    while start < contents.len() {
        let end = contents[start..]
            .iter()
            .position(|&b| b == b'\n')
            .map_or(contents.len(), |n| start + n + 1);
        previous = retained_line(&contents[start..end], cutoff, previous, &mut local);
        if previous.is_some() {
            if written != start {
                contents.copy_within(start..end, written);
            }
            written += end - start;
        } else {
            skipped += 1;
        }
        start = end;
    }
    contents.truncate(written);
    (contents, skipped)
}
