use super::*;

/// One changed line picked in the diff: an added line by its new number, a
/// removed line by its old number.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineRef {
    pub old: Option<u32>,
    pub new: Option<u32>,
}

fn quote_patch_path(path: &str) -> Vec<u8> {
    let mut out = vec![b'"'];
    for byte in path.bytes() {
        match byte {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\t' => out.extend_from_slice(b"\\t"),
            _ => out.push(byte),
        }
    }
    out.push(b'"');
    out
}

fn patch_header(rel: &str, new_mode: Option<&[u8]>) -> Vec<u8> {
    let a = quote_patch_path(&format!("a/{rel}"));
    let b = quote_patch_path(&format!("b/{rel}"));
    let mut out = Vec::new();
    out.extend_from_slice(b"diff --git ");
    out.extend_from_slice(&a);
    out.push(b' ');
    out.extend_from_slice(&b);
    if let Some(mode) = new_mode {
        out.extend_from_slice(b"\nnew file mode ");
        out.extend_from_slice(mode);
        out.extend_from_slice(b"\n--- /dev/null");
    } else {
        out.extend_from_slice(b"\n--- ");
        out.extend_from_slice(&a);
    }
    out.extend_from_slice(b"\n+++ ");
    out.extend_from_slice(&b);
    out.push(b'\n');
    out
}

fn stale_selection() -> AppError {
    AppError::msg("The selected lines are no longer changes in this file. Refresh and try again.")
}

struct LineSelection {
    removed: std::iter::Peekable<std::vec::IntoIter<u32>>,
    added: std::iter::Peekable<std::vec::IntoIter<u32>>,
}

impl LineSelection {
    fn new(lines: &[LineRef]) -> AppResult<Self> {
        let (mut removed, mut added) = (Vec::new(), Vec::new());
        for line in lines {
            match (line.old, line.new) {
                (Some(number), None) => removed.push(number),
                (None, Some(number)) => added.push(number),
                _ => return Err(stale_selection()),
            }
        }
        for numbers in [&mut removed, &mut added] {
            numbers.sort_unstable();
            numbers.dedup();
        }
        Ok(Self {
            removed: removed.into_iter().peekable(),
            added: added.into_iter().peekable(),
        })
    }

    fn remaining(&self) -> usize {
        self.removed.len() + self.added.len()
    }

    fn may_overlap(&mut self, hunk: &ParsedHunk) -> bool {
        // A hunk cannot span more line numbers on either side than it has lines.
        let in_reach = |next: Option<&u32>, start: u32| {
            next.is_some_and(|n| (n.saturating_sub(start) as usize) < hunk.lines.len())
        };
        in_reach(self.removed.peek(), hunk.old_start) || in_reach(self.added.peek(), hunk.new_start)
    }

    fn mark(&mut self, line: &ParsedLine, reverse: bool) -> Option<u8> {
        match line.origin {
            b'+' if line
                .new_lineno
                .is_some_and(|n| self.added.next_if_eq(&n).is_some()) =>
            {
                Some(b'+')
            }
            b'-' if line
                .old_lineno
                .is_some_and(|n| self.removed.next_if_eq(&n).is_some()) =>
            {
                Some(b'-')
            }
            b' ' => Some(b' '),
            b'-' if !reverse => Some(b' '),
            b'+' if reverse => Some(b' '),
            _ => None,
        }
    }
}

