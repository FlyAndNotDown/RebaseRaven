//! A file pane owns one --follow walk. Git's --skip can lose a rename source,
//! so resume the reader unless it expired or the requested page goes back.
use super::*;
use crate::diagnostics::{LoggedChild, LoggedReader};
use std::process::ChildStdout;
use std::time::Instant;

pub struct FileHistory {
    repo: Repository,
    path: String,
    head: String,
    processes: ReadProcesses,
    stream: Mutex<Option<Walk>>,
}

#[derive(Serialize)]
pub(crate) struct FileHistoryPage {
    pub(super) commits: Vec<CommitSummary>,
    pub(super) pinned: Option<CommitSummary>,
}

struct Walk {
    child: Arc<Mutex<LoggedChild>>,
    log: FollowLog<BufReader<LoggedReader<ChildStdout>>>,
    position: usize,
    used: Instant,
}

impl FileHistory {
    pub fn open(repo: &Repository, path: &str) -> AppResult<Arc<Self>> {
        let path = safe_repo_path(path)?;
        if path.is_empty() {
            return Err(AppError::msg("A file is required"));
        }
        let reader = Arc::new(Self {
            repo: repo.clone(),
            path,
            head: head_oid(repo).ok_or_else(|| AppError::msg("No commits yet"))?,
            processes: ReadProcesses::default(),
            stream: Mutex::default(),
        });
        log_stream::register_file_history(&reader);
        Ok(reader)
    }

    pub(super) fn expire(&self, idle: Duration) {
        if let Ok(mut slot) = self.stream.try_lock() {
            if slot.as_ref().is_some_and(|walk| walk.used.elapsed() > idle) {
                *slot = None;
            }
        }
    }

    fn start(&self) -> AppResult<Walk> {
        let mut child = spawn_git_stdout(
            self.repo.workdir(),
            &[
                "--literal-pathspecs",
                "-c",
                "i18n.logOutputEncoding=utf-8",
                "-c",
                "log.showSignature=false",
                "-c",
                "core.quotePath=off",
                "log",
                "--follow",
                "--name-status",
                "-z",
                "--format=%x1e%H%x00%h%x00%s%x00%an%x00%ae%x00%at%x00%P",
                &self.head,
                "--",
                &self.path,
            ],
        )?;
        let stdout = child.stdout.take().expect("piped Git output");
        Ok(Walk {
            child: self.processes.track(child)?,
            log: FollowLog::new(BufReader::new(stdout), &self.path),
            position: 0,
            used: Instant::now(),
        })
    }

    pub(super) fn page_with_pin(
        &self,
        limit: usize,
        skip: usize,
        pin: Option<&str>,
    ) -> AppResult<FileHistoryPage> {
        let commits = self.page(limit, skip)?;
        let pinned = pin
            .filter(|id| skip == 0 && !commits.iter().any(|row| row.id == *id))
            .map(|id| pinned_commit(&self.repo, id, &self.processes))
            .transpose()?;
        Ok(FileHistoryPage { commits, pinned })
    }

    pub fn page(&self, limit: usize, skip: usize) -> AppResult<Vec<CommitSummary>> {
        let mut slot = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        self.processes.active()?;
        // A failed or cancelled page must not leave a partially consumed cursor.
        let mut walk = match slot.take() {
            Some(walk) if walk.position <= skip => walk,
            _ => self.start()?,
        };
        let limit = limit.clamp(1, 200);
        let mut page = Vec::new();
        while page.len() < limit {
            self.processes.active()?;
            let Some(commit) = walk.log.next_commit()? else {
                self.processes
                    .wait_checked(&walk.child, "Could not load file history")?;
                return Ok(page);
            };
            if walk.position >= skip {
                page.push(commit);
            }
            walk.position += 1;
        }
        self.processes.active()?;
        walk.used = Instant::now();
        *slot = Some(walk);
        Ok(page)
    }
}

impl tauri::Resource for FileHistory {
    fn close(self: Arc<Self>) {
        self.processes.close();
    }
}

pub(super) struct FollowLog<R> {
    reader: R,
    path: String,
    buffer: Vec<u8>,
}

impl<R: BufRead> FollowLog<R> {
    pub(super) fn new(reader: R, path: &str) -> Self {
        Self {
            reader,
            path: path.to_owned(),
            buffer: Vec::new(),
        }
    }

    fn read_field(&mut self) -> AppResult<&[u8]> {
        if !read_git_field(&mut self.reader, &mut self.buffer)? {
            return Err(AppError::msg("Incomplete Git file history record"));
        }
        Ok(&self.buffer)
    }

    fn field(&mut self) -> AppResult<String> {
        Ok(String::from_utf8_lossy(self.read_field()?).into_owned())
    }

    fn path_field(&mut self) -> AppResult<String> {
        status_path(Some(self.read_field()?)).map(str::to_owned)
    }

    pub(super) fn next_commit(&mut self) -> AppResult<Option<CommitSummary>> {
        if self.reader.fill_buf()?.is_empty() {
            return Ok(None);
        }
        let id = self.field()?;
        let id = id
            .strip_prefix('\u{1e}')
            .and_then(normalize_oid)
            .ok_or_else(|| AppError::msg("Invalid Git file history record"))?;
        let short_id = self.field()?;
        let summary = self.field()?;
        let author_name = self.field()?;
        let author_email = self.field()?;
        let timestamp = self.field()?.trim().parse().unwrap_or(0);
        let parents = self
            .field()?
            .split_whitespace()
            .filter_map(normalize_oid)
            .collect();

        // A merge may have no status. Only inspect the record marker between
        // fields, since subjects and filenames may contain control characters.
        let mut path = self.path.clone();
        let mut first = true;
        while !matches!(self.reader.fill_buf()?.first(), None | Some(0x1e)) {
            let status = self.field()?;
            let status = status.trim_start();
            if status.is_empty() {
                continue;
            }
            let source = self.path_field()?;
            let renamed = status.starts_with(['R', 'C']);
            let target = if renamed {
                Some(self.path_field()?)
            } else {
                None
            };
            if first {
                path = target.unwrap_or_else(|| source.clone());
                self.path = source;
                first = false;
            }
        }
        Ok(Some(CommitSummary {
            id,
            short_id,
            summary,
            body: String::new(),
            author_name,
            author_email,
            timestamp,
            parents,
            refs: Vec::new(),
            on_current_branch: true,
            on_tracking_branch: false,
            path: Some(path),
        }))
    }
}
