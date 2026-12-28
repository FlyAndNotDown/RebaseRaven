use super::*;
use sha2::{Digest, Sha256};
use std::borrow::Cow;

#[derive(Debug, Clone)]
pub(super) struct ParsedDiff<'a> {
    pub path: String,
    pub old_path: Option<String>,
    pub binary: bool,
    pub hunks: Vec<ParsedHunk<'a>>,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedHunk<'a> {
    pub header: String,
    pub old_start: u32,
    pub new_start: u32,
    pub lines: Vec<ParsedLine<'a>>,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedLine<'a> {
    pub origin: u8,
    pub content: Cow<'a, [u8]>,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct GitDiff {
    #[serde(flatten)]
    pub diff: FileDiff,
    pub fingerprint: Option<String>,
}

fn fingerprint_hasher(path: &str, staged: bool) -> Sha256 {
    let mut digest = Sha256::new();
    digest.update(path.as_bytes());
    digest.update([0, u8::from(staged)]);
    digest
}

pub(super) fn diff_fingerprint(path: &str, staged: bool, bytes: &[u8]) -> String {
    let mut digest = fingerprint_hasher(path, staged);
    digest.update(bytes);
    format!("{:x}", digest.finalize())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum WorkdirSource {
    Staged,
    Unstaged,
    Untracked,
}

impl WorkdirSource {
    pub(super) fn from_status(staged: bool, untracked_hint: bool) -> Self {
        match (staged, untracked_hint) {
            (true, _) => Self::Staged,
            (false, true) => Self::Untracked,
            (false, false) => Self::Unstaged,
        }
    }
}

pub(super) fn workdir_diff(
    repo: &Repository,
    path: &str,
    source: WorkdirSource,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<GitDiff> {
    processes.active()?;
    let rel = to_git_path(path);
    // The snapshot only determines which query runs first. The index may have
    // changed since selection, so always verify before showing a new file.
    // Known binary extensions already get an empty binary preview from the
    // tracked query. Avoid reading the full working file with --no-index.
    if source == WorkdirSource::Untracked
        && !looks_binary_path(&rel)
        && is_untracked(repo, &rel, processes)?
    {
        return untracked_diff_preview(repo, &rel, ignore_whitespace, processes);
    }
    let staged = source == WorkdirSource::Staged;
    let preview = tracked_diff_preview(repo, &[], staged, ignore_whitespace, &rel, processes)?;
    if source == WorkdirSource::Unstaged
        && !preview.diff.truncated
        && !preview.diff.binary
        && preview.diff.lines.is_empty()
        && is_untracked(repo, &rel, processes)?
    {
        return untracked_diff_preview(repo, &rel, ignore_whitespace, processes);
    }
    Ok(preview)
}

fn untracked_diff_preview(
    repo: &Repository,
    path: &str,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<GitDiff> {
    let (bytes, truncated) = untracked_diff_bytes(repo, path, ignore_whitespace, processes)?;
    let mut diff = file_diff_from_parsed(&parse_unified_diff(&bytes, path)?, path);
    diff.truncated |= truncated;
    let fingerprint =
        (!ignore_whitespace && !diff.binary).then(|| diff_fingerprint(path, false, &bytes));
    Ok(GitDiff { diff, fingerprint })
}

/// Git normalizes the new file exactly as it will be stored in the index. The
/// full blob ID in the header also authenticates content past the preview cap.
pub(super) fn untracked_diff_bytes(
    repo: &Repository,
    path: &str,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<(Vec<u8>, bool)> {
    processes.active()?;
    ensure_inside_workdir(repo, path)?;
    let mut args = diff_args(ignore_whitespace);
    args.extend(["--no-index", "--", "/dev/null", path]);
    read_patch_stream(
        spawn_git_stdout(repo.workdir(), &args)?,
        processes,
        PatchCommand::NoIndex,
        |reader| read_patch_prefix(reader, None),
    )
}

pub fn commit_details(root: &Path, oid: &str) -> AppResult<CommitDetails> {
    let info = repo::commit_info_at(root, oid)?;
    let files = commit_files_from_git(root, &info.id)?;
    Ok(CommitDetails {
        commit: summary_from_info(&info),
        message: info.message,
        files,
    })
}

pub(super) fn commit_files_from_git(root: &Path, oid: &str) -> AppResult<Vec<CommitFile>> {
    let stdout = run_git_stdout(
        root,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "--no-renames",
            "--root",
            "--diff-merges=first-parent",
            "-z",
            oid,
        ],
    )?;
    parse_name_status_z(&stdout)
}

pub(super) fn parse_name_status_z(bytes: &[u8]) -> AppResult<Vec<CommitFile>> {
    let mut files = Vec::new();
    let mut parts = status_fields(bytes)?;
    while let Some(status) = parts.next() {
        let Some(&code) = status.first() else {
            continue;
        };
        let kind = kind_from_xy(code);
        let first = status_path(parts.next())?;
        // --name-status lists the source before the destination, unlike status -z.
        let (path, old_path) = if matches!(code, b'R' | b'C') {
            (status_path(parts.next())?, Some(first.to_owned()))
        } else {
            (first, None)
        };
        files.push(CommitFile {
            binary: looks_binary_path(path),
            path: path.to_owned(),
            old_path,
            kind: kind.to_string(),
        });
    }
    Ok(files)
}

pub fn compare_files(repo: &Repository, base: &str, head: &str) -> AppResult<Vec<CommitFile>> {
    let (base, head) = repo::comparison_commits(repo, base, head)?;
    compare_files_from_git(workdir(repo)?, &base, &head)
}

pub(super) fn compare_files_from_git(
    root: &Path,
    base: &str,
    head: &str,
) -> AppResult<Vec<CommitFile>> {
    let stdout = run_git_stdout(
        root,
        &["diff", "--name-status", "-z", "--find-renames", base, head],
    )?;
    parse_name_status_z(&stdout)
}

pub(super) fn compare_file_diff(
    repo: &Repository,
    base: &str,
    head: &str,
    path: &str,
    old_path: Option<&str>,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<FileDiff> {
    processes.active()?;
    let (base, head) = repo::comparison_commits(repo, base, head)?;
    let Some(old_path) = old_path.filter(|old| !old.is_empty() && *old != path) else {
        return diff_between(repo, &base, &head, path, ignore_whitespace, processes);
    };
    let path = to_git_path(path);
    let source = to_git_path(old_path);
    // The comparison already identified a rename. Restrict Git to this pair
    // so the source is available for similarity detection without a tree scan.
    let mut args = diff_args(ignore_whitespace);
    args.extend(["--find-renames", &base, &head, "--", &source, &path]);
    let diff = patch_preview(repo.workdir(), &args, &path, false, false, processes)?.diff;
    if diff.path != path || diff.old_path.as_deref() != Some(source.as_str()) {
        return Err(AppError::msg(
            "The rename changed. Refresh the comparison and try again.",
        ));
    }
    Ok(diff)
}

pub(super) fn commit_file_diff(
    root: &Path,
    oid: &str,
    path: &str,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<FileDiff> {
    let path = to_git_path(path);
    let mut args = patch_args("diff-tree", ignore_whitespace);
    args.extend([
        "--root",
        "--diff-merges=first-parent",
        "-r",
        "-p",
        "--no-commit-id",
        "--end-of-options",
        oid.trim(),
        "--",
        &path,
    ]);
    Ok(patch_preview(root, &args, &path, false, false, processes)?.diff)
}

pub(super) fn diff_between(
    repo: &Repository,
    base: &str,
    head: &str,
    path: &str,
    ignore_whitespace: bool,
    processes: &ReadProcesses,
) -> AppResult<FileDiff> {
    let rel = to_git_path(path);
    Ok(tracked_diff_preview(
        repo,
        &[base, head],
        false,
        ignore_whitespace,
        &rel,
        processes,
    )?
    .diff)
}

fn tracked_diff_preview(
    repo: &Repository,
    revisions: &[&str],
    staged: bool,
    ignore_whitespace: bool,
    path: &str,
    processes: &ReadProcesses,
) -> AppResult<GitDiff> {
    let args = tracked_diff_args(revisions, staged, ignore_whitespace, path);
    patch_preview(
        repo.workdir(),
        &args,
        path,
        staged,
        revisions.is_empty() && !ignore_whitespace,
        processes,
    )
}

fn patch_preview(
    root: &Path,
    args: &[&str],
    path: &str,
    staged: bool,
    fingerprint: bool,
    processes: &ReadProcesses,
) -> AppResult<GitDiff> {
    processes.active()?;
    let (result, _) = read_patch_stream(
        spawn_git_stdout(root, args)?,
        processes,
        PatchCommand::Tracked,
        |reader| read_diff_preview(reader, path, staged, fingerprint),
    )?;
    Ok(result)
}

enum PatchCommand {
    Tracked,
    NoIndex,
}

fn read_patch_stream<T>(
    mut child: crate::diagnostics::LoggedChild,
    processes: &ReadProcesses,
    command: PatchCommand,
    read: impl FnOnce(&mut dyn Read) -> AppResult<(T, bool)>,
) -> AppResult<(T, bool)> {
    let mut reader = child
        .stdout
        .take()
        .ok_or_else(|| AppError::msg("Could not read Git diff"))?;
    let child = processes.track(child)?;
    let (result, stopped_early) = read(&mut reader)?;
    processes.active()?;
    if stopped_early {
        child
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .finish_preview();
    } else {
        match command {
            PatchCommand::Tracked => processes.wait_checked(&child, "Could not read Git diff")?,
            // --no-index reports differences with exit code 1.
            PatchCommand::NoIndex => {
                processes.wait_until(&child, |child| match child.try_wait()? {
                    None => Ok(false),
                    Some(status) if matches!(status.code(), Some(0 | 1)) => Ok(true),
                    Some(_) => Err(AppError::msg("Could not read the new file's diff")),
                })?
            }
        }
    }
    Ok((result, stopped_early))
}

/// Retain complete preview lines only. Feed the entire patch to the review
/// fingerprint, including bytes beyond the visible prefix.
fn read_diff_preview(
    reader: impl Read,
    path: &str,
    staged: bool,
    fingerprint: bool,
) -> AppResult<(GitDiff, bool)> {
    let mut digest = fingerprint.then(|| fingerprint_hasher(path, staged));
    let (preview, truncated) = read_patch_prefix(reader, digest.as_mut())?;
    let mut diff = file_diff_from_parsed(&parse_unified_diff(&preview, path)?, path);
    diff.truncated |= truncated;
    let stopped_early = truncated && !fingerprint;
    let fingerprint = digest
        .filter(|_| !diff.binary)
        .map(|digest| format!("{:x}", digest.finalize()));
    Ok((GitDiff { diff, fingerprint }, stopped_early))
}

fn read_patch_prefix(
    mut reader: impl Read,
    mut digest: Option<&mut Sha256>,
) -> AppResult<(Vec<u8>, bool)> {
    let mut preview = Vec::new();
    let mut buffer = [0u8; 32 * 1024];
    let mut lines = 0;
    let mut truncated = false;
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        let chunk = &buffer[..count];
        if let Some(hash) = digest.as_mut() {
            hash.update(chunk);
        }
        if truncated {
            continue;
        }
        // Allow space for patch headers and missing-newline markers as well as displayed rows.
        for part in chunk.split_inclusive(|byte| *byte == b'\n') {
            if lines >= 2 * MAX_DIFF_LINES + 16
                || preview.len() + part.len() > MAX_TEXT_BYTES as usize
            {
                truncated = true;
                if !preview.ends_with(b"\n") {
                    preview.truncate(
                        preview
                            .iter()
                            .rposition(|b| *b == b'\n')
                            .map_or(0, |end| end + 1),
                    );
                }
                break;
            }
            preview.extend_from_slice(part);
            lines += usize::from(part.ends_with(b"\n"));
        }
        if truncated && digest.is_none() {
            break;
        }
    }
    Ok((preview, truncated))
}

pub(super) fn git_diff_bytes(
    repo: &Repository,
    revisions: &[&str],
    staged: bool,
    ignore_whitespace: bool,
    path: &str,
) -> AppResult<Vec<u8>> {
    run_git_stdout(
        repo.workdir(),
        &tracked_diff_args(revisions, staged, ignore_whitespace, path),
    )
}

fn tracked_diff_args<'a>(
    revisions: &[&'a str],
    staged: bool,
    ignore_whitespace: bool,
    path: &'a str,
) -> Vec<&'a str> {
    let mut args = diff_args(ignore_whitespace);
    if staged {
        args.push("--cached");
    }
    args.extend_from_slice(revisions);
    args.push("--");
    args.push(path);
    args
}

fn diff_args(ignore_whitespace: bool) -> Vec<&'static str> {
    patch_args("diff", ignore_whitespace)
}

fn patch_args(command: &'static str, ignore_whitespace: bool) -> Vec<&'static str> {
    let mut args = vec![
        "--literal-pathspecs",
        "-c",
        "core.quotePath=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "-c",
        "diff.noprefix=false",
        command,
        "--full-index",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "-U3",
    ];
    if ignore_whitespace {
        args.push("-w");
    }
    args
}

pub(super) fn file_diff_from_parsed(parsed: &ParsedDiff, fallback: &str) -> FileDiff {
    let path = if parsed.path.is_empty() {
        fallback.to_string()
    } else {
        parsed.path.clone()
    };
    let old_path = parsed.old_path.clone();
    if parsed.binary || looks_binary_path(&path) {
        return FileDiff {
            path,
            old_path,
            binary: true,
            truncated: false,
            lines: Vec::new(),
        };
    }
    let mut lines = Vec::new();
    let mut truncated = false;
    for hunk in &parsed.hunks {
        if lines.len() >= MAX_DIFF_LINES {
            truncated = true;
            break;
        }
        lines.push(DiffLine {
            kind: "hunk".to_string(),
            content: hunk.header.clone(),
            crlf: None,
            old_lineno: None,
            new_lineno: None,
        });
        for line in &hunk.lines {
            if lines.len() >= MAX_DIFF_LINES {
                truncated = true;
                break;
            }
            let mut content = String::from_utf8_lossy(&line.content).into_owned();
            let crlf = content.ends_with('\n').then(|| content.ends_with("\r\n"));
            if let Some(windows) = crlf {
                content.truncate(content.len() - if windows { 2 } else { 1 });
            }
            let kind = match line.origin {
                b'+' => "add",
                b'-' => "delete",
                _ => "context",
            };
            lines.push(DiffLine {
                kind: kind.to_string(),
                crlf: if kind == "context" { None } else { crlf },
                content,
                old_lineno: line.old_lineno,
                new_lineno: line.new_lineno,
            });
        }
        if truncated {
            break;
        }
    }
    FileDiff {
        path,
        old_path,
        binary: false,
        truncated,
        lines,
    }
}

/// Keep hunk contents byte-for-byte for partial staging. Only display text
/// can be decoded lossily. Rename paths have to round-trip.
pub(super) fn parse_unified_diff<'a>(bytes: &'a [u8], fallback: &str) -> AppResult<ParsedDiff<'a>> {
    // String splitting uses the standard library's optimized newline search.
    match std::str::from_utf8(bytes) {
        Ok(text) => parse_patch_lines(text.split_inclusive('\n').map(str::as_bytes), fallback),
        Err(_) => parse_patch_lines(bytes.split_inclusive(|byte| *byte == b'\n'), fallback),
    }
}

fn parse_patch_lines<'a>(
    lines: impl Iterator<Item = &'a [u8]>,
    fallback: &str,
) -> AppResult<ParsedDiff<'a>> {
    let mut lines = lines.peekable();
    let crlf = lines.peek().is_some_and(|line| line.ends_with(b"\r\n"));
    let mut parsed = ParsedDiff {
        path: fallback.to_string(),
        old_path: None,
        binary: false,
        hunks: Vec::new(),
    };
    let mut hunk: Option<ParsedHunk> = None;
    let mut old_no = 0_u32;
    let mut new_no = 0_u32;
    let mut saw_file = false;

    for raw in lines {
        if let (Some(current), [b'+' | b'-' | b' ', ..]) = (hunk.as_mut(), raw) {
            if raw.contains(&0) {
                parsed.binary = true;
                parsed.hunks.clear();
                hunk = None;
            } else {
                current
                    .lines
                    .push(parse_hunk_line(raw, crlf, &mut old_no, &mut new_no));
            }
            continue;
        }
        let line = raw.strip_suffix(b"\n").unwrap_or(raw);
        let line = if crlf {
            line.strip_suffix(b"\r").unwrap_or(line)
        } else {
            line
        };
        if line.starts_with(b"diff --git ") {
            if let Some(done) = hunk.take() {
                parsed.hunks.push(done);
            }
            if saw_file && parsed.path == fallback {
                break;
            }
            saw_file = true;
            parsed.hunks.clear();
            parsed.binary = false;
            parsed.old_path = None;
            parsed.path = fallback.to_string();
            continue;
        }
        if let Some(name) = line.strip_prefix(b"rename from ") {
            let name = unquote_git_path(name)?;
            if name != parsed.path {
                parsed.old_path = Some(name);
            }
            continue;
        }
        if let Some(name) = line.strip_prefix(b"rename to ") {
            parsed.path = unquote_git_path(name)?;
            continue;
        }
        if line.starts_with(b"Binary files ") || line.starts_with(b"GIT binary patch") {
            parsed.binary = true;
            parsed.hunks.clear();
            hunk = None;
            continue;
        }
        if line.starts_with(b"@@") {
            if let Some(done) = hunk.take() {
                parsed.hunks.push(done);
            }
            let header = String::from_utf8_lossy(line);
            let Some((old_start, new_start)) = parse_hunk_header(&header) else {
                continue;
            };
            old_no = old_start;
            new_no = new_start;
            hunk = Some(ParsedHunk {
                header: header.into_owned(),
                old_start,
                new_start,
                lines: Vec::new(),
            });
            continue;
        }
        if line.starts_with(b"\\") {
            if let Some(current) = hunk.as_mut() {
                if let Some(last) = current.lines.last_mut() {
                    if last.content.ends_with(b"\n") {
                        last.content.to_mut().pop();
                    }
                }
            }
            continue;
        }
    }
    if let Some(done) = hunk.take() {
        if !parsed.binary {
            parsed.hunks.push(done);
        }
    }
    if parsed.binary {
        parsed.hunks.clear();
    }
    Ok(parsed)
}

