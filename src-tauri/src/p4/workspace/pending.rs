use super::*;

pub fn refresh_pending(
    connection: &P4Connection,
    fresh: bool,
    preview: impl FnOnce(&[P4Changelist]),
    progress: impl FnMut(&str, Option<u8>),
) -> AppResult<Vec<P4Changelist>> {
    let mut changes = if fresh {
        // Manual refreshes bypass the pooled reader.
        let rows = pending_cli_rows(&env_for(connection), connection, true)?;
        group_pending(connection, rows)
    } else {
        load_pending_summary(connection)?
    };
    preview(&changes);
    annotate_pending(connection, &mut changes, progress);
    Ok(changes)
}

#[derive(Serialize)]
pub struct OpenedFile {
    change: String,
    file: P4File,
}

/// An exact-path refresh after a file mutation. Changelist and stream mutations
/// use the full summary because they can affect paths outside the selection.
pub fn pending_files(connection: &P4Connection, paths: &[String]) -> AppResult<Vec<OpenedFile>> {
    let env = env_for(connection);
    let mut rows = Vec::new();
    visit_opened(
        paths,
        |chunk| read_opened(&env, chunk),
        |change, record| {
            rows.push(OpenedFile {
                change: change.to_owned(),
                file: file_from_opened(connection, record),
            });
            Ok(())
        },
    )?;
    browse::annotate_open_files(
        connection,
        rows.iter_mut().map(|row| &mut row.file).collect(),
        |_, _| {},
    );
    Ok(rows)
}

pub(super) fn read_opened(env: &P4Env, paths: &[String]) -> AppResult<String> {
    cli::run_p4_ok_files(env, &["-ztag", "opened"], paths)
}

pub(super) fn visit_opened(
    paths: &[String],
    mut read: impl FnMut(&[String]) -> AppResult<String>,
    mut visit: impl FnMut(&str, &ZtagRecord) -> AppResult<()>,
) -> AppResult<()> {
    if paths.is_empty()
        || paths.iter().any(|path| {
            !valid_depot_path(path) || path.contains("...") || path.contains(['*', '@', '#'])
        })
    {
        return Err(AppError::msg("Choose individual depot files."));
    }
    for chunk in cli::file_batches(paths) {
        let stdout = read(chunk)?;
        for record in ztag_records(&stdout) {
            if record.contains_key("depotFile") {
                visit(opened_change(&record), &record)?;
            }
        }
    }
    Ok(())
}

pub(super) fn load_pending_summary(connection: &P4Connection) -> AppResult<Vec<P4Changelist>> {
    let env = env_for(connection);
    let rows = cli::read_session::pending(&env, connection.stream.as_deref(), || {
        pending_cli_rows(&env, connection, false)
    })?;
    Ok(group_pending(connection, rows))
}

fn opened_change(record: &ZtagRecord) -> &str {
    match record.get("change").map(|value| value.trim()) {
        None | Some("" | "0") => "default",
        Some(id) => id,
    }
}

fn group_pending(
    connection: &P4Connection,
    rows: cli::read_session::PendingRows,
) -> Vec<P4Changelist> {
    let cli::read_session::PendingRows {
        pending,
        shelved,
        opened,
        description: default_description,
    } = rows;
    let open_stream = opened.iter().find_map(|record| {
        stream_from_record(record).map(|stream| (opened_change(record), stream))
    });
    let mut by_change: BTreeMap<String, Vec<P4File>> = BTreeMap::new();
    for record in &opened {
        if record.contains_key("depotFile") {
            by_change
                .entry(opened_change(record).to_owned())
                .or_default()
                .push(file_from_opened(connection, record));
        }
    }
    let mut changes = vec![P4Changelist {
        id: "default".to_string(),
        user: connection.user.clone(),
        client: connection.client.clone(),
        status: "pending".to_string(),
        description: default_description,
        time: 0,
        shelved: false,
        files: by_change.remove("default").unwrap_or_default(),
        stream: None,
        shelved_stream: None,
    }];
    let numbered = pending_summaries(connection, pending, shelved, by_change);
    changes.extend(numbered);
    for change in &mut changes {
        change
            .files
            .sort_by_cached_key(|file| file_name_sort_key(&file.depot_path));
        change.stream = open_stream
            .as_ref()
            .filter(|(id, _)| *id == change.id)
            .map(|(_, stream)| stream.clone());
    }
    changes
}

