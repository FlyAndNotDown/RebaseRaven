//! Changelist, directory and file history for the active workspace.
use super::*;

struct SubmittedQuery {
    env: P4Env,
    user: Option<String>,
    client: Option<String>,
}

impl SubmittedQuery {
    fn new(connection: &P4Connection, user: &str, client: &str) -> AppResult<Self> {
        Ok(Self {
            env: env_for(connection),
            user: optional_name(user)?,
            client: optional_name(client)?,
        })
    }

    fn args(&self, limit: usize) -> Vec<String> {
        let mut args = vec![
            "-ztag".into(),
            "changes".into(),
            "-s".into(),
            "submitted".into(),
            "-m".into(),
            limit.to_string(),
            "-L".into(),
        ];
        for (flag, value) in [("-u", &self.user), ("-c", &self.client)] {
            if let Some(value) = value {
                args.extend([flag.into(), value.clone()]);
            }
        }
        args
    }

    fn page(&self, limit: usize, before: Option<i64>) -> AppResult<P4ChangePage> {
        let limit = limit.clamp(1, 200);
        if before.is_some_and(|number| number <= 1) {
            return Ok(change_page("", limit));
        }
        // Query the index directly. Adding a depot path can hide this client's
        // own submissions when a stream view does not include their files.
        let mut args = self.args(limit);
        push_history_range(&mut args, before);
        let stdout = run_owned(&self.env, &args, None)?;
        Ok(change_page(&stdout, limit))
    }

    fn exact(&self, id: i64) -> AppResult<Option<P4Changelist>> {
        let mut args = self.args(1);
        args.push(format!("@{id},{id}"));
        let stdout = run_owned(&self.env, &args, None)?;
        let id = id.to_string();
        let result = ztag_records(&stdout)
            .find(|record| record.get("change") == Some(&id))
            .map(|record| change_from_record(&record, Vec::new(), false));
        Ok(result)
    }
}

fn change_page(stdout: &str, limit: usize) -> P4ChangePage {
    let mut changes = Vec::new();
    let mut scanned_through = None;
    for record in ztag_records(stdout) {
        let Some(number) = record
            .get("change")
            .and_then(|id| id.parse::<i64>().ok())
            .filter(|id| *id > 0)
        else {
            continue;
        };
        scanned_through = Some(number);
        changes.push(change_from_record(&record, Vec::new(), false));
    }
    let has_more = changes.len() >= limit && scanned_through.is_some_and(|id| id > 1);
    P4ChangePage {
        changes,
        has_more,
        scanned_through,
    }
}

fn directory_history_spec(connection: &P4Connection, path: &str) -> AppResult<String> {
    if path == "//" {
        return Ok("//...".into());
    }
    let path = workspace_cli_path(&connection.root, path);
    if path.starts_with("//") {
        if !valid_depot_path(&path)
            || path.contains("...")
            || path.split('/').any(|part| matches!(part, "." | ".."))
        {
            return Err(AppError::msg("Choose one depot directory."));
        }
    } else {
        workspace_directory(Path::new(&connection.root), &path)?;
    }
    revision_file_spec(&connection.root, &path, true, "")
}

fn path_history_with(
    connection: &P4Connection,
    path: &str,
    request: &P4HistoryRequest,
    mut run: impl FnMut(&P4Env, &[String]) -> AppResult<String>,
) -> AppResult<P4ChangePage> {
    let scope = directory_history_spec(connection, path)?;
    let submitted = SubmittedQuery::new(connection, &request.user, &request.client)?;
    let mut load = |limit: usize, before: Option<i64>| {
        if before.is_some_and(|number| number <= 1) {
            return Ok(change_page("", limit));
        }
        let mut args = submitted.args(limit);
        args.push(match before {
            Some(number) => format!("{scope}@1,@{}", number - 1),
            None => scope.clone(),
        });
        let output = match run(&submitted.env, &args) {
            Err(error) if error.to_string().to_lowercase().contains("no such file") => {
                String::new()
            }
            other => other?,
        };
        Ok(change_page(&output, limit))
    };
    if request.query.trim().is_empty() {
        return load(request.limit.clamp(1, 200), request.before);
    }
    scan_submitted(
        &request.query,
        request.before,
        request.limit,
        request.scan_limit,
        Vec::new(),
        load,
    )
}