fn parse_hunk_line<'a>(raw: &'a [u8], crlf: bool, old: &mut u32, new: &mut u32) -> ParsedLine<'a> {
    fn advance(number: &mut u32) -> u32 {
        let current = *number;
        *number = current.saturating_add(1);
        current
    }
    let origin = raw[0];
    let content = &raw[1..];
    let content = if !crlf && content.ends_with(b"\n") {
        Cow::Borrowed(content)
    } else {
        let content = content.strip_suffix(b"\n").unwrap_or(content);
        let content = if crlf {
            content.strip_suffix(b"\r").unwrap_or(content)
        } else {
            content
        };
        let mut line = Vec::with_capacity(content.len() + 1);
        line.extend_from_slice(content);
        line.push(b'\n');
        Cow::Owned(line)
    };
    ParsedLine {
        origin,
        content,
        old_lineno: (origin != b'+').then(|| advance(old)),
        new_lineno: (origin != b'-').then(|| advance(new)),
    }
}

fn parse_hunk_header(line: &str) -> Option<(u32, u32)> {
    let rest = line.strip_prefix("@@ -")?;
    let (old, rest) = rest.split_once(' ')?;
    let rest = rest.strip_prefix('+')?;
    let new = rest.split_once(' ').map(|(value, _)| value).unwrap_or(rest);
    let old_start = old.split(',').next()?.parse().ok()?;
    let new_start = new.split(',').next()?.parse().ok()?;
    Some((old_start, new_start))
}