/// Builds a patch holding only the selected lines of `diff`.
///
/// Applied forwards, an unselected removal stays as context and an unselected
/// addition is left out. A `reverse` patch is meant for `git apply --reverse`,
/// so the roles swap: unselected additions stay as context and unselected
/// removals are left out. Either way the preimage matches the file exactly.
pub(super) fn selected_patch(
    diff: &ParsedDiff,
    rel: &str,
    lines: &[LineRef],
    reverse: bool,
    new_mode: Option<&[u8]>,
) -> AppResult<Vec<u8>> {
    if diff.binary {
        return Err(AppError::msg("Binary files cannot be applied line by line"));
    }
    if diff.hunks.is_empty() {
        return Err(AppError::msg("This file has no changes to apply"));
    }
    let mut selection = LineSelection::new(lines)?;
    let mut out = patch_header(rel, new_mode);
    let mut offset: i64 = 0;
    let mut body = Vec::new();
    for hunk in &diff.hunks {
        let remaining = selection.remaining();
        if remaining == 0 {
            break;
        }
        if !selection.may_overlap(hunk) {
            continue;
        }
        body.clear();
        let (mut old_count, mut new_count) = (0i64, 0i64);
        for line in &hunk.lines {
            let Some(mark) = selection.mark(line, reverse) else {
                continue;
            };
            if mark != b'+' {
                old_count += 1;
            }
            if mark != b'-' {
                new_count += 1;
            }
            body.push(mark);
            let content = line.content.as_ref();
            body.extend_from_slice(content);
            if !content.ends_with(b"\n") {
                body.extend_from_slice(b"\n\\ No newline at end of file\n");
            }
        }
        if selection.remaining() == remaining {
            continue;
        }
        let (old_start, new_start) = if reverse {
            let new_start = i64::from(hunk.new_start);
            let mut old_start = new_start - offset;
            if new_count == 0 {
                old_start += 1;
            }
            if old_count == 0 {
                old_start -= 1;
            }
            (old_start.max(0), new_start)
        } else {
            let old_start = i64::from(hunk.old_start);
            let mut new_start = old_start + offset;
            if old_count == 0 {
                new_start += 1;
            }
            if new_count == 0 {
                new_start -= 1;
            }
            (old_start, new_start.max(0))
        };
        out.extend_from_slice(
            format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@\n").as_bytes(),
        );
        out.extend_from_slice(&body);
        offset += new_count - old_count;
    }
    if lines.is_empty() || selection.remaining() != 0 {
        return Err(stale_selection());
    }
    Ok(out)
}

fn reviewed_patch(
    bytes: &[u8],
    rel: &str,
    staged: bool,
    lines: &[LineRef],
    reverse: bool,
    expected: &str,
    new_file: bool,
) -> AppResult<Vec<u8>> {
    if diff_fingerprint(rel, staged, bytes) != expected {
        return Err(AppError::msg(
            "The file changed since this diff was displayed. Refresh and select the lines again.",
        ));
    }
    let mode = if new_file {
        let mode = bytes
            .split(|byte| *byte == b'\n')
            .take_while(|line| !line.starts_with(b"@@"))
            .find_map(|line| line.strip_prefix(b"new file mode "));
        match mode {
            Some(mode @ (b"100644" | b"100755" | b"120000")) => Some(mode),
            _ => return Err(AppError::msg("This file cannot be staged line by line")),
        }
    } else {
        None
    };
    selected_patch(&parse_unified_diff(bytes, rel)?, rel, lines, reverse, mode)
}

