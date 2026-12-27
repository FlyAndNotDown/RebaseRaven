//! A Files view owns one native path listing across successive search terms.
//! Large listings spill to a private temporary file and release it on close.
use super::*;
use std::collections::VecDeque;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Seek;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Instant;

const PAGE: usize = 200;
const MEMORY_BYTES: usize = 8 * 1024 * 1024;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResume {
    count: usize,
    cursor: String,
    refresh_only: bool,
}

pub struct FileSearchIndex {
    repo: Repository,
    listing: Mutex<Option<Listing>>,
    processes: ReadProcesses,
    generation: AtomicU32,
}

struct Listing {
    paths: BufReader<tempfile::SpooledTempFile>,
    folded: Option<String>,
    previous_parent: String,
    built: Instant,
    generation: Option<u32>,
    directories: HashSet<String>,
    pending: VecDeque<FileSearchHit>,
    prefix: DefaultHasher,
}

// A matched directory can appear in every remaining record. Skip buffered
// siblings that repeat this exact parent and have no other matching component.
fn skip_siblings(
    paths: &mut impl BufRead,
    folded: &str,
    parent: &str,
    needle: &str,
) -> AppResult<usize> {
    let data = paths.fill_buf()?;
    let mut skipped = 0;
    let mut rest = data;
    while rest.starts_with(parent.as_bytes()) && rest.get(parent.len()) == Some(&b'/') {
        let width = rest.skip_until(0)?;
        let end = skipped + width;
        if data[end - 1] != 0 || folded[skipped + parent.len() + 1..end].contains(needle) {
            break;
        }
        skipped = end;
    }
    paths.consume(skipped);
    Ok(skipped)
}

// Use spare listing space to skip non-matching records in bulk. Preserve the
// byte offsets of every path component. If folding changes a length, use the
// streaming decoder, just as for large listings and non-UTF-8 paths.
fn folded_paths(spool: &mut tempfile::SpooledTempFile) -> AppResult<Option<String>> {
    let bytes = spool.stream_position()?;
    spool.rewind()?;
    if bytes > (MEMORY_BYTES / 2) as u64 {
        return Ok(None);
    }
    let mut data = vec![0; bytes as usize];
    spool.read_exact(&mut data)?;
    spool.rewind()?;
    if data.is_ascii() {
        data.make_ascii_lowercase();
    } else {
        for name in data.split_mut(|b| matches!(b, 0 | b'/')) {
            if name.is_ascii() {
                name.make_ascii_lowercase();
                continue;
            }
            let Some(lower) = std::str::from_utf8(name).ok().map(str::to_lowercase) else {
                return Ok(None);
            };
            if lower.len() != name.len() {
                return Ok(None);
            }
            name.copy_from_slice(lower.as_bytes());
        }
    }
    Ok(String::from_utf8(data).ok())
}

impl FileSearchIndex {
    pub fn new(repo: Repository) -> Self {
        Self {
            repo,
            listing: Mutex::default(),
            processes: ReadProcesses::default(),
            generation: 0.into(),
        }
    }

