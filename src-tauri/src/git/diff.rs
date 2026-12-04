use super::*;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub(super) struct ParsedDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub binary: bool,
    pub hunks: Vec<ParsedHunk>,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedHunk {
    pub header: String,
    pub old_start: u32,
    pub new_start: u32,
    pub lines: Vec<ParsedLine>,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedLine {
    pub origin: u8,
    pub content: Vec<u8>,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
}

/// Which whitespace differences a diff leaves out.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffWhitespace {
    /// Show every difference.
    #[default]
    None,
    /// Leave out differences in line endings only.
    Eol,
    /// Leave out every whitespace difference.
    All,
}

/// How a diff is computed. Every command that previews a diff takes one of these.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DiffOptions {
    pub whitespace: DiffWhitespace,
    /// Show the whole file instead of three lines around each change.
    pub full_context: bool,
}

/// How much of a diff to read and show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiffLimits {
    /// Displayed rows, hunk headers included.
    pub lines: usize,
    /// Bytes of raw diff output read before giving up.
    pub bytes: usize,
}

impl Default for DiffLimits {
    fn default() -> Self {
        Self {
            lines: MAX_DIFF_LINES,
            bytes: MAX_TEXT_BYTES as usize,
        }
    }
}

/// A whole-file diff carries every unchanged line, so it needs far more room than the
/// changes alone; otherwise the changes past the first few thousand lines go missing.
/// The diff list is virtualized, so reading and parsing are what set this bound.
const FULL_CONTEXT_MAX_LINES: usize = 200_000;
const FULL_CONTEXT_MAX_BYTES: usize = 16_000_000;

impl DiffOptions {
    pub fn limits(&self) -> DiffLimits {
        if self.full_context {
            DiffLimits {
                lines: FULL_CONTEXT_MAX_LINES,
                bytes: FULL_CONTEXT_MAX_BYTES,
            }
        } else {
            DiffLimits::default()
        }
    }
}

#[cfg(test)]
impl DiffOptions {
    pub fn with_whitespace(whitespace: DiffWhitespace) -> Self {
        Self {
            whitespace,
            full_context: false,
        }
    }
}

/// More context than any file preview can hold, so git prints the whole file.
const FULL_CONTEXT_GIT: &str = "-U1000000";
pub(crate) const FULL_CONTEXT_LINES: &str = "1000000";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Crlf,
    Lf,
    Mixed,
}

/// A diff whose changed lines are mostly the same text with different line endings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct LineEndingChange {
    pub from: LineEnding,
    pub to: LineEnding,
}

fn line_ending_of(lines: usize, carriage_returns: usize) -> LineEnding {
    if carriage_returns == 0 {
        LineEnding::Lf
    } else if carriage_returns == lines {
        LineEnding::Crlf
    } else {
        LineEnding::Mixed
    }
}

/// Detects a diff that is largely a line-ending change.
///
/// Takes the changed lines as `(is_added, text)`, where text keeps a trailing `\r`.
/// The two sides must repeat most of each other's text and differ in line endings.
pub(crate) fn detect_line_ending_change<'a>(
    changed: impl IntoIterator<Item = (bool, &'a str)>,
) -> Option<LineEndingChange> {
    let mut removed = Vec::new();
    let mut added: HashMap<&str, usize> = HashMap::new();
    let (mut removed_cr, mut added_cr, mut added_total) = (0, 0, 0);
    for (is_added, text) in changed {
        let has_cr = text.ends_with('\r');
        let text = text.trim_end_matches('\r');
        if is_added {
            *added.entry(text).or_default() += 1;
            added_cr += usize::from(has_cr);
            added_total += 1;
        } else {
            removed.push(text);
            removed_cr += usize::from(has_cr);
        }
    }
    if removed.is_empty() || added_total == 0 {
        return None;
    }
    let from = line_ending_of(removed.len(), removed_cr);
    let to = line_ending_of(added_total, added_cr);
    if from == to {
        return None;
    }
    let matched = removed
        .iter()
        .filter(|text| match added.get_mut(*text) {
            Some(count) if *count > 0 => {
                *count -= 1;
                true
            }
            _ => false,
        })
        .count();
    // At least 80% of both sides must be repeated text.
    let mostly_same = matched * 5 >= removed.len() * 4 && matched * 5 >= added_total * 4;
    mostly_same.then_some(LineEndingChange { from, to })
}