// Descriptions are written back on save or submit. Keep embedded blank lines,
// indentation and text that looks like a ztag field intact.
fn pending_changes(text: &str) -> AppResult<Vec<ZtagRecord>> {
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let row: ZtagRecord = serde_json::from_str(line)
                .map_err(|_| AppError::msg("Could not read changelist details."))?;
            if !row.contains_key("change") {
                return Err(AppError::msg("Missing changelist number."));
            }
            Ok(row)
        })
        .collect()
}

fn pending_cli_rows(
    env: &P4Env,
    connection: &P4Connection,
    fresh: bool,
) -> AppResult<cli::read_session::PendingRows> {
    let changes = |status| {
        run_ok(
            env,
            &[
                "-Mj",
                "-ztag",
                "changes",
                "-s",
                status,
                "-c",
                &connection.client,
                "-l",
            ],
            None,
        )
    };
    let (pending_text, shelved_text, opened, default_spec) = std::thread::scope(|scope| {
        let pending = scope.spawn(|| changes("pending"));
        let shelves = scope.spawn(|| crate::p4::review::allow_empty(changes("shelved")));
        let description = scope.spawn(|| run_ok(env, &["change", "-o"], None).unwrap_or_default());
        let opened = run_ok(env, &["-ztag", "opened"], None);
        Ok::<_, AppError>((
            pending
                .join()
                .map_err(|_| AppError::msg("Could not read pending changelists"))??,
            shelves
                .join()
                .map_err(|_| AppError::msg("Could not read shelved changelists"))??,
            opened,
            description.join().unwrap_or_default(),
        ))
    })?;
    let pending = pending_changes(&pending_text)?;
    let opened = complete_opened(
        opened,
        &pending,
        &default_spec,
        fresh,
        |id| run_ok(env, &["change", "-o", id], None),
        |id, paths| {
            let args = ["-ztag", "opened", "-c", id];
            if !paths.is_empty() {
                return cli::run_p4_ok_files(env, &args, paths);
            }
            match run_ok(env, &args, None) {
                Err(AppError::Message(text))
                    if text.to_lowercase().contains("not opened on this client") =>
                {
                    Ok(String::new())
                }
                result => result,
            }
        },
    )?;
    Ok(cli::read_session::PendingRows {
        pending,
        shelved: pending_changes(&shelved_text)?,
        opened,
        description: read_description(&default_spec),
    })
}

fn opened_result_limit(error: &AppError) -> bool {
    matches!(error, AppError::Message(text) if text.contains("MaxResults") || text.contains("Request too large"))
}

fn change_file_paths(spec: &str) -> impl Iterator<Item = &str> {
    spec.lines()
        .skip_while(|line| line.trim_end() != "Files:")
        .skip(1)
        .take_while(|line| line.is_empty() || line.starts_with([' ', '\t']))
        .filter_map(|line| line.split('#').next().map(str::trim))
        .filter(|path| valid_depot_path(path) && !path.contains("..."))
}

// The default change has no numbered row. Cross-check the form already read
// for its description, but only publish files confirmed by the opened command.
fn complete_opened(
    result: AppResult<String>,
    pending: &[ZtagRecord],
    spec: &str,
    fresh: bool,
    mut numbered_form: impl FnMut(&str) -> AppResult<String>,
    mut read: impl FnMut(&str, &[String]) -> AppResult<String>,
) -> AppResult<Vec<ZtagRecord>> {
    let mut opened = match result {
        Ok(text) => parse_ztag(&text),
        // Retry smaller scopes only for result limits, never for login or transport failures.
        Err(error) if opened_result_limit(&error) => {
            let mut rows = Vec::new();
            for change in pending {
                let id = require_numbered(&field(change, "change"))?;
                match read(&id, &[]) {
                    Ok(text) => rows.extend(ztag_records(&text)),
                    Err(error) if opened_result_limit(&error) => {
                        let form = numbered_form(&id)?;
                        let paths: Vec<_> = change_file_paths(&form).map(str::to_owned).collect();
                        if paths.is_empty() || form.lines().any(|line| line.starts_with("Stream:"))
                        {
                            return Err(error);
                        }
                        for chunk in cli::file_batches(&paths) {
                            rows.extend(ztag_records(&read(&id, chunk)?));
                        }
                    }
                    Err(error) => return Err(error),
                }
            }
            if change_file_paths(spec).next().is_none()
                || spec.lines().any(|line| line.starts_with("Stream:"))
            {
                rows.extend(ztag_records(&read("default", &[])?));
                return Ok(rows);
            }
            rows
        }
        Err(error) => return Err(error),
    };
    let needs_default = fresh
        && !opened
            .iter()
            .any(|row| row.contains_key("depotFile") && opened_change(row) == "default");
    let mut paths = change_file_paths(spec).peekable();
    if paths.peek().is_none() && !needs_default {
        return Ok(opened);
    }
    let seen: std::collections::HashSet<_> = opened
        .iter()
        .filter_map(|row| row.get("depotFile").map(String::as_str))
        .collect();
    let missing: Vec<_> = paths
        .filter(|path| !seen.contains(*path))
        .map(str::to_owned)
        .collect();
    let mut extra = Vec::new();
    if needs_default && missing.is_empty() {
        extra = parse_ztag(&read("default", &[])?);
    }
    for chunk in cli::file_batches(&missing) {
        extra.extend(ztag_records(&read("default", chunk)?));
    }
    extra.retain(|row| {
        opened_change(row) == "default"
            && row
                .get("depotFile")
                .is_some_and(|path| !seen.contains(path.as_str()))
    });
    opened.append(&mut extra);
    Ok(opened)
}