/// Stages, unstages, or discards only the selected lines of one file.
/// `staged` says which diff the lines came from: HEAD to index, or index to
/// working tree.
pub fn apply_lines(
    repo: &mut Repository,
    path: &str,
    staged: bool,
    action: &str,
    lines: &[LineRef],
    fingerprint: &str,
) -> AppResult<StatusSnapshot> {
    let rel = safe_repo_path(path)?;
    if rel.is_empty() {
        return Err(AppError::msg("A file is required"));
    }
    if lines.is_empty() {
        return Err(AppError::msg("Select at least one changed line"));
    }
    let (reverse, cached) = match (action, staged) {
        ("stage", false) => (false, true),
        ("unstage", true) => (true, true),
        ("discard", false) => (true, false),
        _ => return Err(AppError::msg("That action does not apply to this diff")),
    };
    let root = workdir_owned(repo)?;
    let processes = ReadProcesses::default();
    let new_file = action == "stage" && is_untracked(repo, &rel, &processes)?;
    let bytes = if new_file {
        untracked_diff_bytes(repo, &rel, false, &processes)?.0
    } else {
        git_diff_bytes(repo, &[], staged, false, &rel)?
    };
    let patch = reviewed_patch(&bytes, &rel, staged, lines, reverse, fingerprint, new_file)?;
    let mut args = vec!["apply", "--recount", "--whitespace=nowarn"];
    if cached {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    run_git_input(&root, &args, &patch)?;
    status_snapshot(repo)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn added(number: u32) -> LineRef {
        LineRef {
            old: None,
            new: Some(number),
        }
    }

    #[test]
    fn rejects_partial_matches_and_normalizes_repeated_selections() {
        let bytes = b"@@ -1 +1 @@\n-old\n+new\n@@ -8 +8 @@\n-before\n+after\n";
        let diff = parse_unified_diff(bytes, "file").unwrap();
        for reverse in [false, true] {
            let selected = |lines: &[LineRef]| selected_patch(&diff, "file", lines, reverse, None);
            let expected = selected(&[added(1), added(8)]).unwrap();
            assert_eq!(selected(&[added(8), added(1), added(8)]).unwrap(), expected);
            assert!(selected(&[added(1), added(9)]).is_err());
            assert!(selected(&[
                added(1),
                LineRef {
                    old: Some(7),
                    new: None
                }
            ])
            .is_err());
            assert!(selected(&[
                added(1),
                LineRef {
                    old: None,
                    new: None
                }
            ])
            .is_err());
        }
    }

    #[test]
    #[ignore = "measures sparse and dense line selections in a large diff"]
    fn bench_selected_patch() {
        use std::fmt::Write;
        let mut source = String::new();
        let mut all = Vec::new();
        for index in 0..10_000 {
            let start = 1 + index * 12;
            writeln!(source, "@@ -{start},7 +{start},7 @@").unwrap();
            source.push_str(" a\n b\n c\n-old\n+new\n d\n e\n f\n");
            all.push(added(start + 3));
        }
        let diff = parse_unified_diff(source.as_bytes(), "file").unwrap();
        assert_eq!(diff.hunks.len(), 10_000);
        for selection in [&all[9_999..], all.as_slice()] {
            let start = std::time::Instant::now();
            let patch = selected_patch(&diff, "file", selection, false, None).unwrap();
            eprintln!(
                "Selected {} additions in {:?}",
                selection.len(),
                start.elapsed()
            );
            assert_eq!(
                patch.windows(5).filter(|line| *line == b"+new\n").count(),
                selection.len()
            );
        }
    }

    #[test]
    fn builds_a_new_executable_from_only_the_reviewed_lines() {
        let bytes = b"new file mode 100755\n@@ -0,0 +1,3 @@\n+unselected\n+chosen\n+later\n";
        let version = diff_fingerprint("script", false, bytes);
        let line = [LineRef {
            old: None,
            new: Some(2),
        }];
        let patch = reviewed_patch(bytes, "script", false, &line, false, &version, true).unwrap();
        assert_eq!(patch, b"diff --git \"a/script\" \"b/script\"\nnew file mode 100755\n--- /dev/null\n+++ \"b/script\"\n@@ -0,0 +1,1 @@\n+chosen\n");
    }

    #[test]
    fn rejects_replaced_content_even_at_the_same_line_number() {
        let original = b"@@ -1 +1 @@\n-before\n+reviewed\n";
        let replaced = b"@@ -1 +1 @@\n-before\n+later edit\n";
        let line = [LineRef {
            old: None,
            new: Some(1),
        }];
        for (staged, reverse) in [(false, false), (true, true), (false, true)] {
            let version = diff_fingerprint("file", staged, original);
            assert!(
                reviewed_patch(original, "file", staged, &line, reverse, &version, false).is_ok()
            );
            assert!(
                reviewed_patch(replaced, "file", staged, &line, reverse, &version, false).is_err()
            );
        }
    }
}