pub(super) fn unquote_git_path(value: &[u8]) -> AppResult<String> {
    let invalid = || AppError::msg("Invalid quoted Git path");
    let Some(rest) = value.strip_prefix(b"\"") else {
        if value.contains(&0) {
            return Err(invalid());
        }
        return status_path(Some(value)).map(str::to_owned);
    };
    let inner = rest.strip_suffix(b"\"").ok_or_else(invalid)?;
    let mut bytes = inner.iter().copied();
    let mut out = Vec::with_capacity(inner.len());
    while let Some(byte) = bytes.next() {
        let decoded = match byte {
            b'"' => return Err(invalid()),
            b'\\' => match bytes.next().ok_or_else(invalid)? {
                escaped @ (b'\\' | b'"') => escaped,
                b'a' => 7,
                b'b' => 8,
                b'f' => 12,
                b'v' => 11,
                b'n' => b'\n',
                b't' => b'\t',
                b'r' => b'\r',
                // Git always emits three octal digits for a single byte.
                first @ b'0'..=b'3' => {
                    let mut octal = || match bytes.next() {
                        Some(digit @ b'0'..=b'7') => Ok(digit - b'0'),
                        _ => Err(invalid()),
                    };
                    ((first - b'0') << 6) | (octal()? << 3) | octal()?
                }
                _ => return Err(invalid()),
            },
            other => other,
        };
        if decoded == 0 {
            return Err(invalid());
        }
        out.push(decoded);
    }
    if out.is_empty() {
        return Err(invalid());
    }
    String::from_utf8(out).map_err(|_| AppError::msg(INVALID_GIT_PATH))
}

