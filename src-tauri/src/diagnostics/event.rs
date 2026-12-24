use std::fmt;

use chrono::{DateTime, Local};

use crate::error::AppResult;

use super::command::{write_detail, CommandReport};
use super::MAX_TIMESTAMP_MS;

const TIME_FORMAT: &str = "%Y-%m-%d %H:%M:%S%.3f %:z";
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
            Self::Started => "Started",
            Self::Running => "Streaming",
            Self::Output => "Output",
            Self::Success => "Completed",
            Self::Failure => "Failed",
            Self::Cancelled => "Cancelled",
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

    fn label(self) -> &'static str {
        match self {
            Self::AppStarted => "Application started",
            Self::UiReady => "Main window ready",
            Self::SaveSession => "Save workspace session",
            Self::SaveLayout => "Save panel layout",
            Self::UpdateCheck => "Check for updates",
            Self::UpdateDownload => "Download update",
            Self::UpdateInstall => "Install update",
            Self::UpdateRestart => "Restart after update",
            Self::GitOpen => "Open repository",
            Self::GitSnapshot => "Refresh workspace",
            Self::GitSnapshotWait => "Wait for workspace refresh",
            Self::GitHistory => "Load commit history",
            Self::GitMetadata => "Repository metadata",
            Self::GitOperation => "Repository operation",
            Self::GitStatus => "Read working tree status",
            Self::GitDiff | Self::PerforceDiff => "Read diff",
            Self::GitFetch => "Fetch",
            Self::GitBackgroundFetch => "Background fetch",
            Self::GitPull => "Pull",
            Self::GitPush => "Push",
            Self::GitClone => "Clone repository",
            Self::GitCommit => "Commit",
            Self::GitStage => "Update index",
            Self::GitWorkspace => "Update workspace",
            Self::GitStash => "Update stash",
            Self::PerforceOperation => "Workspace command",
            Self::PerforceInfo => "Read server information",
            Self::PerforceLogin => "Log in",
            Self::PerforceStatus => "Read file status",
            Self::PerforceHistory => "Read file history",
            Self::PerforceSync => "Sync workspace",
            Self::PerforceSyncPreview => "Preview sync",
            Self::PerforceSubmit => "Submit changelist",
            Self::PerforceChange => "Update changelist",
            Self::PerforceShelf => "Update shelf",
            Self::PerforceRevert => "Revert files",
            Self::PerforceOpen => "Open files",
            Self::PerforceResolve => "Verify conflict resolution",
            Self::PerforceSyncPlan => "Prepare sync targets",
            Self::PerforceSyncFirstFile => "Receive first sync file update",
            Self::PerforceGetLatest => "Get latest workspace revisions",
            Self::DiagnosticsExport => "Export diagnostics",
            Self::DiagnosticsDropped => "Diagnostic queue overflow",
        }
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
            "{}  {:<5}  [{:?}] {}",
            time.format(TIME_FORMAT),
            self.status.level().as_str(),
            self.code.category(),
            self.code.label()
        )?;
        if !matches!(self.code, Code::AppStarted | Code::UiReady) {
            write!(log, ": {}", self.status.message())?;
        }
        if let Some(ms) = self.duration_ms {
            if ms < 1000 {
                write!(log, " in {ms} ms")?;
            } else {
                write!(log, " in {}.{:03} s", ms / 1000, ms % 1000)?;
            }
        }
        if let Some(command) = &self.command {
            command.write_exit(log)?;
            if let Some(id) = &command.id {
                write!(log, "  #{id}")?;
            }
        }
        writeln!(log)?;
        if let Some(command) = &self.command {
            // A trace records its invocation at start. Keep failures self-contained.
            if command.id.is_none()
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
                write_detail(log, "error", reason)?;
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
    Header,
    Detail,
}

// A detail inherits the timestamp of its header. Invalid, expired and legacy
// lines must never authorize a following indented block.
fn retained_line(line: &[u8], cutoff: u64, previous: Option<LineKind>) -> Option<LineKind> {
    if line.len() > MAX_LINE_BYTES {
        return None;
    }
    let line = std::str::from_utf8(line.strip_suffix(b"\n")?).ok()?;
    if line.chars().any(|ch| ch.is_control() && ch != '\t') {
        return None;
    }
    if let Some(detail) = line.strip_prefix("    ") {
        let (label, _) = detail.split_once(" | ")?;
        if label.len() != 7 {
            return None;
        }
        return match (previous, label.trim_end_matches(' ')) {
            (
                Some(LineKind::Header | LineKind::Detail),
                "command" | "cwd" | "error" | "stderr" | "stdout",
            )
            | (Some(LineKind::Detail), "") => Some(LineKind::Detail),
            _ => None,
        };
    }
    let (kind, time, level, rest) = if let Some(legacy) = line.strip_prefix('[') {
        let (time, rest) = legacy.split_once("][")?;
        let (level, rest) = rest.split_once("][")?;
        (LineKind::Legacy, time, level, rest)
    } else {
        let (time, rest) = line.split_once("  ")?;
        let (level, rest) = rest.split_once("  [")?;
        (LineKind::Header, time, level.trim_end(), rest)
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
    let time = DateTime::parse_from_str(time, TIME_FORMAT).ok()?;
    let ms = u64::try_from(time.timestamp_millis()).ok()?;
    (cutoff..=MAX_TIMESTAMP_MS).contains(&ms).then_some(kind)
}

pub(super) fn sanitize(contents: &[u8], cutoff: u64) -> (Vec<u8>, usize) {
    let mut output = Vec::new();
    let mut skipped = 0;
    let mut previous = None;
    for line in contents.split_inclusive(|byte| *byte == b'\n') {
        previous = retained_line(line, cutoff, previous);
        if previous.is_some() {
            output.extend_from_slice(line);
        } else {
            skipped += 1;
        }
    }
    (output, skipped)
}