#[derive(Debug, Serialize)]
pub struct WorkdirDiff {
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

pub fn workdir_diff(
    repo: &Repository,
    path: &str,
    staged: bool,
    options: DiffOptions,
) -> AppResult<WorkdirDiff> {
    let rel = to_git_path(path);
    let mut preview = tracked_diff_preview(repo, &[], staged, options, &rel)?;
    if !staged
        && !preview.diff.truncated
        && !preview.diff.binary
        && preview.diff.lines.is_empty()
        && is_untracked(repo, &rel)
    {
        let (bytes, truncated) = untracked_diff_bytes(repo, &rel, options)?;
        let mut diff = file_diff_from_parsed(
            &parse_unified_diff(&bytes, &rel),
            &rel,
            options.limits().lines,
        );
        diff.truncated |= truncated;
        let fingerprint = (options.whitespace == DiffWhitespace::None && !diff.binary)
            .then(|| diff_fingerprint(&rel, false, &bytes));
        preview = WorkdirDiff { diff, fingerprint };
    }
    Ok(preview)
}

/// Git normalizes the new file exactly as it will be stored in the index. The
/// full blob ID in the header also authenticates content past the preview cap.
pub(super) fn untracked_diff_bytes(
    repo: &Repository,
    path: &str,
    options: DiffOptions,
) -> AppResult<(Vec<u8>, bool)> {
    ensure_inside_workdir(repo, path)?;
    let mut args = diff_args(options);
    args.extend(["--no-index", "--", "/dev/null", path]);
    let mut child = spawn_git_stdout(repo.workdir(), &args)?;
    let max_bytes = options.limits().bytes;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or_else(|| AppError::msg("Could not read Git diff"))?
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > max_bytes;
    if truncated {
        stop_child(&mut child);
        bytes.truncate(
            bytes
                .iter()
                .rposition(|byte| *byte == b'\n')
                .map_or(0, |index| index + 1),
        );
    } else {
        let status = child.wait()?;
        if !status.success() && status.code() != Some(1) {
            return Err(AppError::msg("Could not read the new file's diff"));
        }
    }
    Ok((bytes, truncated))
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
    let mut parts = bytes.split(|b| *b == 0);
    while let Some(status) = parts.next() {
        if status.is_empty() {
            continue;
        }
        let status = std::str::from_utf8(status).unwrap_or("");
        let kind = match status.as_bytes().first() {
            Some(b'A') => "added",
            Some(b'D') => "deleted",
            Some(b'R') => "renamed",
            Some(b'C') => "copied",
            Some(b'T') => "typechange",
            Some(b'U') => "conflicted",
            _ => "modified",
        };
        let first = match parts.next() {
            Some(path) if !path.is_empty() => String::from_utf8_lossy(path).into_owned(),
            _ => continue,
        };
        let (path, old_path) = if matches!(kind, "renamed" | "copied") {
            match parts.next() {
                Some(path) if !path.is_empty() => {
                    (String::from_utf8_lossy(path).into_owned(), Some(first))
                }
                _ => (first, None),
            }
        } else {
            (first, None)
        };
        files.push(CommitFile {
            binary: looks_binary_path(&path),
            path,
            old_path,
            kind: kind.to_string(),
        });
    }
    Ok(files)
}

pub fn compare_files(repo: &Repository, base: &str, head: &str) -> AppResult<Vec<CommitFile>> {
    let base = base.trim();
    let head = head.trim();
    if base.is_empty() || head.is_empty() {
        return Err(AppError::msg("Two revisions are required"));
    }
    let base = peel_commit(repo, base)?.id().to_string();
    let head = peel_commit(repo, head)?.id().to_string();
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

pub fn compare_file_diff(
    repo: &Repository,
    base: &str,
    head: &str,
    path: &str,
    options: DiffOptions,
) -> AppResult<FileDiff> {
    let base = peel_commit(repo, base.trim())?.id().to_string();
    let head = peel_commit(repo, head.trim())?.id().to_string();
    diff_between(repo, &base, &head, path, options)
}

pub fn commit_file_diff(
    root: &Path,
    oid: &str,
    path: &str,
    options: DiffOptions,
) -> AppResult<FileDiff> {
    let path = to_git_path(path);
    let mut args = patch_args("diff-tree", options);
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
    Ok(patch_preview(root, &args, &path, false, false, options.limits())?.diff)
}

pub(super) fn diff_between(
    repo: &Repository,
    base: &str,
    head: &str,
    path: &str,
    options: DiffOptions,
) -> AppResult<FileDiff> {
    let rel = to_git_path(path);
    Ok(tracked_diff_preview(repo, &[base, head], false, options, &rel)?.diff)
}

fn tracked_diff_preview(
    repo: &Repository,
    revisions: &[&str],
    staged: bool,
    options: DiffOptions,
    path: &str,
) -> AppResult<WorkdirDiff> {
    let args = tracked_diff_args(revisions, staged, options, path);
    patch_preview(
        repo.workdir(),
        &args,
        path,
        staged,
        revisions.is_empty() && options.whitespace == DiffWhitespace::None,
        options.limits(),
    )
}

fn patch_preview(
    root: &Path,
    args: &[&str],
    path: &str,
    staged: bool,
    fingerprint: bool,
    limits: DiffLimits,
) -> AppResult<WorkdirDiff> {
    let mut child = spawn_git_stdout(root, args)?;
    let reader = child
        .stdout
        .take()
        .ok_or_else(|| AppError::msg("Could not read Git diff"))?;
    let (result, stopped_early) = read_diff_preview(reader, path, staged, fingerprint, limits)?;
    if stopped_early {
        child.finish_preview();
    } else {
        child.wait_checked("Could not read Git diff")?;
    }
    Ok(result)
}

/// Retain complete preview lines only. Feed the entire patch to the review
/// fingerprint, including bytes beyond the visible prefix.
fn read_diff_preview(
    mut reader: impl Read,
    path: &str,
    staged: bool,
    fingerprint: bool,
    limits: DiffLimits,
) -> AppResult<(WorkdirDiff, bool)> {
    let mut digest = fingerprint.then(|| fingerprint_hasher(path, staged));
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
            if lines >= 2 * limits.lines + 16 || preview.len() + part.len() > limits.bytes {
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
        if truncated && !fingerprint {
            break;
        }
    }
    let mut diff = file_diff_from_parsed(&parse_unified_diff(&preview, path), path, limits.lines);
    diff.truncated |= truncated;
    let stopped_early = truncated && !fingerprint;
    let fingerprint = digest
        .filter(|_| !diff.binary)
        .map(|digest| format!("{:x}", digest.finalize()));
    Ok((WorkdirDiff { diff, fingerprint }, stopped_early))
}

pub(super) fn git_diff_bytes(
    repo: &Repository,
    revisions: &[&str],
    staged: bool,
    options: DiffOptions,
    path: &str,
) -> AppResult<Vec<u8>> {
    run_git_stdout(
        repo.workdir(),
        &tracked_diff_args(revisions, staged, options, path),
    )
}

fn tracked_diff_args<'a>(
    revisions: &[&'a str],
    staged: bool,
    options: DiffOptions,
    path: &'a str,
) -> Vec<&'a str> {
    let mut args = diff_args(options);
    if staged {
        args.push("--cached");
    }
    args.extend_from_slice(revisions);
    args.push("--");
    args.push(path);
    args
}

fn diff_args(options: DiffOptions) -> Vec<&'static str> {
    patch_args("diff", options)
}