#[cfg(test)]
mod tests {
    use super::parse_unified_diff;

    #[test]
    fn a_closed_commit_reader_cancels_before_starting_git() {
        let processes = super::ReadProcesses::default();
        processes.close();
        let result = super::commit_file_diff(
            std::path::Path::new("unused"),
            "HEAD",
            "file.txt",
            false,
            &processes,
        );
        assert!(result.unwrap_err().is_cancelled());
    }

    #[cfg(unix)]
    fn patch_helper(script: &str) -> crate::diagnostics::LoggedChild {
        use crate::diagnostics::{Code, CommandTrace};
        use std::process::Stdio;
        let mut command = super::git_command("/bin/sh");
        command
            .args(["-c", script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        CommandTrace::new(Code::GitDiff, &command)
            .spawn(command)
            .unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_patch_interrupts_exit_waits_for_tracked_and_new_files() {
        use super::{read_patch_prefix, read_patch_stream, PatchCommand, ReadProcesses};
        use std::time::{Duration, Instant};
        for command in [PatchCommand::Tracked, PatchCommand::NoIndex] {
            let processes = ReadProcesses::default();
            let child = patch_helper("exec 1>&-; exec sleep 3");
            let (done, eof) = std::sync::mpsc::channel();
            let result = std::thread::scope(|scope| {
                let waiting = scope.spawn(|| {
                    read_patch_stream(child, &processes, command, |reader| {
                        let prefix = read_patch_prefix(reader, None)?;
                        done.send(()).unwrap();
                        Ok(prefix)
                    })
                });
                eof.recv_timeout(Duration::from_secs(2)).unwrap();
                std::thread::sleep(Duration::from_millis(60));
                let start = Instant::now();
                processes.close();
                let result = waiting.join().unwrap();
                assert!(start.elapsed() < Duration::from_secs(2));
                result
            });
            assert!(result.unwrap_err().is_cancelled());
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_new_file_diffs_accept_an_exit_code_of_one() {
        use super::{read_patch_prefix, read_patch_stream, PatchCommand, ReadProcesses};
        let run = |command, script| {
            read_patch_stream(
                patch_helper(script),
                &ReadProcesses::default(),
                command,
                |reader| read_patch_prefix(reader, None),
            )
        };
        assert!(run(PatchCommand::NoIndex, "exit 1").is_ok());
        assert!(run(PatchCommand::NoIndex, "exit 2").is_err());
        let failure = run(
            PatchCommand::Tracked,
            "printf 'invalid revision\\n' >&2; exit 1",
        )
        .unwrap_err();
        assert_eq!(failure.to_string(), "invalid revision");
    }

    #[test]
    #[ignore = "parses a large synthetic patch for line staging"]
    fn bench_unified_diff() {
        let mut patch = b"diff --git a/note b/note\n@@ -0,0 +1,100000 @@\n".to_vec();
        for _ in 0..100_000 {
            patch.extend_from_slice(b"+example setting is enabled\n");
        }
        let start = std::time::Instant::now();
        let parsed = parse_unified_diff(&patch, "note").unwrap();
        assert_eq!(parsed.hunks[0].lines.len(), 100_000);
        eprintln!("Parsed 100k patch lines in {:?}", start.elapsed());
    }

    #[test]
    fn preview_hashes_the_full_patch_with_bounded_display_lines() {
        let mut patch = b"@@ -0,0 +1,400000 @@\n".to_vec();
        for _ in 0..400_000 {
            patch.extend_from_slice(b"+example setting is enabled\n");
        }
        let (preview, stopped) =
            super::read_diff_preview(patch.as_slice(), "example.txt", false, true).unwrap();
        assert!(!stopped);
        assert_eq!(preview.diff.lines.len(), super::MAX_DIFF_LINES);
        assert!(preview.diff.truncated);
        let mut reader = std::io::Cursor::new(&patch);
        let (history, stopped) =
            super::read_diff_preview(&mut reader, "example.txt", false, false).unwrap();
        assert!(stopped && history.diff.truncated);
        assert!(reader.position() < patch.len() as u64);
        assert_eq!(history.diff.lines.len(), preview.diff.lines.len());
        assert!(history.fingerprint.is_none());
        assert_eq!(
            preview.fingerprint.as_deref(),
            Some(super::diff_fingerprint("example.txt", false, &patch).as_str())
        );
        patch.push(b'!');
        assert_ne!(
            preview.fingerprint.unwrap(),
            super::diff_fingerprint("example.txt", false, &patch)
        );
    }

    #[test]
    fn unified_diff_keeps_line_numbers_and_a_missing_newline() {
        let raw = "\
diff --git a/file.txt b/file.txt
index 1111111..2222222 100644
--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,3 @@
 keep
-old
+new
 same
\\ No newline at end of file
";
        let parsed = parse_unified_diff(raw.as_bytes(), "file.txt").unwrap();
        assert!(!parsed.binary);
        assert_eq!(parsed.hunks.len(), 1);
        let hunk = &parsed.hunks[0];
        assert_eq!(hunk.old_start, 1);
        assert_eq!(hunk.new_start, 1);
        assert_eq!(hunk.lines.len(), 4);
        assert_eq!(hunk.lines[0].origin, b' ');
        assert_eq!(hunk.lines[0].old_lineno, Some(1));
        assert_eq!(hunk.lines[0].new_lineno, Some(1));
        assert_eq!(hunk.lines[1].origin, b'-');
        assert_eq!(hunk.lines[1].old_lineno, Some(2));
        assert!(hunk.lines[1].new_lineno.is_none());
        assert_eq!(hunk.lines[2].origin, b'+');
        assert_eq!(hunk.lines[2].new_lineno, Some(2));
        assert!(!hunk.lines[3].content.ends_with(b"\n"));
        assert_eq!(hunk.lines[3].old_lineno, Some(3));
        assert_eq!(hunk.lines[3].new_lineno, Some(3));
    }

    #[test]
    fn rename_paths_keep_significant_spaces_and_git_escapes() {
        let raw = b"diff --git a/ old  b/ new \nrename from  old \nrename to  new \n";
        let parsed = parse_unified_diff(raw, " new ").unwrap();
        assert_eq!(parsed.old_path.as_deref(), Some(" old "));
        assert_eq!(parsed.path, " new ");
        let quoted = r#""old\a\b\f\v\t\n\r\\\"\040""#;
        assert_eq!(
            super::unquote_git_path(quoted.as_bytes()).unwrap(),
            "old\x07\x08\x0c\x0b\t\n\r\\\" "
        );
    }

    #[test]
    fn rename_paths_reject_invalid_bytes_and_malformed_escapes() {
        for path in [
            &b"old-\xff"[..],
            br#""old-\377""#,
            br#""bad\000""#,
            br#""bad\4""#,
            br#""bad\zz""#,
            br#""bad"tail"#,
            b"bad\0",
            b"",
        ] {
            for prefix in [&b"rename from "[..], b"rename to "] {
                let patch = [prefix, path, b"\n"].concat();
                assert!(parse_unified_diff(&patch, "a").is_err(), "{path:?}");
            }
        }
    }

    #[test]
    fn transport_crlf_does_not_replace_the_files_own_line_endings() {
        let patch = b"@@ -1,2 +1,2 @@\r\n base\r\n-before\r\r\n+after\xe9\r\n\\ No newline at end of file\r\n";
        let parsed = parse_unified_diff(patch, "note").unwrap();
        let lines = &parsed.hunks[0].lines;
        assert_eq!(lines[0].content.as_ref(), b"base\n");
        assert_eq!(lines[1].content.as_ref(), b"before\r\n");
        assert_eq!(lines[2].content.as_ref(), b"after\xe9");
    }

    #[test]
    fn a_nul_in_an_otherwise_text_patch_suppresses_all_hunks() {
        let parsed = parse_unified_diff(b"@@ -1 +1,2 @@\n line\n+bin\0ary\n", "note").unwrap();
        assert!(parsed.binary);
        assert!(parsed.hunks.is_empty());
    }

    #[test]
    fn unified_diff_marks_binary_files() {
        let raw = "\
diff --git a/icon.png b/icon.png
index 1111111..2222222 100644
Binary files a/icon.png and b/icon.png differ
";
        let parsed = parse_unified_diff(raw.as_bytes(), "icon.png").unwrap();
        assert!(parsed.binary);
        assert!(parsed.hunks.is_empty());
    }
}
