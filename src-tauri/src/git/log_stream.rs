use super::*;

use crate::diagnostics::{LoggedChild, LoggedReader};
use std::process::ChildStdout;
use std::sync::Weak;
use std::time::Instant;

/// A stream nobody has read for this long is closed so its `git log` process
/// does not keep the repository folder busy.
const STREAM_IDLE: Duration = Duration::from_secs(120);

struct LogStream {
    request: Arc<LogQuery>,
    frontier: HashMap<String, u8>,
    child: Arc<Mutex<LoggedChild>>,
    reader: BufReader<LoggedReader<ChildStdout>>,
    position: usize,
    used: Instant,
}

impl LogStream {
    fn continues(
        &self,
        root: &Path,
        skip: usize,
        selected: &[String],
        query: Option<&str>,
    ) -> bool {
        skip > 0
            && self.position == skip
            && self.request.root == root
            && self.request.selected == selected
            && self.request.query.as_deref() == query
    }
}

#[derive(Default)]
pub struct HistoryReader {
    stream: Mutex<Option<LogStream>>,
    pub(super) processes: ReadProcesses,
}

type Slot = Arc<HistoryReader>;

impl HistoryReader {
    pub fn for_root(root: &Path) -> Slot {
        let mut readers = registry().lock().unwrap_or_else(|err| err.into_inner());
        readers
            .worktrees
            .entry(root.to_owned())
            .or_default()
            .clone()
    }

    pub fn search() -> Slot {
        let reader = Slot::default();
        let mut readers = registry().lock().unwrap_or_else(|err| err.into_inner());
        readers.searches.retain(|entry| entry.strong_count() != 0);
        readers.searches.push(Arc::downgrade(&reader));
        reader
    }
}

impl tauri::Resource for HistoryReader {
    fn close(self: Arc<Self>) {
        self.processes.close();
    }
}

#[derive(Default)]
struct Readers {
    worktrees: HashMap<PathBuf, Slot>,
    searches: Vec<Weak<HistoryReader>>,
    files: Vec<Weak<FileHistory>>,
}

pub(super) fn register_file_history(reader: &Arc<FileHistory>) {
    let mut readers = registry().lock().unwrap_or_else(|e| e.into_inner());
    readers.files.retain(|entry| entry.strong_count() != 0);
    readers.files.push(Arc::downgrade(reader));
}

fn registry() -> &'static Mutex<Readers> {
    static READERS: OnceLock<Mutex<Readers>> = OnceLock::new();
    READERS.get_or_init(|| {
        thread::spawn(|| loop {
            thread::sleep(Duration::from_secs(30));
            let mut readers = registry().lock().unwrap_or_else(|err| err.into_inner());
            readers.searches.retain(|entry| entry.strong_count() != 0);
            let slots: Vec<_> = readers
                .worktrees
                .values()
                .cloned()
                .chain(readers.searches.iter().filter_map(Weak::upgrade))
                .collect();
            let files: Vec<_> = readers.files.iter().filter_map(Weak::upgrade).collect();
            drop(readers);
            for file in files {
                file.expire(STREAM_IDLE);
            }
            for slot in slots {
                if let Ok(mut stream) = slot.stream.try_lock() {
                    if stream
                        .as_ref()
                        .is_some_and(|item| item.used.elapsed() > STREAM_IDLE)
                    {
                        *stream = None;
                    }
                }
            }
        });
        Mutex::default()
    })
}

fn root_key(path: &str) -> String {
    let path = strip_verbatim_prefix(path);
    let slash = if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path
    };
    let slash = slash.trim_end_matches('/').to_string();
    if cfg!(windows) {
        slash.to_lowercase()
    } else {
        slash
    }
}

/// Closes the history streams of repositories that are no longer open.
pub fn retain_log_streams(open: &[String]) {
    let open: Vec<String> = open.iter().map(|path| root_key(path)).collect();
    registry()
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .worktrees
        .retain(|root, _| open.contains(&root_key(&root.to_string_lossy())));
}

pub(super) fn history_stream_query(
    slot: &HistoryReader,
    root: &Path,
    skip: usize,
    selected: &[String],
    query: Option<&str>,
) -> Option<Arc<LogQuery>> {
    if skip == 0 {
        return None;
    }
    let stream = slot.stream.lock().unwrap_or_else(|err| err.into_inner());
    stream
        .as_ref()
        .filter(|stream| stream.continues(root, skip, selected, query))
        .map(|stream| stream.request.clone())
}

/// Immutable inputs for one history walk. Keep the prepared labels and tips
/// instead of rescanning the complete ref catalog for each consecutive page.
pub(super) struct LogQuery {
    pub root: PathBuf,
    pub selected: Vec<String>,
    pub query: Option<String>,
    pub args: Vec<String>,
    pub labels: HashMap<String, Vec<CommitRefLabel>>,
    pub needle: String,
    pub tips: BranchTips,
    pub in_log: bool,
}

/// Date-ordered Git logs walk the graph before printing the first line.
/// Reuse the process so only the first page pays for that walk.
pub(super) fn log_page(
    slot: &HistoryReader,
    request: &Arc<LogQuery>,
    skip: usize,
    limit: usize,
) -> AppResult<Vec<CommitSummary>> {
    let mut guard = slot.stream.lock().unwrap_or_else(|err| err.into_inner());
    slot.processes.active()?;
    // Only put the cursor back after a complete page. A failed read may
    // already have consumed part of the next record.
    let reusable = guard.take().filter(|stream| {
        skip > 0 && stream.position == skip && Arc::ptr_eq(&stream.request, request)
    });
    let mut stream = if let Some(stream) = reusable {
        stream
    } else {
        let argv: Vec<&str> = request.args.iter().map(String::as_str).collect();
        let mut child = spawn_git_stdout(&request.root, &argv)?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::msg("Could not read git log"))?;
        let child = slot.processes.track(child)?;
        LogStream {
            request: request.clone(),
            frontier: if request.in_log {
                request.tips.frontier()
            } else {
                HashMap::new()
            },
            child,
            reader: BufReader::new(stdout),
            position: 0,
            used: Instant::now(),
        }
    };
    let mut line = Vec::new();
    let mut page = Vec::new();
    let mut ended = false;
    let search = request.query.as_ref().map(|_| request.needle.as_str());
    while stream.position < skip.saturating_add(limit) {
        if !read_git_line(&mut stream.reader, &mut line)? {
            ended = true;
            break;
        }
        slot.processes.active()?;
        let Some(mut commit) = parse_log_row(&line, search, &request.labels) else {
            continue;
        };
        if request.in_log {
            let mask = propagate_membership(
                &mut stream.frontier,
                &commit.id,
                commit.parents.iter().map(String::as_str),
            );
            commit.on_current_branch = mask & 1 != 0;
            commit.on_tracking_branch = mask & 2 != 0;
        }
        if stream.position >= skip {
            page.push(commit);
        }
        stream.position += 1;
    }
    slot.processes.active()?;
    if ended {
        stream
            .child
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .wait_checked("Could not load Git history")?;
    } else {
        stream
            .child
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .checkpoint();
        stream.used = Instant::now();
        *guard = Some(stream);
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::root_key;

    #[test]
    fn preserves_case_sensitive_repository_names() {
        assert_eq!(
            root_key("/work/Repo") == root_key("/work/repo"),
            cfg!(windows)
        );
    }

    #[cfg(unix)]
    #[test]
    fn preserves_backslashes_in_unix_repository_names() {
        assert_ne!(root_key("/work/with\\slash"), root_key("/work/with/slash"));
    }
}