    fn build(&self) -> AppResult<Listing> {
        let mut child = spawn_git_stdout(
            self.repo.workdir(),
            &[
                "ls-files",
                "-co",
                "--exclude-standard",
                "--deduplicate",
                "-z",
            ],
        )?;
        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::msg("Could not read Git file names"))?;
        let child = self.processes.track(child)?;
        let mut spool = tempfile::spooled_tempfile(MEMORY_BYTES);
        std::io::copy(&mut stdout, &mut spool)?;
        self.processes
            .wait_checked(&child, "Could not read Git file names")?;
        let folded = folded_paths(&mut spool)?;
        Ok(Listing {
            folded,
            previous_parent: String::new(),
            paths: BufReader::new(spool),
            built: Instant::now(),
            generation: None,
            directories: HashSet::new(),
            pending: VecDeque::new(),
            prefix: DefaultHasher::new(),
        })
    }

    #[cfg(test)]
    pub fn page(&self, query: &str, generation: u32) -> AppResult<FileSearch> {
        self.read_page(query, generation, None)
    }

    pub fn read_page(
        &self,
        query: &str,
        generation: u32,
        resume: Option<FileSearchResume>,
    ) -> AppResult<FileSearch> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(FileSearch {
                hits: Vec::new(),
                cursor: String::new(),
                resumed: false,
                truncated: false,
            });
        }
        self.generation.fetch_max(generation, Ordering::AcqRel);
        let active = || {
            self.processes.active()?;
            if self.generation.load(Ordering::Acquire) != generation {
                Err(AppError::cancelled())
            } else {
                Ok(())
            }
        };
        let mut cached = self.listing.lock().unwrap_or_else(|e| e.into_inner());
        active()?;
        // Watcher changes close the resource. Also refresh on a new term after a
        // quiet interval for global excludes and worktrees with limited watches.
        if cached.as_ref().is_none_or(|list| {
            list.generation != Some(generation) && list.built.elapsed() > Duration::from_secs(30)
        }) {
            *cached = Some(self.build()?);
        }
        let list = cached.as_mut().expect("listing just built");
        if list.generation != Some(generation) || resume.is_some() {
            list.restart(generation)?;
        }
        // Revalidate a retained prefix in bounded batches on a fresh reader.
        // Never append to results with different paths, order or file kinds.
        let mut resumed = false;
        let mut limit = PAGE;
        if let Some(resume) = resume {
            let mut remaining = resume.count;
            while remaining > 0 {
                let chunk = remaining.min(2048);
                let batch = list.take(&self.repo, &needle, chunk, &active)?;
                remaining -= batch.len();
                if batch.len() < chunk {
                    break;
                }
            }
            resumed = remaining == 0 && list.cursor() == resume.cursor;
            if !resumed {
                list.restart(generation)?;
            } else if resume.refresh_only {
                limit = 0;
            }
        }
        let hits = list.take(&self.repo, &needle, limit, &active)?;
        Ok(FileSearch {
            hits,
            truncated: !list.pending.is_empty(),
            cursor: list.cursor(),
            resumed,
        })
    }
}

impl Listing {
    fn restart(&mut self, generation: u32) -> AppResult<()> {
        self.paths.rewind()?;
        self.previous_parent.clear();
        self.generation = Some(generation);
        self.pending.clear();
        self.directories.clear();
        self.prefix = DefaultHasher::new();
        Ok(())
    }

    fn cursor(&self) -> String {
        format!("{:016x}", self.prefix.finish())
    }

    fn take(
        &mut self,
        repo: &Repository,
        needle: &str,
        limit: usize,
        active: &impl Fn() -> AppResult<()>,
    ) -> AppResult<Vec<FileSearchHit>> {
        let mut record = Vec::new();
        while self.pending.len() <= limit {
            active()?;
            if let Some(folded) = &self.folded {
                let offset = self.paths.stream_position()? as usize;
                let mut rest = &folded[offset..];
                if !self.directories.is_empty() && !self.previous_parent.is_empty() {
                    let skip = skip_siblings(&mut self.paths, rest, &self.previous_parent, needle)?;
                    rest = &rest[skip..];
                }
                let Some(found) = rest.find(needle) else {
                    break;
                };
                if let Some(boundary) = rest[..found].rfind('\0') {
                    self.paths.seek_relative((boundary + 1) as i64)?;
                }
            }
            if !read_git_field(&mut self.paths, &mut record)? {
                break;
            }
            // Like directory listings, only offer paths the UI can open exactly.
            let Ok(path) = std::str::from_utf8(&record) else {
                continue;
            };
            let mut entry = path;
            loop {
                let (parent, name) = entry.rsplit_once('/').unwrap_or(("", entry));
                let dir = entry != path;
                if name.to_lowercase().contains(needle)
                    && (!dir || self.directories.insert(entry.to_owned()))
                {
                    self.pending.push_back(FileSearchHit {
                        path: entry.to_owned(),
                        dir,
                        kind: GitFileKind::Regular,
                    });
                }
                // Siblings have identical directory matches, even across pages.
                if !dir {
                    if self.previous_parent == parent {
                        break;
                    }
                    self.previous_parent.clear();
                    self.previous_parent.push_str(parent);
                }
                if parent.is_empty() {
                    break;
                }
                entry = parent;
            }
        }
        active()?;
        let mut hits: Vec<_> = self
            .pending
            .drain(..limit.min(self.pending.len()))
            .collect();
        let paths = hits
            .iter()
            .map(|hit| (hit.path.as_str(), hit.dir))
            .collect::<Vec<_>>();
        let kinds = files::file_kinds(repo, &paths, active).unwrap_or_default();
        active()?;
        for hit in &mut hits {
            hit.kind = kinds.get(&hit.path).copied().unwrap_or_default();
            hit.dir |= hit.kind == GitFileKind::Submodule;
            (&hit.path, hit.dir, hit.kind).hash(&mut self.prefix);
        }
        Ok(hits)
    }
}