fn patch_args(command: &'static str, options: DiffOptions) -> Vec<&'static str> {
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
        if options.full_context {
            FULL_CONTEXT_GIT
        } else {
            "-U3"
        },
    ];
    match options.whitespace {
        DiffWhitespace::None => {}
        DiffWhitespace::Eol => args.push("--ignore-cr-at-eol"),
        DiffWhitespace::All => args.push("-w"),
    }
    args
}

pub(super) fn file_diff_from_parsed(
    parsed: &ParsedDiff,
    fallback: &str,
    max_lines: usize,
) -> FileDiff {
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
            line_endings: None,
        };
    }
    let mut lines = Vec::new();
    let mut truncated = false;
    for hunk in &parsed.hunks {
        if lines.len() >= max_lines {
            truncated = true;
            break;
        }
        lines.push(DiffLine {
            kind: "hunk".to_string(),
            content: hunk.header.clone(),
            old_lineno: None,
            new_lineno: None,
        });
        for line in &hunk.lines {
            if lines.len() >= max_lines {
                truncated = true;
                break;
            }
            let mut content = String::from_utf8_lossy(&line.content).into_owned();
            if content.ends_with('\n') {
                content.pop();
            }
            let kind = match line.origin {
                b'+' => "add",
                b'-' => "delete",
                _ => "context",
            };
            lines.push(DiffLine {
                kind: kind.to_string(),
                content,
                old_lineno: line.old_lineno,
                new_lineno: line.new_lineno,
            });
        }
        if truncated {
            break;
        }
    }
    let line_endings = detect_line_ending_change(
        lines
            .iter()
            .filter(|line| line.kind == "add" || line.kind == "delete")
            .map(|line| (line.kind == "add", line.content.as_str())),
    );
    FileDiff {
        path,
        old_path,
        binary: false,
        truncated,
        lines,
        line_endings,
    }
}

