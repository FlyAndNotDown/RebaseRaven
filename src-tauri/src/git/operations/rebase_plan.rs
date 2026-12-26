//! Read the same replay sequence for the preview and the final validation.
use super::*;

const FAILURE: &str = "Could not read the rebase plan";

pub(super) fn read(
    repo: &Repository,
    onto: &str,
    processes: &ReadProcesses,
) -> AppResult<Vec<RebaseCommit>> {
    processes.active()?;
    let root = workdir(repo)?;
    let mut child = spawn_git_stdout(
        root,
        &[
            "-c",
            "log.showSignature=false",
            "-c",
            "i18n.logOutputEncoding=utf-8",
            "log",
            "--reverse",
            "--topo-order",
            "--cherry-mark",
            "--right-only",
            "--no-merges",
            "--no-patch",
            "--no-notes",
            "--no-decorate",
            "-z",
            "--format=%m%x00%H%x00%s%x00%B",
            &format!("{onto}...HEAD"),
            "--",
        ],
    )?;
    let reader = BufReader::new(child.stdout.take().expect("piped Git output"));
    let child = processes.track(child)?;
    let (mut commits, equivalent) = parse(reader, processes)?;
    processes.wait_checked(&child, FAILURE)?;

    // Git skips patches already upstream but keeps commits that started empty.
    // diff-tree returns at most one full id per candidate, with a line ending.
    if !equivalent.is_empty() {
        let output = processes
            .read_with_input(
                root,
                &[
                    "diff-tree",
                    "--stdin",
                    "--root",
                    "--no-renames",
                    "--no-patch",
                    "--format=%H",
                ],
                &equivalent,
                (equivalent.len() as u64).saturating_mul(2),
                FAILURE,
            )?
            .ok_or_else(|| AppError::msg(FAILURE))?;
        let output = std::str::from_utf8(&output).map_err(|_| AppError::msg(FAILURE))?;
        let skip: HashSet<_> = output.lines().collect();
        if skip.iter().any(|id| !is_full_oid(id)) {
            return Err(AppError::msg(FAILURE));
        }
        commits.retain(|commit| !skip.contains(commit.id.as_str()));
    }
    processes.active()?;
    Ok(commits)
}

fn parse(
    mut reader: impl BufRead,
    processes: &ReadProcesses,
) -> AppResult<(Vec<RebaseCommit>, Vec<u8>)> {
    let mut field = Vec::new();
    let mut commits = Vec::new();
    let mut equivalent = Vec::new();
    loop {
        processes.active()?;
        if !read_git_field(&mut reader, &mut field)? {
            break;
        }
        let upstream = field == b"=";
        if !read_git_field(&mut reader, &mut field)? {
            return Err(AppError::msg(FAILURE));
        }
        let id = std::str::from_utf8(&field)
            .ok()
            .filter(|id| is_full_oid(id))
            .ok_or_else(|| AppError::msg(FAILURE))?
            .to_owned();
        if upstream {
            equivalent.extend_from_slice(id.as_bytes());
            equivalent.push(b'\n');
        }
        let mut text = || {
            if !read_git_field(&mut reader, &mut field)? {
                return Err(AppError::msg(FAILURE));
            }
            Ok(String::from_utf8_lossy(&field).trim().to_owned())
        };
        commits.push(RebaseCommit {
            short_id: short_id(&id),
            id,
            summary: text()?,
            message: text()?,
        });
    }
    Ok((commits, equivalent))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_fields_across_chunks_and_keeps_equivalent_candidates_separate() {
        let first = "a".repeat(40);
        let second = "b".repeat(64);
        let mut bytes =
            format!(">\0{first}\0\0\0=\0{second}\0Subject\0Subject\n\nBody").into_bytes();
        bytes.extend_from_slice(b"\xff\n\0");
        let (commits, equivalent) = parse(
            BufReader::with_capacity(3, bytes.as_slice()),
            &ReadProcesses::default(),
        )
        .unwrap();
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].id, first);
        assert_eq!(commits[0].message, "");
        assert_eq!(commits[1].short_id, "bbbbbbb");
        assert_eq!(commits[1].summary, "Subject");
        assert_eq!(commits[1].message, "Subject\n\nBody\u{fffd}");
        assert_eq!(equivalent, format!("{second}\n").as_bytes());
    }

    #[test]
    fn rejects_truncation_at_every_position_without_returning_a_partial_plan() {
        let record = format!(">\0{}\0summary\0message\0", "a".repeat(40));
        for end in 1..record.len() {
            let input = format!("{record}{}", &record[..end]);
            assert!(
                parse(input.as_bytes(), &ReadProcesses::default()).is_err(),
                "{end}"
            );
        }
        assert!(parse(&b"=\0short\0subject\0body\0"[..], &ReadProcesses::default()).is_err());
    }

    #[test]
    fn cancellation_takes_precedence_over_an_empty_result() {
        let processes = ReadProcesses::default();
        processes.close();
        assert!(parse(&b""[..], &processes).unwrap_err().is_cancelled());
    }
}