impl tauri::Resource for FileSearchIndex {
    fn close(self: Arc<Self>) {
        self.processes.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sibling_skip_keeps_partial_records_and_distinct_paths() {
        let first = "Café/note.txt\0";
        for next in [
            "Café/CAFÉ.txt\0",
            "Café/sub/CAFÉ/index.txt\0",
            "Caféine/note.txt\0",
            "CAFÉ/note.txt\0",
        ] {
            let listing = format!("{first}{next}");
            let folded = listing.to_lowercase();
            let mut paths = BufReader::new(listing.as_bytes());
            let skipped = skip_siblings(&mut paths, &folded, "Café", "café").unwrap();
            assert_eq!(skipped, first.len());
            assert_eq!(paths.fill_buf().unwrap(), next.as_bytes());
        }

        let listing = format!("{first}Café/éclair.txt\0");
        let mut paths =
            BufReader::with_capacity(first.len() + "Café/".len() + 1, listing.as_bytes());
        let skipped = skip_siblings(&mut paths, &listing.to_lowercase(), "Café", "café").unwrap();
        assert_eq!(skipped, first.len());
        let mut record = Vec::new();
        assert!(read_git_field(&mut paths, &mut record).unwrap());
        assert_eq!(record, "Café/éclair.txt".as_bytes());
    }

    #[test]
    fn a_shared_directory_does_not_hide_later_matches_in_the_same_subtree() {
        let (root, repo) = super::super::tests::temp_repo();
        for path in [
            "Notes/a",
            "Notes/b",
            "Notes/c-notes.txt",
            "Notes/d",
            "Notes/team/Notes/e",
            "NotesPlus/f",
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, []).unwrap();
        }
        let index = FileSearchIndex::new(repo);
        let page = index.page("notes", 1).unwrap();
        drop(index);
        fs::remove_dir_all(root).unwrap();
        let mut hits = page
            .hits
            .iter()
            .map(|hit| (hit.path.as_str(), hit.dir))
            .collect::<Vec<_>>();
        hits.sort_unstable();
        assert_eq!(
            hits,
            [
                ("Notes", true),
                ("Notes/c-notes.txt", false),
                ("Notes/team/Notes", true),
                ("NotesPlus", true),
            ]
        );
        assert!(!page.truncated);
    }

    #[test]
    fn folded_offsets_are_safe_for_unicode_and_skip_oversized_or_lossy_listings() {
        use std::io::Write;
        for (raw, expected) in [
            ("Notes/CAFÉ.txt\0".as_bytes(), Some("notes/café.txt\0")),
            ("İ.txt\0".as_bytes(), None),
            (&b"invalid-\xff\0"[..], None),
        ] {
            let mut spool = tempfile::spooled_tempfile(MEMORY_BYTES);
            spool.write_all(raw).unwrap();
            assert_eq!(folded_paths(&mut spool).unwrap().as_deref(), expected);
            let mut original = Vec::new();
            spool.read_to_end(&mut original).unwrap();
            assert_eq!(original, raw);
        }
        let mut spool = tempfile::spooled_tempfile(32);
        spool.write_all(&vec![b'x'; MEMORY_BYTES / 2 + 1]).unwrap();
        assert!(folded_paths(&mut spool).unwrap().is_none());
        assert_eq!(spool.stream_position().unwrap(), 0);
    }

