use std::collections::{BTreeSet, HashMap};

use super::*;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GitFileKind {
    #[default]
    Regular,
    Submodule,
    Lfs,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub kind: GitFileKind,
    pub name: String,
    pub path: String,
    pub dir: bool,
    /// Excluded according to Git, including its tracked-path semantics.
    pub ignored: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileText {
    pub binary: bool,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameHunk {
    pub start: u32,
    pub count: u32,
    pub commit_id: String,
    pub author: String,
    pub time: i64,
    /// Name at the blamed commit, omitted when unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

pub fn list_directory(repo: &Repository, path: &str) -> AppResult<Vec<DirEntry>> {
    let rel = safe_repo_path(path)?;
    let dir = ensure_inside_workdir(repo, &rel)?;
    let mut entries = Vec::new();
    let mut queries = Vec::new();
    let listing = std::fs::read_dir(&dir).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory => AppError::FolderMissing,
        _ => AppError::Io(error),
    })?;
    for item in listing {
        let item = item?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if name == ".git" {
            continue;
        }
        let kind = item.file_type()?;
        let dir = kind.is_dir();
        if !dir && !kind.is_file() {
            continue;
        }
        let path = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        // A trailing slash lets directory-only patterns such as `out/` match.
        // `git check-ignore` also keeps a tracked path visible and refuses to
        // re-include anything inside an excluded directory.
        queries.push(if dir {
            format!("{path}/")
        } else {
            path.clone()
        });
        entries.push(DirEntry {
            kind: GitFileKind::Regular,
            ignored: false,
            name,
            path,
            dir,
        });
    }
    let ignored = ignored_queries(repo, &queries).unwrap_or_default();
    for (entry, query) in entries.iter_mut().zip(queries) {
        entry.ignored = ignored.contains(&query);
    }
    let paths = entries
        .iter()
        .map(|entry| (entry.path.as_str(), entry.dir))
        .collect::<Vec<_>>();
    let kinds = file_kinds(repo, &paths, &|| Ok(())).unwrap_or_default();
    for entry in &mut entries {
        entry.kind = kinds.get(&entry.path).copied().unwrap_or_default();
    }
    // Folding a filename in every comparison allocates O(n log n) strings for
    // large directories. Keep the same ordering with one key per entry.
    entries.sort_by_cached_key(|entry| (!entry.dir, entry.name.to_lowercase()));
    Ok(entries)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchHit {
    pub kind: GitFileKind,
    pub path: String,
    pub dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearch {
    pub hits: Vec<FileSearchHit>,
    pub cursor: String,
    pub resumed: bool,
    pub truncated: bool,
}

fn directory_pattern(parent: &str) -> String {
    let mut pattern = String::with_capacity(parent.len() + 14);
    pattern.push_str(":(top,glob)");
    if !parent.is_empty() {
        for ch in parent.chars() {
            if matches!(ch, '\\' | '[' | ']' | '*' | '?') {
                pattern.push('\\');
            }
            pattern.push(ch);
        }
        pattern.push('/');
    }
    pattern.push('*');
    pattern
}

fn indexed_submodules(
    repo: &Repository,
    paths: &[(&str, bool)],
    active: &impl Fn() -> AppResult<()>,
) -> AppResult<HashMap<String, GitFileKind>> {
    let mut kinds = HashMap::new();
    let parents = paths
        .iter()
        .map(|(path, _)| path.rsplit_once('/').map_or("", |(parent, _)| parent))
        .collect::<BTreeSet<_>>();
    let patterns: Vec<_> = parents.into_iter().map(directory_pattern).collect();
    // Match just the visible directory levels. Size batches by argument length
    // and stream the records so a wide directory cannot fill an output buffer.
    let mut record = Vec::new();
    for chunk in pathspec_chunks(&patterns) {
        active()?;
        let args = ["ls-files", "--stage", "-z", "--"]
            .into_iter()
            .chain(chunk.iter().map(String::as_str))
            .collect::<Vec<_>>();
        let mut child = spawn_git_stdout(repo.workdir(), &args)?;
        let mut reader = BufReader::new(child.stdout.take().expect("piped Git output"));
        while read_git_field(&mut reader, &mut record)? {
            active()?;
            if !record.starts_with(b"160000 ") {
                continue;
            }
            if let Some(tab) = record.iter().position(|byte| *byte == b'\t') {
                if let Ok(path) = std::str::from_utf8(&record[tab + 1..]) {
                    kinds.insert(path.to_owned(), GitFileKind::Submodule);
                }
            }
        }
        child.wait_checked("Could not list indexed submodules")?;
    }
    Ok(kinds)
}

pub(super) fn file_kinds(
    repo: &Repository,
    paths: &[(&str, bool)],
    active: &impl Fn() -> AppResult<()>,
) -> AppResult<HashMap<String, GitFileKind>> {
    let mut kinds = indexed_submodules(repo, paths, active)?;
    let mut input = Vec::new();
    for (path, dir) in paths {
        if !dir && !kinds.contains_key(*path) {
            input.extend_from_slice(path.as_bytes());
            input.push(0);
        }
    }
    if !input.is_empty() {
        active()?;
        let output = run_git_input(
            repo.workdir(),
            &["check-attr", "-z", "--stdin", "filter"],
            &input,
        )?;
        let mut fields = output.split(|byte| *byte == 0);
        while let (Some(path), Some(attribute), Some(value)) =
            (fields.next(), fields.next(), fields.next())
        {
            if attribute == b"filter" && value == b"lfs" {
                kinds.insert(status_path(Some(path))?.to_owned(), GitFileKind::Lfs);
            }
        }
    }
    Ok(kinds)
}

pub fn read_file(repo: &Repository, path: &str) -> AppResult<FileText> {
    let full = work_file_path(repo, path)?;
    let bytes = read_text_bytes(&full).map_err(|_| AppError::msg("File not found"))?;
    let Some(bytes) = bytes.filter(|bytes| !bytes.iter().take(8192).any(|byte| *byte == 0)) else {
        return Ok(FileText {
            binary: true,
            text: String::new(),
        });
    };
    let mut text = String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned());
    if text.ends_with('\n') {
        text.pop();
        if text.ends_with('\r') {
            text.pop();
        }
    }
    Ok(FileText {
        binary: false,
        text,
    })
}

/// Only text previews own a blame resource. Reuse their repository and
/// interrupt the subprocess independently of its blocking stdout reader.
pub struct FileBlame {
    revision: Option<String>,
    index: bool,
    repo: Repository,
    path: String,
    processes: ReadProcesses,
}

impl FileBlame {
    pub fn preview(repo: &Repository, path: &str) -> AppResult<(FileText, Option<Self>)> {
        let path = safe_repo_path(path)?;
        let file = read_file(repo, &path)?;
        let blame = (!file.binary).then(|| Self {
            revision: None,
            index: false,
            repo: repo.clone(),
            path,
            processes: ReadProcesses::default(),
        });
        Ok((file, blame))
    }

    pub fn diff_side(
        repo: &Repository,
        source: FileSource,
        before: bool,
    ) -> AppResult<Option<Self>> {
        let mut index = false;
        let (path, revision) = match source {
            FileSource::Workdir { path, staged } => {
                index = !staged;
                (path, "HEAD".to_owned())
            }
            FileSource::Commit {
                oid,
                path,
                old_path,
            } => {
                let commit = peel_commit(repo, &oid)?;
                if before {
                    let Some(parent) = commit.parents.first() else {
                        return Ok(None);
                    };
                    (old_path.unwrap_or(path), parent.clone())
                } else {
                    (path, commit.id)
                }
            }
            FileSource::Compare {
                base,
                head,
                path,
                old_path,
            } => {
                let (base, head) = repo::comparison_commits(repo, &base, &head)?;
                if before {
                    (old_path.unwrap_or(path), base)
                } else {
                    (path, head)
                }
            }
            FileSource::Stash { .. } => {
                return Err(AppError::msg("Choose a commit or workspace file."))
            }
        };
        let path = safe_repo_path(&path)?;
        if revision == "HEAD" && !in_head(repo, &path) {
            return Ok(None);
        }
        Ok(Some(Self {
            repo: repo.clone(),
            path,
            revision: Some(revision),
            index,
            processes: ReadProcesses::default(),
        }))
    }

    pub fn read(&self) -> AppResult<Vec<BlameHunk>> {
        self.processes.active()?;
        let mut args = vec!["blame", "-w", "--porcelain"];
        let snapshot;
        if let Some(revision) = &self.revision {
            let spec = format!("{}:{}", if self.index { ":0" } else { revision }, self.path);
            let Some(blob) = objects::BlobReader::new(self.repo.workdir())
                .read_checked(&spec, MAX_TEXT_BYTES as usize)?
            else {
                return Ok(Vec::new());
            };
            let objects::Blob::Bytes(bytes) = blob else {
                return Err(AppError::msg("File too large for line history."));
            };
            if self.index {
                // Unstaged diff line numbers refer to the index, which can differ from HEAD.
                use std::io::Write;
                snapshot =
                    tempfile::NamedTempFile::new().map_err(|e| AppError::msg(e.to_string()))?;
                snapshot
                    .as_file()
                    .write_all(&bytes)
                    .map_err(|e| AppError::msg(e.to_string()))?;
                args.extend([
                    "--contents",
                    snapshot
                        .path()
                        .to_str()
                        .ok_or_else(|| AppError::msg("Invalid temporary path"))?,
                ]);
            } else {
                args.push(revision);
            }
        }
        args.extend(["--", &self.path]);
        let mut child = spawn_git_stdout(self.repo.workdir(), &args)?;
        let stdout = child.stdout.take().expect("piped Git output");
        let child = self.processes.track(child)?;
        let hunks = parse_blame_porcelain(BufReader::new(stdout), &self.path)?;
        let result = self
            .processes
            .wait_checked(&child, "Could not read Git blame");
        self.processes.active()?;
        match result {
            Ok(()) => Ok(hunks),
            Err(_) if self.revision.is_none() && !in_head(&self.repo, &self.path) => Ok(Vec::new()),
            Err(err) => Err(err),
        }
    }
}

impl tauri::Resource for FileBlame {
    fn close(self: Arc<Self>) {
        self.processes.close();
    }
}

fn in_head(repo: &Repository, rel: &str) -> bool {
    object_exists(repo, &format!("HEAD:{rel}"))
}

pub(super) fn work_file_path(repo: &Repository, path: &str) -> AppResult<PathBuf> {
    let rel = safe_repo_path(path)?;
    if rel.is_empty() {
        return Err(AppError::msg("A file is required"));
    }
    ensure_inside_workdir(repo, &rel)
}

pub(super) fn read_text_bytes(path: &Path) -> AppResult<Option<Vec<u8>>> {
    Ok(crate::fsutil::read_regular_file(
        path,
        MAX_TEXT_BYTES as usize,
    )?)
}

pub(super) fn parse_blame_porcelain(
    mut reader: impl BufRead,
    current_path: &str,
) -> AppResult<Vec<BlameHunk>> {
    let mut bytes = Vec::new();
    let mut known = HashMap::new();
    let mut hunks: Vec<BlameHunk> = Vec::new();
    let mut oid = String::new();
    let mut author = None;
    let mut path = None;
    let mut time = 0_i64;
    let mut line_no = 0_u32;
    while read_git_line(&mut reader, &mut bytes)? {
        // The tab marks a source line. Only the preceding metadata needs
        // decoding, even when the file contains non-UTF-8 text.
        if !bytes.starts_with(b"\t") {
            if let Some(value) = bytes.strip_prefix(b"filename ") {
                let name = unquote_git_path(value)?;
                path = (name != current_path).then_some(name);
                continue;
            }
            let line = String::from_utf8_lossy(&bytes);
            let Some((key, value)) = line.split_once(' ') else {
                continue;
            };
            match key {
                "author" => author = Some(value.to_owned()),
                "author-time" => time = value.trim().parse().unwrap_or(0),
                id if id == oid || is_full_oid(id) => {
                    id.clone_into(&mut oid);
                    author = None;
                    path = None;
                    time = 0;
                }
                _ => {}
            }
            continue;
        }
        let start = line_no;
        line_no += 1;
        if let Some(last) = hunks.last_mut() {
            if last.commit_id == oid && last.start + last.count == start {
                last.count += 1;
                continue;
            }
        }
        if oid.is_empty() || oid.bytes().all(|byte| byte == b'0') {
            continue;
        }
        // Porcelain describes each commit once, even across disjoint ranges.
        if let Some(name) = author.take() {
            known.insert(oid.clone(), (name, time, path.take()));
        }
        let (author, time, path) = known.get(&oid).cloned().unwrap_or_default();
        hunks.push(BlameHunk {
            start,
            count: 1,
            commit_id: oid.clone(),
            author,
            time,
            path,
        });
    }
    Ok(hunks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_text_previews_keep_lossy_decoding_and_trim_one_line_ending() {
        let dir = tempfile::tempdir().unwrap();
        run_git_stdout(dir.path(), &["init", "-q"]).unwrap();
        let repo = open_at(dir.path()).unwrap();
        let path = dir.path().join("notes.txt");
        for (content, expected) in [
            (b"line\r\n\r\n".as_slice(), "line\r\n"),
            (b"line\n", "line"),
            (b"bad\xff\n", "bad\u{fffd}"),
            ("café".as_bytes(), "café"),
            (b"", ""),
        ] {
            fs::write(&path, content).unwrap();
            let preview = read_file(&repo, "notes.txt").unwrap();
            assert!(!preview.binary);
            assert_eq!(preview.text, expected);
        }
        fs::write(&path, b"binary\0file").unwrap();
        let binary = read_file(&repo, "notes.txt").unwrap();
        assert!(binary.binary && binary.text.is_empty());
    }
}