fn pending_summaries(
    connection: &P4Connection,
    pending: Vec<ZtagRecord>,
    shelves: Vec<ZtagRecord>,
    mut opened: BTreeMap<String, Vec<P4File>>,
) -> Vec<P4Changelist> {
    let mut shelves: BTreeMap<_, _> = shelves
        .into_iter()
        .filter_map(|record| Some((record.get("change")?.clone(), record)))
        .collect();
    let mut changes = Vec::new();
    for record in pending {
        let Some(id) = record.get("change") else {
            continue;
        };
        let files = opened.remove(id).unwrap_or_default();
        changes.push(change_from_record(
            &record,
            files,
            shelves.remove(id).is_some(),
        ));
    }
    for (id, record) in shelves {
        changes.push(change_from_record(
            &record,
            opened.remove(&id).unwrap_or_default(),
            true,
        ));
    }
    for (id, files) in opened {
        changes.push(P4Changelist {
            id,
            files,
            user: connection.user.clone(),
            client: connection.client.clone(),
            status: "pending".to_string(),
            description: String::new(),
            time: 0,
            shelved: false,
            stream: None,
            shelved_stream: None,
        });
    }
    changes.sort_by_key(|change| std::cmp::Reverse(change_number(&change.id)));
    changes
}

fn file_from_opened(connection: &P4Connection, record: &ZtagRecord) -> P4File {
    P4File {
        depot_path: field(record, "depotFile"),
        local_path: local_from_client(
            Path::new(&connection.root),
            &connection.client,
            &field(record, "clientFile"),
        ),
        action: field(record, "action"),
        rev: field(record, "rev"),
        digest: String::new(),
        file_size: String::new(),
        shelved: false,
        binary: file_type_is_binary(&field(record, "type")),
        status: String::new(),
        detail: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::mutation_connection;
    use super::*;

    #[test]
    fn long_descriptions_survive_pending_and_shelf_review() {
        let description = format!(
            "{}\n\n  ... change 99\n  \u{6587}\u{4ef6}",
            "abc".repeat(120)
        );
        let rows = |id: &str| {
            pending_changes(
                &serde_json::json!({
                    "change": id, "desc": description, "status": "pending"
                })
                .to_string(),
            )
            .unwrap()
        };
        let root = tempfile::tempdir().unwrap();
        let changes = pending_summaries(
            &mutation_connection(root.path()),
            rows("11"),
            rows("12"),
            BTreeMap::new(),
        );
        assert_eq!(changes.len(), 2);
        for change in changes {
            assert_eq!(change.description, description);
            let spec =
                crate::p4::parse::set_description("Description:\n\tOld\n", &change.description);
            assert!(spec.contains("\n\t\n\t  ... change 99\n"));
        }
        assert!(pending_changes("broken").is_err());
    }

    #[test]
    fn pending_lists_every_shelf_without_reading_its_files() {
        let connection = P4Connection {
            root: String::new(),
            port: String::new(),
            user: "author".into(),
            client: "main".into(),
            charset: String::new(),
            stream: None,
            server: String::new(),
        };
        let shelves: String = (100..=145)
            .map(|id| format!("... change {id}\n... status pending\n... desc Shelf {id}\n\n"))
            .collect();
        let changes = pending_summaries(
            &connection,
            parse_ztag("... change 100\n... status pending\n"),
            parse_ztag(&shelves),
            BTreeMap::new(),
        );
        assert_eq!(changes.len(), 46);
        assert!(changes
            .iter()
            .all(|change| change.shelved && change.files.is_empty()));
        assert_eq!(changes[0].id, "145");
        assert_eq!(changes[0].description, "Shelf 145");
    }

    #[test]
    #[ignore = "parses 10,000 synthetic opened files without a server"]
    fn bench_opened_files() {
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let output: String = (0..10_000)
        .map(|index| format!("... depotFile //project/src/item-{index}.txt\n... rev 1\n... action edit\n... change default\n\n"))
        .collect();
        let start = Instant::now();
        let files: Vec<_> = parse_ztag(&output)
            .iter()
            .map(|record| file_from_opened(&connection, record))
            .collect();
        println!("10k opened files: {:?}", start.elapsed());
        assert_eq!(files.len(), 10_000);
        assert_eq!(files[9999].depot_path, "//project/src/item-9999.txt");
    }

    #[test]
    fn pending_recovers_large_default_deletes_without_local_files() {
        use std::fmt::Write;
        let root = tempfile::tempdir().unwrap();
        let connection = mutation_connection(root.path());
        let mut spec = String::from("Description:\r\n\t//ignored/example\r\n\r\nFiles:\r\n");
        for i in 0..4096 {
            writeln!(spec, "\t//depot/item-{i:04}.bin\t# delete\r").unwrap();
        }
        spec.push_str("Jobs:\n\t//ignored/job\n");
        let output = String::from("... depotFile //depot/item-0000.bin\n... change 0\n... action delete\n... depotFile //depot/notes.txt\n... change 51\n... action edit\n");
        let mut batches = 0;
        let opened = complete_opened(Ok(output), &[], &spec, true, |_| unreachable!(), |id, paths| {
        assert_eq!(id, "default");
        assert!(paths.len() <= 512);
        batches += 1;
        Ok(paths.iter().map(|path| format!("... depotFile {path}\n... action delete\n... change default\n... type binary\n")).collect())
    }).unwrap();
        assert_eq!(batches, 8);
        let grouped = group_pending(
            &connection,
            cli::read_session::PendingRows {
                opened,
                ..Default::default()
            },
        );
        assert_eq!(grouped[0].id, "default");
        assert_eq!(grouped[0].files.len(), 4096);
        assert!(grouped[0].files.iter().all(|file| file.action == "delete"));
        assert_eq!(
            grouped[0].files.last().unwrap().depot_path,
            "//depot/item-4095.bin"
        );
        assert_eq!(grouped[1].id, "51");
        assert_eq!(grouped[1].files.len(), 1);
    }

    #[test]
    fn manual_refresh_checks_an_empty_default_and_preserves_numbered_ownership() {
        let output = String::from("... depotFile //depot/a\n... change 7\n");
        complete_opened(
            Ok(output.clone()),
            &[],
            "",
            false,
            |_| unreachable!(),
            |_, _| panic!("unexpected passive read"),
        )
        .unwrap();
        let opened = complete_opened(Ok(output), &[], "", true, |_| unreachable!(), |id, paths| {
        assert_eq!(id, "default");
        assert!(paths.is_empty());
        Ok("... depotFile //depot/a\n... change default\n... depotFile //depot/b\n... action delete\n".into())
    }).unwrap();
        assert_eq!(opened.len(), 2);
        assert_eq!(opened_change(&opened[0]), "7");
        assert_eq!(opened_change(&opened[1]), "default");
    }

    #[test]
    fn split_oversized_opened_queries_but_propagate_login_failures() {
        let pending = parse_ztag("... change 51\n");
        let spec = "Files:\n\t//depot/b\t# delete\n";
        let rows = complete_opened(
            Err(AppError::msg("Request too large (MaxResults)")),
            &pending,
            spec,
            true,
            |id| {
                assert_eq!(id, "51");
                Ok("Files:\n\t//depot/a\t# edit\n".into())
            },
            |id, paths| match id {
                "51" if paths.is_empty() => Err(AppError::msg("MaxResults")),
                "51" => {
                    assert_eq!(paths, ["//depot/a"]);
                    Ok("... depotFile //depot/a\n... change 51\n".into())
                }
                "default" => {
                    assert_eq!(paths, ["//depot/b"]);
                    Ok("... depotFile //depot/b\n... change default\n".into())
                }
                _ => panic!("unexpected change"),
            },
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        let login = complete_opened(
            Err(AppError::P4Login),
            &pending,
            spec,
            true,
            |_| unreachable!(),
            |_, _| panic!("unexpected retry"),
        );
        assert!(matches!(login, Err(AppError::P4Login)));
    }
}