pub(super) fn parse_unified_diff(bytes: &[u8], fallback: &str) -> ParsedDiff {
    let text = String::from_utf8_lossy(bytes);
    let mut raw: Vec<&str> = text.split('\n').collect();
    if raw.last().is_some_and(|line| line.is_empty()) {
        raw.pop();
    }
    let crlf = raw.first().is_some_and(|line| line.ends_with('\r'));
    let lines: Vec<String> = raw
        .into_iter()
        .map(|line| {
            if crlf {
                line.strip_suffix('\r').unwrap_or(line).to_string()
            } else {
                line.to_string()
            }
        })
        .collect();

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

    for line in &lines {
        if line.starts_with("diff --git ") {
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
        if let Some(name) = line.strip_prefix("rename from ") {
            let name = unquote_git_path(name.trim());
            if name != parsed.path {
                parsed.old_path = Some(name);
            }
            continue;
        }
        if let Some(name) = line.strip_prefix("rename to ") {
            parsed.path = unquote_git_path(name.trim());
            continue;
        }
        if line.starts_with("Binary files ") || line.starts_with("GIT binary patch") {
            parsed.binary = true;
            parsed.hunks.clear();
            hunk = None;
            continue;
        }
        if line.starts_with("@@") {
            if let Some(done) = hunk.take() {
                parsed.hunks.push(done);
            }
            let Some((old_start, new_start)) = parse_hunk_header(line) else {
                continue;
            };
            old_no = old_start;
            new_no = new_start;
            hunk = Some(ParsedHunk {
                header: line.clone(),
                old_start,
                new_start,
                lines: Vec::new(),
            });
            continue;
        }
        if line.starts_with('\\') {
            if let Some(current) = hunk.as_mut() {
                if let Some(last) = current.lines.last_mut() {
                    if last.content.ends_with(b"\n") {
                        last.content.pop();
                    }
                }
            }
            continue;
        }
        let Some(current) = hunk.as_mut() else {
            continue;
        };
        let Some(origin) = line.as_bytes().first().copied() else {
            continue;
        };
        if !matches!(origin, b'+' | b'-' | b' ') {
            continue;
        }
        let mut content = line.as_bytes()[1..].to_vec();
        content.push(b'\n');
        if content.contains(&0) {
            parsed.binary = true;
            parsed.hunks.clear();
            hunk = None;
            continue;
        }
        let (old_lineno, new_lineno) = match origin {
            b' ' => {
                let pair = (Some(old_no), Some(new_no));
                old_no = old_no.saturating_add(1);
                new_no = new_no.saturating_add(1);
                pair
            }
            b'-' => {
                let pair = (Some(old_no), None);
                old_no = old_no.saturating_add(1);
                pair
            }
            _ => {
                let pair = (None, Some(new_no));
                new_no = new_no.saturating_add(1);
                pair
            }
        };
        current.lines.push(ParsedLine {
            origin,
            content,
            old_lineno,
            new_lineno,
        });
    }
    if let Some(done) = hunk.take() {
        if !parsed.binary {
            parsed.hunks.push(done);
        }
    }
    if parsed.binary {
        parsed.hunks.clear();
    }
    parsed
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

fn unquote_git_path(value: &str) -> String {
    let value = value.trim();
    if !value.starts_with('"') {
        return value.to_string();
    }
    let bytes = value.as_bytes();
    let mut out = Vec::new();
    let mut index = 1;
    while index < bytes.len() {
        if bytes[index] == b'"' {
            break;
        }
        if bytes[index] == b'\\' && index + 1 < bytes.len() {
            index += 1;
            match bytes[index] {
                b'\\' => out.push(b'\\'),
                b'"' => out.push(b'"'),
                b'n' => out.push(b'\n'),
                b't' => out.push(b'\t'),
                b'r' => out.push(b'\r'),
                digit @ b'0'..=b'7' => {
                    let mut value = u32::from(digit - b'0');
                    let mut taken = 1;
                    while taken < 3 && index + 1 < bytes.len() && bytes[index + 1].is_ascii_digit()
                    {
                        let next = bytes[index + 1];
                        if !matches!(next, b'0'..=b'7') {
                            break;
                        }
                        index += 1;
                        taken += 1;
                        value = (value << 3) + u32::from(next - b'0');
                    }
                    out.push(value as u8);
                }
                other => out.push(other),
            }
        } else {
            out.push(bytes[index]);
        }
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_hashes_the_full_patch_with_bounded_display_lines() {
        let mut patch = b"@@ -0,0 +1,400000 @@\n".to_vec();
        for _ in 0..400_000 {
            patch.extend_from_slice(b"+example setting is enabled\n");
        }
        let (preview, stopped) = super::read_diff_preview(
            patch.as_slice(),
            "example.txt",
            false,
            true,
            DiffLimits::default(),
        )
        .unwrap();
        assert!(!stopped);
        assert_eq!(preview.diff.lines.len(), super::MAX_DIFF_LINES);
        assert!(preview.diff.truncated);
        let mut reader = std::io::Cursor::new(&patch);
        let (history, stopped) = super::read_diff_preview(
            &mut reader,
            "example.txt",
            false,
            false,
            DiffLimits::default(),
        )
        .unwrap();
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
        let parsed = parse_unified_diff(raw.as_bytes(), "file.txt");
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

    /// A whole-file diff of a long file: one change near the top, one near the end.
    fn long_whole_file_patch(total: usize) -> Vec<u8> {
        let mut patch =
            format!("diff --git a/a.h b/a.h\n--- a/a.h\n+++ b/a.h\n@@ -1,{total} +1,{total} @@\n")
                .into_bytes();
        for index in 0..total {
            let mark = if index == 10 || index == total - 10 {
                "-"
            } else {
                " "
            };
            patch.extend_from_slice(format!("{mark}line {index}\n").as_bytes());
            if mark == "-" {
                patch.extend_from_slice(format!("+LINE {index}\n").as_bytes());
            }
        }
        patch
    }

    #[test]
    fn a_whole_file_diff_keeps_changes_past_the_normal_line_limit() {
        let patch = long_whole_file_patch(MAX_DIFF_LINES + 1200);
        let whole = DiffOptions {
            whitespace: DiffWhitespace::None,
            full_context: true,
        };
        let (preview, _) =
            super::read_diff_preview(patch.as_slice(), "a.h", false, false, whole.limits())
                .unwrap();
        assert!(!preview.diff.truncated);
        let added: Vec<&str> = preview
            .diff
            .lines
            .iter()
            .filter(|line| line.kind == "add")
            .map(|line| line.content.as_str())
            .collect();
        assert_eq!(
            added,
            ["LINE 10", &format!("LINE {}", MAX_DIFF_LINES + 1190)]
        );
        // The normal limit still applies to a diff of the changes alone.
        let (preview, _) = super::read_diff_preview(
            patch.as_slice(),
            "a.h",
            false,
            false,
            DiffOptions::default().limits(),
        )
        .unwrap();
        assert!(preview.diff.truncated);
    }

    #[test]
    fn unified_diff_marks_binary_files() {
        let raw = "\
diff --git a/icon.png b/icon.png
index 1111111..2222222 100644
Binary files a/icon.png and b/icon.png differ
";
        let parsed = parse_unified_diff(raw.as_bytes(), "icon.png");
        assert!(parsed.binary);
        assert!(parsed.hunks.is_empty());
    }

    fn changed(text: &str) -> Vec<(bool, &str)> {
        // `lines()` would drop the trailing carriage return these tests rely on.
        text.split('\n')
            .map(|line| (line.starts_with('+'), &line[1..]))
            .collect()
    }

    #[test]
    fn whole_file_line_ending_conversion_is_detected() {
        let cr = "\r";
        let removed: Vec<String> = (0..20).map(|n| format!("-line {n}{cr}")).collect();
        let mut added: Vec<String> = (0..20).map(|n| format!("+line {n}")).collect();
        added.extend((0..3).map(|n| format!("+new {n}")));
        let text = [removed, added].concat().join("\n");
        assert_eq!(
            detect_line_ending_change(changed(&text)),
            Some(LineEndingChange {
                from: LineEnding::Crlf,
                to: LineEnding::Lf
            })
        );
    }

    #[test]
    fn a_real_rewrite_or_matching_endings_is_not_a_line_ending_change() {
        let cr = "\r";
        let rewrite = format!("-one{cr}\n-two{cr}\n+uno\n+dos");
        assert_eq!(detect_line_ending_change(changed(&rewrite)), None);
        let same = format!("-one{cr}\n-two{cr}\n+two{cr}\n+one{cr}");
        assert_eq!(detect_line_ending_change(changed(&same)), None);
        assert_eq!(detect_line_ending_change(changed("+only added")), None);
    }

    #[test]
    fn whitespace_modes_pick_the_git_flag() {
        assert!(!patch_args("diff", DiffOptions::default()).contains(&"-w"));
        assert!(
            patch_args("diff", DiffOptions::with_whitespace(DiffWhitespace::All)).contains(&"-w")
        );
        let eol = patch_args("diff", DiffOptions::with_whitespace(DiffWhitespace::Eol));
        assert!(eol.contains(&"--ignore-cr-at-eol") && !eol.contains(&"-w"));
    }

    #[test]
    fn full_context_asks_git_for_the_whole_file() {
        let normal = patch_args("diff", DiffOptions::default());
        assert!(normal.contains(&"-U3") && !normal.contains(&"-U1000000"));
        let full = patch_args(
            "diff",
            DiffOptions {
                full_context: true,
                ..DiffOptions::default()
            },
        );
        assert!(full.contains(&"-U1000000") && !full.contains(&"-U3"));
    }

    #[test]
    fn git_diff_reports_a_line_ending_change() {
        let cr = "\r";
        let raw = format!(
            "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n-one{cr}\n-two{cr}\n+one\n+two\n"
        );
        let diff = file_diff_from_parsed(
            &parse_unified_diff(raw.as_bytes(), "a.txt"),
            "a.txt",
            DiffLimits::default().lines,
        );
        assert_eq!(
            diff.line_endings,
            Some(LineEndingChange {
                from: LineEnding::Crlf,
                to: LineEnding::Lf
            })
        );
    }
}