pub fn submitted(
    connection: &P4Connection,
    path: Option<&str>,
    request: &P4HistoryRequest,
) -> AppResult<P4ChangePage> {
    if let Some(path) = path {
        return path_history_with(connection, path, request, |env, args| {
            run_owned(env, args, None)
        });
    }
    let submitted = SubmittedQuery::new(connection, &request.user, &request.client)?;
    let query = request.query.trim();
    if query.is_empty() {
        return submitted.page(request.limit, request.before);
    }
    let mut matches = Vec::new();
    if request.before.is_none() {
        if let Some(id) = query
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0 && id.to_string() == query)
        {
            matches.extend(submitted.exact(id)?);
        }
    }
    scan_submitted(
        query,
        request.before,
        request.limit,
        request.scan_limit,
        matches,
        |limit, cursor| submitted.page(limit, cursor),
    )
}

fn scan_submitted(
    query: &str,
    before: Option<i64>,
    match_limit: usize,
    scan_limit: usize,
    mut matches: Vec<P4Changelist>,
    mut load: impl FnMut(usize, Option<i64>) -> AppResult<P4ChangePage>,
) -> AppResult<P4ChangePage> {
    let needle = query.trim().to_lowercase();
    let match_limit = match_limit.clamp(1, 100);
    let scan_limit = scan_limit.clamp(1, 2_000);
    let mut cursor = before;
    let mut scanned = 0usize;
    let mut has_more = false;
    'pages: while matches.len() < match_limit && cursor.is_none_or(|id| id > 1) {
        let start = cursor;
        let batch = load((scan_limit - scanned).min(80), cursor)?;
        let count = batch.changes.len();
        for (index, change) in batch.changes.into_iter().enumerate() {
            let Ok(number) = change.id.parse::<i64>() else {
                continue;
            };
            if number <= 0 || start.is_some_and(|id| number >= id) {
                continue;
            }
            cursor = Some(number);
            scanned += 1;
            if change_matches(&change, &needle) && !matches.iter().any(|item| item.id == change.id)
            {
                matches.push(change);
            }
            if matches.len() >= match_limit || scanned >= scan_limit {
                has_more = number > 1 && (index + 1 < count || batch.has_more);
                break 'pages;
            }
        }
        if !batch.has_more || cursor == start {
            break;
        }
    }
    Ok(P4ChangePage {
        changes: matches,
        has_more,
        scanned_through: cursor,
    })
}

fn change_matches(change: &P4Changelist, needle: &str) -> bool {
    change.id.contains(needle)
        || change.user.to_lowercase().contains(needle)
        || change.description.to_lowercase().contains(needle)
}

pub fn describe(connection: &P4Connection, change_id: &str) -> AppResult<P4Describe> {
    let id = require_numbered(change_id)?;
    let env = env_for(connection);
    // File names only. A full `describe -du` pulls every diff in the changelist
    // before the list can paint, which stalls large submits. Each file's diff
    // is loaded on its own when that file is selected.
    let meta = run_ok(&env, &["-ztag", "describe", "-s", &id], None)?;
    let record = ztag_records(&meta).next().unwrap_or_default();
    let files = files_from_groups(connection, &indexed_groups(&record), false);
    Ok(P4Describe {
        change: change_from_record(&record, files, false),
        diffs: Vec::new(),
    })
}