    #[test]
    fn search_preserves_unicode_paths_and_distinct_directory_matches() {
        let (root, repo) = super::super::tests::temp_repo();
        for dir in ["Café", "Nested/CAFÉ"] {
            fs::create_dir_all(root.join(dir)).unwrap();
            for file in ["A.txt", "B.txt"] {
                fs::write(root.join(dir).join(file), []).unwrap();
            }
        }
        let index = FileSearchIndex::new(repo);
        let names = index.page("caf", 1).unwrap();
        assert_eq!(names.hits.len(), 2);
        assert!(names.hits.iter().all(|hit| hit.dir));
        assert_eq!(index.page("TXT", 2).unwrap().hits.len(), 4);
        drop(index);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "builds a 10,001-entry index"]
    fn resume_ten_thousand_hits_in_one_request() {
        use std::fmt::Write;
        let (root, repo) = super::super::tests::temp_repo();
        let blob = run_git_input(&root, &["hash-object", "-w", "--stdin"], b"sample").unwrap();
        let oid = std::str::from_utf8(&blob).unwrap().trim();
        let mut input = String::new();
        for i in 0..=10_000 {
            writeln!(input, "100644 {oid}\tsrc/{:03}/module-{i:05}.txt", i / 100).unwrap();
        }
        run_git_input(&root, &["update-index", "--index-info"], input.as_bytes()).unwrap();
        let index = FileSearchIndex::new(repo.clone());
        let start = Instant::now();
        let mut cursor = String::new();
        for _ in 0..50 {
            let page = index.page("module-", 1).unwrap();
            assert!(page.truncated);
            cursor = page.cursor;
        }
        println!("50 pages: {:?}", start.elapsed());
        let fresh = FileSearchIndex::new(repo);
        let start = Instant::now();
        let tail = fresh
            .read_page(
                "module-",
                1,
                Some(FileSearchResume {
                    count: 10_000,
                    cursor,
                    refresh_only: false,
                }),
            )
            .unwrap();
        println!("Resume and read tail: {:?}", start.elapsed());
        assert!(tail.resumed && !tail.truncated);
        assert_eq!(tail.hits.len(), 1);
        assert_eq!(tail.hits[0].path, "src/100/module-10000.txt");
        drop(fresh);
        drop(index);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pages_share_a_listing_and_changed_queries_restart_at_the_root() {
        let (root, repo) = super::super::tests::temp_repo();
        fs::create_dir(root.join("Components")).unwrap();
        for n in 0..=PAGE {
            fs::write(root.join(format!("Components/button-{n}")), []).unwrap();
        }
        fs::write(root.join(".gitignore"), "ignored*\n").unwrap();
        fs::write(root.join("ignored-button"), []).unwrap();
        let index = FileSearchIndex::new(repo);
        let first = index.page("BUTTON", 1).unwrap();
        assert!(first.truncated);
        assert_eq!(first.hits.len(), PAGE);
        let tail = index.page("BUTTON", 1).unwrap();
        assert_eq!(tail.hits.len(), 1);
        assert!(!tail.truncated);
        assert!(!first
            .hits
            .iter()
            .any(|hit| hit.path == tail.hits[0].path || hit.path.starts_with("ignored")));
        let resume = |refresh_only| {
            Some(FileSearchResume {
                count: first.hits.len(),
                cursor: first.cursor.clone(),
                refresh_only,
            })
        };
        let fresh = FileSearchIndex::new(index.repo.clone());
        let check = fresh.read_page("button", 1, resume(true)).unwrap();
        assert!(check.resumed && check.truncated && check.hits.is_empty());
        assert_eq!(
            fresh.page("button", 1).unwrap().hits[0].path,
            tail.hits[0].path
        );
        let retry = fresh.read_page("button", 2, resume(false)).unwrap();
        assert!(retry.resumed && !retry.truncated);
        assert_eq!(retry.hits[0].path, tail.hits[0].path);

        fs::write(root.join(".gitattributes"), "button-* filter=lfs\n").unwrap();
        let changed = fresh.read_page("button", 3, resume(false)).unwrap();
        assert!(!changed.resumed);
        assert_eq!(changed.hits.len(), PAGE);
        assert_eq!(changed.hits[0].kind, GitFileKind::Lfs);
        fs::remove_file(root.join(".gitattributes")).unwrap();
        fs::remove_file(root.join(&first.hits[0].path)).unwrap();
        let replaced = FileSearchIndex::new(index.repo.clone())
            .read_page("button", 1, resume(true))
            .unwrap();
        assert!(!replaced.resumed && !replaced.truncated);
        assert_eq!(replaced.hits[0].path, first.hits[1].path);

        let folders = index.page("components", 2).unwrap();
        assert_eq!(folders.hits.len(), 1);
        assert!(folders.hits[0].dir);
        assert_eq!(folders.hits[0].path, "Components");
        assert!(index.page("BUTTON", 1).unwrap_err().is_cancelled());
        drop(index);
        fs::remove_dir_all(root).unwrap();
    }
}
