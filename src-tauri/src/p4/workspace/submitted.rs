//! Changelist, directory and file history for the active workspace.
use super::*;

pub fn submitted(
    connection: &P4Connection,
    user: &str,
    client: &str,
    limit: usize,
    before: Option<i64>,
) -> AppResult<P4ChangePage> {
    let env = env_for(connection);
    let limit = limit.clamp(1, 200);
    let user = optional_name(user)?;
    let client = optional_name(client)?;
    let mut args = vec![
        "-ztag".to_string(),
        "changes".into(),
        "-s".into(),
        "submitted".into(),
        "-m".into(),
        limit.to_string(),
        "-L".into(),
    ];
    if let Some(user) = &user {
        args.push("-u".into());
        args.push(user.clone());
    }
    if let Some(client) = &client {
        args.push("-c".into());
        args.push(client.clone());
    }
    // A user or workspace already scopes the query. A depot path on top of that
    // hides this client's own submits when the stream view does not match them.
    // Query the changelist index directly: stream filters are not available on
    // every server, and depot-path filters depend on mapped file revisions.
    push_history_range(&mut args, before);
    let stdout = run_owned(&env, &args, None)?;
    Ok(change_page(&stdout, limit))
}

fn change_page(stdout: &str, limit: usize) -> P4ChangePage {
    let mut changes = Vec::new();
    for record in ztag_records(stdout) {
        changes.push(change_from_record(&record, Vec::new(), false));
    }
    let has_more = changes.len() >= limit;
    let scanned_through = changes
        .iter()
        .rev()
        .find_map(|change| change.id.parse::<i64>().ok());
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

pub fn path_history(
    connection: &P4Connection,
    path: &str,
    request: &P4PathHistoryRequest,
) -> AppResult<P4ChangePage> {
    path_history_with(connection, path, request, |env, args| {
        run_owned(env, args, None)
    })
}

fn path_history_with(
    connection: &P4Connection,
    path: &str,
    request: &P4PathHistoryRequest,
    mut run: impl FnMut(&P4Env, &[String]) -> AppResult<String>,
) -> AppResult<P4ChangePage> {
    let scope = directory_history_spec(connection, path)?;
    let user = optional_name(&request.user)?;
    let client = optional_name(&request.client)?;
    let env = env_for(connection);
    let mut load = |limit: usize, before: Option<i64>| {
        if before.is_some_and(|number| number <= 1) {
            return Ok(change_page("", limit));
        }
        let mut args = vec![
            "-ztag".into(),
            "changes".into(),
            "-s".into(),
            "submitted".into(),
            "-m".into(),
            limit.to_string(),
            "-L".into(),
        ];
        for (flag, value) in [("-u", &user), ("-c", &client)] {
            if let Some(value) = value {
                args.extend([flag.into(), value.clone()]);
            }
        }
        args.push(match before {
            Some(number) => format!("{scope}@1,@{}", number - 1),
            None => scope.clone(),
        });
        let output = match run(&env, &args) {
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

pub fn search_submitted(
    connection: &P4Connection,
    user: &str,
    client: &str,
    query: &str,
    before: Option<i64>,
    match_limit: usize,
    scan_limit: usize,
) -> AppResult<P4ChangePage> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return submitted(connection, user, client, match_limit, before);
    }
    let mut matches = Vec::new();
    if before.is_none()
        && needle.chars().all(|ch| ch.is_ascii_digit())
        && needle
            .parse::<i64>()
            .is_ok_and(|id| id.to_string() == needle)
    {
        if let Ok(id) = needle.parse::<i64>() {
            if let Some(change) = exact_submitted(connection, user, client, id)? {
                matches.push(change);
            }
        }
    }
    scan_submitted(
        &needle,
        before,
        match_limit,
        scan_limit,
        matches,
        |limit, cursor| submitted(connection, user, client, limit, cursor),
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
    'pages: loop {
        if matches.len() >= match_limit || scanned >= scan_limit {
            has_more = true;
            break;
        }
        let batch = load(80, cursor)?;
        if batch.changes.is_empty() {
            break;
        }
        for (index, change) in batch.changes.iter().enumerate() {
            if let Ok(number) = change.id.parse::<i64>() {
                cursor = Some(number);
            }
            scanned += 1;
            if change_matches(change, &needle) && !matches.iter().any(|item| item.id == change.id) {
                matches.push(change.clone());
            }
            if matches.len() >= match_limit || scanned >= scan_limit {
                has_more = index + 1 < batch.changes.len() || batch.has_more;
                break 'pages;
            }
        }
        if !batch.has_more {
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
    change.id.to_lowercase().contains(needle)
        || change.user.to_lowercase().contains(needle)
        || change.description.to_lowercase().contains(needle)
}

fn exact_submitted(
    connection: &P4Connection,
    user: &str,
    client: &str,
    id: i64,
) -> AppResult<Option<P4Changelist>> {
    if id <= 0 {
        return Ok(None);
    }
    let env = env_for(connection);
    let user = optional_name(user)?;
    let client = optional_name(client)?;
    let mut args = vec![
        "-ztag".to_string(),
        "changes".into(),
        "-s".into(),
        "submitted".into(),
        "-m".into(),
        "1".into(),
        "-L".into(),
    ];
    if let Some(user) = &user {
        args.push("-u".into());
        args.push(user.clone());
    }
    if let Some(client) = &client {
        args.push("-c".into());
        args.push(client.clone());
    }
    args.push(format!("@{id},{id}"));
    let stdout = run_owned(&env, &args, None)?;
    let id = id.to_string();
    let result = ztag_records(&stdout)
        .find(|record| record.get("change") == Some(&id))
        .map(|record| change_from_record(&record, Vec::new(), false));
    Ok(result)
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
    fn directory_history_scopes_pages_and_search_to_the_selected_subtree() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let request = P4PathHistoryRequest {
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
            let request = P4PathHistoryRequest {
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
        let request = P4PathHistoryRequest {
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