pub fn revision_diff(
    connection: &P4Connection,
    path: &str,
    rev: &str,
    ignore_whitespace: bool,
) -> AppResult<FileDiff> {
    use crate::p4::history::{
        compare_files, exact_depot, mapped_local, revision_number, P4CompareRequest, P4Comparison,
        P4FileVersion,
    };
    let number = revision_number(rev)?;
    if number == 0 {
        return Err(AppError::msg(
            "Enter a positive revision or changelist number.",
        ));
    }
    let depot = if path.starts_with("//") {
        exact_depot(path)?;
        path.to_string()
    } else {
        mapped_local(connection, path)?.0
    };
    let request = P4CompareRequest {
        path: path.to_string(),
        base: P4FileVersion::Revision {
            depot_path: depot.clone(),
            revision: (number - 1).to_string(),
        },
        head: P4FileVersion::Revision {
            depot_path: depot,
            revision: number.to_string(),
        },
    };
    match compare_files(connection, &request, ignore_whitespace)? {
        P4Comparison::Diff { diff } => Ok(diff),
        P4Comparison::Text { .. } => {
            Err(AppError::msg("The selected file revision is unavailable."))
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct P4HistoryCursor {
    pub depot_path: String,
    pub before_revision: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P4RevisionPage {
    pub revisions: Vec<P4Revision>,
    pub next: Option<P4HistoryCursor>,
}

pub fn filelog(
    connection: &P4Connection,
    path: &str,
    cursor: Option<&P4HistoryCursor>,
) -> AppResult<P4RevisionPage> {
    let env = env_for(connection);
    let spec = if let Some(cursor) = cursor {
        if !cursor.depot_path.starts_with("//")
            || !valid_depot_path(&cursor.depot_path)
            || cursor.depot_path.contains(['*', '#', '@'])
            || cursor.depot_path.contains("...")
        {
            return Err(AppError::msg(
                "Choose one depot file without wildcards or revision suffixes.",
            ));
        }
        if cursor.before_revision <= 1 {
            return Ok(P4RevisionPage {
                revisions: Vec::new(),
                next: None,
            });
        }
        format!("{}#1,#{}", cursor.depot_path, cursor.before_revision - 1)
    } else {
        workspace_file_spec(&connection.root, path)
    };
    if spec.contains("...") || spec.contains('*') {
        return Err(AppError::msg(
            "Choose one depot file without wildcards or revision suffixes.",
        ));
    }
    let stdout = run_ok(
        &env,
        &["-ztag", "filelog", "-m", "51", "-l", "-t", &spec],
        None,
    )?;
    Ok(revision_page(&stdout))
}

fn revision_page(stdout: &str) -> P4RevisionPage {
    let mut revisions = Vec::new();
    for record in ztag_records(stdout) {
        let depot_path = field(&record, "depotFile");
        if depot_path.is_empty() {
            continue;
        }
        for group in indexed_groups(&record) {
            let rev = group.field("rev").to_owned();
            if rev
                .parse::<u64>()
                .ok()
                .filter(|number| *number > 0)
                .is_none()
            {
                continue;
            }
            revisions.push(P4Revision {
                depot_path: depot_path.clone(),
                rev,
                change: group.field("change").to_owned(),
                action: group.field("action").to_owned(),
                user: group.field("user").to_owned(),
                time: group.field("time").parse().unwrap_or(0),
                description: clean_description(group.field("desc")),
            });
            if revisions.len() == 51 {
                break;
            }
        }
        if revisions.len() == 51 {
            break;
        }
    }
    let next = revisions.get(50).and_then(|revision| {
        Some(P4HistoryCursor {
            depot_path: revision.depot_path.clone(),
            before_revision: revision.rev.parse::<u64>().ok()?.checked_add(1)?,
        })
    });
    revisions.truncate(50);
    P4RevisionPage { revisions, next }
}

fn push_history_range(args: &mut Vec<String>, before: Option<i64>) {
    if let Some(change) = before.filter(|change| *change > 1) {
        args.push(format!("@1,@{}", change - 1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::p4::workspace::tests::mutation_connection;

    #[test]
    fn submitted_queries_share_validated_filters_across_page_sizes() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let filtered = SubmittedQuery::new(&connection, " alice ", " workspace ").unwrap();
        for size in [1, 80] {
            assert_eq!(
                filtered.args(size),
                [
                    "-ztag",
                    "changes",
                    "-s",
                    "submitted",
                    "-m",
                    &size.to_string(),
                    "-L",
                    "-u",
                    "alice",
                    "-c",
                    "workspace",
                ]
            );
        }
        let unfiltered = SubmittedQuery::new(&connection, "", " ").unwrap();
        assert_eq!(
            unfiltered.args(50),
            ["-ztag", "changes", "-s", "submitted", "-m", "50", "-L"]
        );
        assert!(SubmittedQuery::new(&connection, "invalid user", "").is_err());
        assert!(SubmittedQuery::new(&connection, "", "invalid/client").is_err());
    }

    #[test]
    fn submitted_history_stops_at_the_first_changelist() {
        let page = change_page("... change 2\n... change 1\n", 2);
        assert_eq!(page.scanned_through, Some(1));
        assert!(!page.has_more);
        let page = scan_submitted("text", Some(1), 20, 200, Vec::new(), |_, _| {
            panic!("no older changelist can exist")
        })
        .unwrap();
        assert!(page.changes.is_empty());
        assert!(!page.has_more);
    }

    #[test]
    fn submitted_history_ignores_records_without_a_usable_change_number() {
        let page = change_page(
            "... change 30\n... change 0\n... change missing\n... change -7\n",
            2,
        );
        assert_eq!(page.changes.len(), 1);
        assert_eq!(page.changes[0].id, "30");
        assert_eq!(page.scanned_through, Some(30));
        assert!(!page.has_more);
    }

    #[test]
    fn exact_submitted_match_does_not_advance_the_history_cursor_or_repeat() {
        let exact = change_page("... change 42\n", 1).changes;
        let page = scan_submitted("42", None, 2, 80, exact, |_, before| {
            assert_eq!(before, None);
            Ok(change_page(
                "... change 43\n... change 42\n... change 41\n... desc Fix 42\n... change 40\n",
                80,
            ))
        })
        .unwrap();
        assert_eq!(
            page.changes
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            ["42", "41"]
        );
        assert_eq!(page.scanned_through, Some(41));
        assert!(page.has_more);
    }

    #[test]
    fn submitted_search_does_not_request_more_than_the_remaining_scan_budget() {
        let mut loads = Vec::new();
        let page = scan_submitted("missing", None, 40, 83, Vec::new(), |limit, before| {
            loads.push((limit, before));
            let end = before.unwrap_or(200);
            let text = (1..=limit as i64)
                .map(|offset| format!("... change {}\n", end - offset))
                .collect::<String>();
            Ok(change_page(&text, limit))
        })
        .unwrap();
        assert_eq!(page.scanned_through, Some(117));
        assert!(page.has_more);
        assert_eq!(loads, [(80, None), (3, Some(120))]);
    }

    #[test]
    fn submitted_search_stops_when_the_server_repeats_the_same_page() {
        let mut loads = 0;
        let page = scan_submitted("fix", None, 40, 500, Vec::new(), |_, _| {
            loads += 1;
            Ok(change_page(
                "... change 50\n... desc Fix\n... change 49\n... desc Fix\n",
                2,
            ))
        })
        .unwrap();
        assert_eq!(page.changes.len(), 2);
        assert_eq!(loads, 2);
        assert!(!page.has_more);
        assert_eq!(page.scanned_through, Some(49));
    }

    #[test]
    fn submitted_history_never_falls_back_from_an_invalid_directory_to_global_history() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        for query in ["", "42"] {
            let request = P4HistoryRequest {
                user: String::new(),
                client: String::new(),
                query: query.into(),
                before: Some(1),
                limit: 50,
                scan_limit: 500,
            };
            let page = super::submitted(&connection, None, &request).unwrap();
            assert!(page.changes.is_empty());
            assert!(!page.has_more);
            assert!(super::submitted(&connection, Some("//depot/../other"), &request).is_err());
        }
    }

    #[test]
    fn directory_history_scopes_pages_and_search_to_the_selected_subtree() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let request = P4HistoryRequest {
            user: "alice".into(),
            client: "work".into(),
            query: "42".into(),
            before: Some(100),
            limit: 50,
            scan_limit: 100,
        };
        let page = path_history_with(&connection,"//depot/project/docs",&request, |_: &P4Env,args:&[String]| {
            assert_eq!(args.last().unwrap(),"//depot/project/docs/...@1,@99");
            assert!(args.windows(2).any(|pair| pair == ["-u","alice"]));
            assert!(args.windows(2).any(|pair| pair == ["-c","work"]));
            Ok("... change 52\n... desc Other change\n\n... change 42\n... desc Matching change\n".into())
        }).unwrap();
        assert_eq!(page.changes.len(), 1);
        assert_eq!(page.changes[0].id, "42");
        assert_eq!(page.scanned_through, Some(42));
    }

    #[test]
    fn depot_root_history_keeps_all_depots_in_scope_and_paginates_normally() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        for (before, expected) in [(None, "//..."), (Some(100), "//...@1,@99")] {
            let request = P4HistoryRequest {
                user: String::new(),
                client: String::new(),
                query: String::new(),
                before,
                limit: 50,
                scan_limit: 500,
            };
            let page = path_history_with(&connection, "//", &request, |_, args| {
                assert_eq!(args.last().unwrap(), expected);
                assert!(args.windows(2).any(|pair| pair == ["-m", "50"]));
                Ok("... change 42\n... desc Update shared files\n".into())
            })
            .unwrap();
            assert_eq!(page.changes[0].id, "42");
        }
    }

    #[test]
    fn directory_history_escapes_local_folders_and_rejects_paths_outside_the_workspace() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let directory = root.path().join("notes #1@review");
        fs::create_dir(&directory).unwrap();
        let scope = directory_history_spec(&connection, &directory.to_string_lossy()).unwrap();
        assert!(scope
            .replace('\\', "/")
            .ends_with("notes %231%40review/..."));
        assert!(directory_history_spec(&connection, "../outside").is_err());
        assert!(directory_history_spec(&connection, "//depot/project/../other").is_err());
        assert!(directory_history_spec(&connection, "//depot/project/...").is_err());
    }

    #[test]
    fn directory_history_finishes_paging_at_the_first_changelist() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let request = P4HistoryRequest {
            user: String::new(),
            client: String::new(),
            query: String::new(),
            before: Some(1),
            limit: 50,
            scan_limit: 500,
        };
        let page = path_history_with(&connection, "//depot/project", &request, |_, _| {
            panic!("No command should run after the oldest changelist")
        })
        .unwrap();
        assert!(page.changes.is_empty());
        assert!(!page.has_more);
    }

    #[test]
    fn file_history_pages_across_renames_using_the_first_unseen_revision() {
        let mut text = "... depotFile //depot/new.txt\n".to_string();
        for index in 0..50 {
            text.push_str(&format!(
                "... rev{index} {}\n... change{index} {}\n",
                50 - index,
                100 - index
            ));
        }
        text.push_str("\n... depotFile //depot/old.txt\n... rev0 73\n... change0 49\n");
        let page = super::revision_page(&text);
        assert_eq!(page.revisions.len(), 50);
        let next = page.next.unwrap();
        assert_eq!(next.depot_path, "//depot/old.txt");
        assert_eq!(next.before_revision, 74);
        assert_eq!(page.revisions[49].rev, "1");
    }

    #[test]
    fn final_history_page_keeps_full_descriptions_and_stops_paging() {
        let page = super::revision_page("... depotFile //depot/file.txt\n... rev0 2\n... desc0 A complete description\n... user0 alice\n... rev1 1\n");
        assert_eq!(page.revisions.len(), 2);
        assert!(page.next.is_none());
        assert_eq!(page.revisions[0].description, "A complete description");
    }

    #[test]
    fn description_search_matches_text_outside_the_loaded_page() {
        let change = P4Changelist {
            id: "900".to_string(),
            user: "alice".to_string(),
            client: "alice_main".to_string(),
            status: "submitted".to_string(),
            description: "Fix the stream switch".to_string(),
            time: 0,
            shelved: false,
            files: Vec::new(),
            stream: None,
            shelved_stream: None,
        };
        assert!(change_matches(&change, "stream"));
        assert!(change_matches(&change, "900"));
        assert!(!change_matches(&change, "missing"));
    }

    #[test]
    fn history_paging_is_a_changelist_range() {
        let mut args = Vec::new();
        push_history_range(&mut args, None);
        assert!(args.is_empty());
        push_history_range(&mut args, Some(1));
        assert!(args.is_empty());
        push_history_range(&mut args, Some(1200));
        assert_eq!(args, vec!["@1,@1199".to_string()]);
    }
}
