use super::browse::{fold_path, path_is_unchanged};
use super::changelists::delete_change_with;
use super::*;
use crate::repository_detection::{pick_closer, RepoDetection};
use std::collections::BTreeSet;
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

struct TestDirectory(PathBuf);

impl TestDirectory {
    fn new(label: &str) -> Self {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "rebaseraven-p4-{label}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn record(pairs: &[(&str, &str)]) -> ZtagRecord {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect()
}

fn discovery_config(root: &Path) -> ConfigFile {
    ConfigFile {
        directory: root.to_path_buf(),
        filename: ".p4config".into(),
        values: BTreeMap::from([
            ("P4PORT".into(), "ssl:perforce.example.com:1666".into()),
            ("P4USER".into(), "alice".into()),
            ("P4CLIENT".into(), "dev-pc".into()),
        ]),
    }
}

#[test]
fn discovery_ignores_unreachable_ambient_servers_but_keeps_explicit_workspace_hints() {
    let temporary = TestDirectory::new("discovery-unreachable");
    let mut calls = Vec::new();
    let found = p4_connection_with(&temporary.0, None, true, |env, args| {
        calls.push(
            args.iter()
                .map(|value| value.to_string())
                .collect::<Vec<_>>(),
        );
        if args == ["set"] {
            Ok("P4PORT=ssl:perforce.example.com:1666 (set)\nP4CLIENT=other-pc (set)\n".into())
        } else {
            assert_eq!(env.client, "other-pc");
            Err(AppError::msg("Perforce workspace discovery timed out."))
        }
    })
    .unwrap();
    assert!(found.is_none());
    assert_eq!(calls, [vec!["set"], vec!["-ztag", "info"]]);

    let found = p4_connection_with(
        &temporary.0,
        Some(discovery_config(&temporary.0)),
        true,
        |_, args| {
            assert_eq!(args, ["-ztag", "info"]);
            Err(AppError::msg("Perforce workspace discovery timed out."))
        },
    )
    .unwrap()
    .unwrap();
    assert_eq!(found.root, temporary.0.to_string_lossy());
    assert_eq!(found.port, "ssl:perforce.example.com:1666");
    assert_eq!(found.client, "dev-pc");
}

#[test]
fn discovery_handles_expired_settings_and_missing_optional_p4() {
    let temporary = TestDirectory::new("discovery-local");
    assert!(p4_connection_with(&temporary.0, None, false, |_, _| panic!(
        "missing CLI was launched"
    ))
    .unwrap()
    .is_none());
    assert_eq!(
        p4_connection_with(
            &temporary.0,
            Some(discovery_config(&temporary.0)),
            false,
            |_, _| panic!("missing CLI was launched")
        )
        .unwrap_err()
        .to_string(),
        crate::error::P4_MISSING
    );
    let mut calls = 0;
    assert!(p4_connection_with(&temporary.0, None, true, |_, _| {
        calls += 1;
        Err(AppError::msg("Perforce workspace discovery timed out."))
    })
    .unwrap()
    .is_none());
    assert_eq!(calls, 2);
}

#[test]
fn ambiguous_repository_matches_the_workspace_picker_contract() {
    let payload = RepoDetection::Ambiguous {
        path: "/work/second/src".into(),
        git_path: "/work/second".into(),
        connection: mutation_connection(Path::new("/work/second")),
    };
    let expected: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../src/test/ambiguous-repository.json"
    ))
    .unwrap();
    assert_eq!(serde_json::to_value(payload).unwrap(), expected);
}

#[test]
fn reachable_ambient_discovery_preserves_same_and_nested_root_selection() {
    let temporary = TestDirectory::new("discovery-roots");
    let inner = temporary.0.join("inner");
    let selected = inner.join("src");
    fs::create_dir_all(&selected).unwrap();
    let root = temporary.0.to_string_lossy().into_owned();
    let inner = inner.to_string_lossy().into_owned();
    let selected_text = selected.to_string_lossy().into_owned();
    for (git_root, p4_root, expected) in [
        (root.as_str(), root.as_str(), "ambiguous"),
        (inner.as_str(), root.as_str(), "git"),
        (root.as_str(), inner.as_str(), "perforce"),
    ] {
        let found = p4_connection_with(&selected, None, true, |env, args| {
            if args == ["set"] {
                Ok("P4PORT=ssl:perforce.example.com:1666 (set)\nP4USER=alice (set)\nP4CLIENT=dev-pc (set)\n".into())
            } else {
                assert_eq!(env.port, "ssl:perforce.example.com:1666");
                Ok(format!("... clientName dev-pc\n... clientRoot {p4_root}\n... userName alice\n... serverAddress identity.example.com:1666\n"))
            }
        }).unwrap().unwrap();
        let found = pick_closer(&selected, selected_text.clone(), git_root.into(), found);
        let payload = serde_json::to_value(found).unwrap();
        assert_eq!(payload["kind"], expected);
        if expected == "ambiguous" {
            assert_eq!(payload["gitPath"], git_root);
            assert_eq!(payload["path"], selected_text);
            assert_eq!(payload["connection"]["root"], p4_root);
        }
    }
    assert!(
        p4_connection_with(&temporary.0, None, true, |_, args| {
            Ok(if args == ["set"] {
                String::new()
            } else {
                format!(
                    "... clientName other-pc\n... clientRoot {}\n",
                    selected.display()
                )
            })
        })
        .unwrap()
        .is_none(),
        "an unrelated workspace must not claim a Git folder"
    );
}

#[cfg(windows)]
#[test]
fn cli_filespecs_normalize_verbatim_drive_and_unc_paths() {
    assert_eq!(
        workspace_file_spec(r"C:\work\client", r"\\?\C:\work\client\ leading #@%.txt"),
        r"C:\work\client\ leading %23%40%25.txt"
    );
    assert_eq!(
        workspace_file_spec(
            r"\\server\share\client",
            r"\\?\UNC\server\share\client\ leading #@%.txt"
        ),
        r"\\server\share\client\ leading %23%40%25.txt"
    );
    assert_eq!(
        workspace_file_spec(r"C:\work\client", "//depot/main/file%23name.txt"),
        "//depot/main/file%23name.txt"
    );
}

pub(super) fn mutation_connection(root: &Path) -> P4Connection {
    P4Connection {
        root: root.to_string_lossy().into_owned(),
        port: "perforce.example.com:1666".into(),
        user: "alice".into(),
        client: "dev-pc".into(),
        charset: String::new(),
        stream: None,
        server: String::new(),
    }
}

#[test]
fn lock_actions_target_only_explicit_files_in_the_selected_changelist() {
    let temporary = TestDirectory::new("lock-args");
    let connection = mutation_connection(&temporary.0);
    let local = temporary
        .0
        .join("asset #@%*.bin")
        .to_string_lossy()
        .into_owned();
    let paths = vec![local, "//depot/main/asset%23%40%25%2A.bin".into()];
    for command in ["lock", "unlock"] {
        for change in ["default", "42"] {
            let args = file_action_args(&connection, command, &paths, Some(change)).unwrap();
            assert_eq!(&args[..3], &[command, "-c", change]);
            assert_eq!(args.len(), 5);
            assert!(args[3].ends_with("asset %23%40%25%2A.bin"));
            assert_eq!(args[4], "//depot/main/asset%23%40%25%2A.bin");
            assert!(!args
                .iter()
                .any(|arg| matches!(arg.as_str(), "-f" | "-x" | "-g")));
        }
        assert!(file_action_args(&connection, command, &[], Some("42")).is_err());
        assert!(file_action_args(&connection, command, &paths, None).is_err());
        for change in ["", "0", "-1", "42 -f", "42,43", "999999999999999999999"] {
            assert!(file_action_args(&connection, command, &paths, Some(change)).is_err());
        }
        for path in [
            "",
            "-f",
            "relative.txt",
            "//depot/main/...",
            "//depot/main/*",
            "//depot/main/file#1",
            "//depot/main/file@42",
        ] {
            assert!(file_action_args(&connection, command, &[path.into()], Some("42")).is_err());
        }
    }
    assert!(file_action_args(&connection, "unlock -f", &paths, Some("42")).is_err());
    assert!(file_action_args(&connection, "revert", &paths, Some("42")).is_err());
    // Existing add semantics still pass literal wildcard bytes with -f.
    let add = file_action_args(&connection, "add", &paths[..1], None).unwrap();
    assert_eq!(&add[..2], &["add", "-f"]);
    assert!(add[2].ends_with("asset #@%*.bin"));
}

#[cfg(windows)]
#[test]
fn locking_a_forward_slash_unc_workspace_file_escapes_its_literal_filename() {
    let connection = mutation_connection(Path::new(r"\\fileserver\share\workspace"));
    let args = file_action_args(
        &connection,
        "lock",
        &["//fileserver/share/workspace/asset#@%*.bin".into()],
        Some("42"),
    )
    .unwrap();
    assert_eq!(
        args,
        [
            "lock",
            "-c",
            "42",
            r"\\fileserver\share\workspace\asset%23%40%25%2A.bin"
        ]
    );
}

#[test]
fn delete_change_requires_an_owned_pending_numbered_change_and_never_forces() {
    let connection = mutation_connection(Path::new(""));
    for invalid in ["default", "0", "-1", "42 -f"] {
        assert!(delete_change_with(&connection, invalid, |_| panic!(
            "invalid change reached CLI"
        ))
        .is_err());
    }
    for spec in [
        "Status: submitted\nClient: dev-pc\nUser: alice\n",
        "Status: pending\nClient: other-pc\nUser: alice\n",
        "Status: pending\nClient: dev-pc\nUser: bob\n",
    ] {
        assert!(delete_change_with(&connection, "42", |args| {
            assert_eq!(args, ["change", "-o", "42"]);
            Ok(spec.into())
        })
        .is_err());
    }
    let mut calls = Vec::new();
    let error = delete_change_with(&connection, "42", |args| {
        calls.push(args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        if args[1] == "-o" {
            Ok("Status: pending\nClient: dev-pc\nUser: alice\n".into())
        } else {
            Err(AppError::msg("Changelist contains shelved files."))
        }
    })
    .unwrap_err();
    assert!(error.to_string().contains("shelved"));
    assert_eq!(
        calls,
        [vec!["change", "-o", "42"], vec!["change", "-d", "42"]]
    );
}

#[test]
fn move_file_validates_destinations_before_any_cli_call() {
    let temporary = TestDirectory::new("move-paths");
    let source = temporary.0.join("source.txt");
    fs::write(&source, b"local edits\n").unwrap();
    fs::write(temporary.0.join("existing.txt"), b"keep\n").unwrap();
    let connection = mutation_connection(&temporary.0);
    for invalid in [
        "../escape.txt",
        "/outside.txt",
        "C:/outside.txt",
        "a/../b.txt",
        "missing/file.txt",
        "existing.txt",
        "file...txt",
        "",
    ] {
        assert!(
            move_file_with(&connection, &source.to_string_lossy(), invalid, |_| panic!(
                "invalid destination reached CLI"
            ))
            .is_err()
        );
    }
    assert_eq!(fs::read(&source).unwrap(), b"local edits\n");
    assert_eq!(
        fs::read(temporary.0.join("existing.txt")).unwrap(),
        b"keep\n"
    );
}

#[test]
fn move_file_rejects_unversioned_files_without_checking_them_out() {
    let temporary = TestDirectory::new("move-unversioned");
    let source = temporary.0.join("local.txt");
    fs::write(&source, b"keep local content\n").unwrap();
    let connection = mutation_connection(&temporary.0);
    let error = move_file_with(
        &connection,
        &source.to_string_lossy(),
        "target.txt",
        |args| {
            assert_eq!(&args[..4], &["-ztag", "fstat", "-T", "depotFile,action"]);
            Ok(String::new())
        },
    )
    .unwrap_err();
    assert_eq!(error.to_string(), "Choose a versioned workspace file.");
    assert_eq!(fs::read(source).unwrap(), b"keep local content\n");
    assert!(!temporary.0.join("target.txt").exists());
}

#[test]
fn move_file_keeps_literal_leading_spaces_in_destination_folders_and_names() {
    let temporary = TestDirectory::new("move-literal-spaces");
    let source = temporary.0.join("source.txt");
    fs::write(&source, b"local edits\n").unwrap();
    fs::create_dir(temporary.0.join("folder")).unwrap();
    let intended = temporary.0.join(" folder");
    fs::create_dir(&intended).unwrap();
    let (actual_source, destination) = move_file_paths(
        &temporary.0,
        &source.to_string_lossy(),
        " folder/ target.txt",
    )
    .unwrap();
    assert_eq!(actual_source, fs::canonicalize(&source).unwrap());
    assert_eq!(
        destination,
        fs::canonicalize(&intended).unwrap().join(" target.txt")
    );
    assert!(!temporary.0.join("folder/ target.txt").exists());
    assert_eq!(fs::read(&source).unwrap(), b"local edits\n");
}

#[cfg(unix)]
#[test]
fn move_file_keeps_trailing_spaces_in_source_and_destination_directories() {
    let temporary = TestDirectory::new("move-trailing-spaces");
    let source_directory = temporary.0.join("source folder ");
    let target_directory = temporary.0.join("target folder ");
    fs::create_dir(&source_directory).unwrap();
    fs::create_dir(&target_directory).unwrap();
    let source = source_directory.join("source.txt");
    fs::write(&source, b"local edits\n").unwrap();
    let (actual_source, destination) = move_file_paths(
        &temporary.0,
        &source.to_string_lossy(),
        "target folder /target.txt",
    )
    .unwrap();
    assert_eq!(actual_source, fs::canonicalize(&source).unwrap());
    assert_eq!(
        destination,
        fs::canonicalize(&target_directory)
            .unwrap()
            .join("target.txt")
    );
}

#[test]
fn move_file_preserves_changelist_escapes_filespecs_and_keeps_edits_after_failure() {
    let temporary = TestDirectory::new("move-command");
    let source = temporary.0.join("source #@%.txt");
    fs::write(&source, b"local edits\n").unwrap();
    let connection = mutation_connection(&temporary.0);
    for action in ["", "edit", "add", "move/add"] {
        let mut calls = Vec::new();
        let result = move_file_with(
            &connection,
            &source.to_string_lossy(),
            "target #@%.txt",
            |args| {
                calls.push(args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
                if args[0] == "-ztag" {
                    assert_eq!(&args[1..4], &["fstat", "-T", "depotFile,action"]);
                    Ok(format!(
                        "... depotFile //depot/source.txt\n... action {action}\n"
                    ))
                } else if args[0] == "move" {
                    Err(AppError::msg("Move rejected."))
                } else {
                    Ok(String::new())
                }
            },
        );
        assert!(result.is_err());
        assert_eq!(calls.len(), if action.is_empty() { 3 } else { 2 });
        let last = calls.last().unwrap();
        assert_eq!(last[0], "move");
        assert_eq!(last.len(), 3);
        assert!(last[1].ends_with("source %23%40%25.txt"));
        assert!(last[2].ends_with("target %23%40%25.txt"));
        assert!(!calls
            .iter()
            .flatten()
            .any(|arg| arg == "-f" || arg == "-c" || arg == "revert"));
        assert_eq!(fs::read(&source).unwrap(), b"local edits\n");
    }
}

#[test]
fn workspace_directories_keep_absolute_paths_and_reject_parent_escapes() {
    let temporary = TestDirectory::new("directory");
    let root = temporary.0.join("client");
    let src = root.join("src");
    let outside = temporary.0.join("outside");
    fs::create_dir_all(&src).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(src.join("file.txt"), b"content").unwrap();
    fs::write(outside.join("private.txt"), b"outside").unwrap();

    assert_eq!(workspace_directory(&root, "src").unwrap(), src);
    assert_eq!(
        workspace_directory(&root, &src.to_string_lossy()).unwrap(),
        src
    );
    assert_eq!(workspace_directory(&root, "").unwrap(), root);
    assert!(workspace_directory(&root, "../outside").is_err());
    assert!(workspace_directory(&root, &outside.to_string_lossy()).is_err());

    let connection = P4Connection {
        root: root.to_string_lossy().into_owned(),
        port: String::new(),
        user: String::new(),
        client: String::new(),
        charset: String::new(),
        stream: None,
        server: String::new(),
    };
    assert_eq!(
        list_dir(&connection, "src", |_| {}).unwrap()[0].name,
        "file.txt"
    );
    assert!(list_dir(&connection, "../outside", |_| {}).is_err());
}

#[test]
#[cfg(unix)]
fn workspace_directories_reject_symlinks_to_outside_folders() {
    let temporary = TestDirectory::new("symlink");
    let root = temporary.0.join("client");
    let outside = temporary.0.join("outside");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();

    assert!(workspace_directory(&root, "link").is_err());
    assert!(workspace_directory(&root, "link/..").is_err());
}

#[test]
#[cfg(windows)]
fn a_local_diff_path_matches_the_workspace_file() {
    let mut same = BTreeSet::new();
    same.insert(fold_path(r"C:\work\client\Config\IOS\mobile.ini"));
    assert!(path_is_unchanged(
        &same,
        "//depot/main/client/Config/IOS/mobile.ini",
        r"C:\work\client\Config\IOS\mobile.ini",
    ));
    assert!(!path_is_unchanged(
        &same,
        "//depot/main/client/project.json",
        r"C:\work\client\project.json",
    ));
    assert!(path_is_unchanged(
        &same,
        "//depot/main/client/Config/IOS/mobile.ini",
        "c:/WORK/client/config/ios/mobile.ini",
    ));
    assert_eq!(
        normalize_location(r"C:\work\client\Config\...", false),
        "c:/work/client/config"
    );
}

#[test]
#[cfg(unix)]
fn posix_local_path_identity_preserves_case_and_backslashes() {
    let local = "/work/client/Config/name\\";
    let mut same = BTreeSet::new();
    same.insert(fold_path(local));
    assert!(path_is_unchanged(&same, "", local));
    assert!(!path_is_unchanged(&same, "", "/work/client/config/name\\"));
    assert!(!path_is_unchanged(&same, "", "/work/client/Config/name/"));
    assert_eq!(normalize_location(local, false), local);
    assert_eq!(mapped_location(local, false), local);
    assert_eq!(
        normalize_location("/work/client/name\\...", false),
        "/work/client/name\\..."
    );
}

#[test]
fn directory_revisions_append_a_wildcard_after_escaping_the_path() {
    let path = if cfg!(windows) {
        "C:/work/docs @ home"
    } else {
        "/work/docs @ home"
    };
    assert_eq!(
        revision_file_spec("", path, true, "@release,@release").unwrap(),
        format!("{}/...@release,@release", path.replace('@', "%40"))
    );
    assert_eq!(
        revision_file_spec("", "//depot/docs%23notes", true, "#4").unwrap(),
        "//depot/docs%23notes/...#4"
    );
    assert!(revision_file_spec("", "-f", true, "").is_err());
}

#[test]
fn file_content_diffs_keep_additions_deletions_and_missing_final_newlines() {
    let added = content_file_diff("notes.txt", b"first\r\nlast", false, false, false);
    assert_eq!(added.lines.len(), 3);
    assert_eq!(added.lines[1].content, "first");
    assert_eq!(added.lines[2].content, "last");
    assert_eq!(added.lines[2].kind, "add");
    assert_eq!(added.lines[2].new_lineno, Some(2));
    assert_eq!(added.lines[2].old_lineno, None);
    let deleted = content_file_diff("notes.txt", b"first\nlast", false, false, true);
    assert_eq!(deleted.lines[0].content, "@@ -1,2 +0,0 @@");
    assert_eq!(deleted.lines[2].kind, "delete");
    assert_eq!(deleted.lines[2].old_lineno, Some(2));
    assert_eq!(deleted.lines[2].new_lineno, None);
    assert!(content_file_diff("image.bin", b"data\0", false, false, false).binary);
    assert!(content_file_diff("image.bin", b"data", false, true, false).binary);
    assert!(content_file_diff("notes.txt", b"data", true, false, false).truncated);
    let many = "line\n".repeat(5_000);
    let limited = content_file_diff("notes.txt", many.as_bytes(), false, false, false);
    assert_eq!(limited.lines.len(), 4_000);
    assert!(limited.truncated);
    let unicode = content_file_diff("notes.txt", "cafe\u{301}\n".as_bytes(), false, false, false);
    assert_eq!(unicode.lines[1].content, "cafe\u{301}");
}

#[test]
fn workspace_discovery_keeps_the_reachable_endpoint_instead_of_server_identity() {
    let root = Path::new("/work/client");
    let mut env = P4Env {
        cwd: root.to_path_buf(),
        port: "ssl:perforce.example.com:1666".into(),
        user: "alice".into(),
        client: "dev-pc".into(),
        charset: String::new(),
    };
    let info = "... clientName dev-pc\n... clientRoot /work/client\n... serverAddress internal.example.com:1666\n... userName alice\n";
    assert_eq!(
        connection_from_info(root, &env, info).unwrap().port,
        env.port
    );
    env.port.clear();
    assert_eq!(
        connection_from_info(root, &env, info).unwrap().port,
        "internal.example.com:1666"
    );
}

#[test]
fn workspace_search_keeps_hierarchy_and_skips_generated_trees() {
    let root = std::env::temp_dir().join(format!(
        "rebaseraven-walk-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0)
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("client").join("src")).unwrap();
    fs::write(
        root.join("client").join("src").join("notes.bat"),
        b"@echo off",
    )
    .unwrap();
    fs::create_dir_all(root.join("Intermediate").join("deep")).unwrap();
    fs::write(
        root.join("Intermediate").join("deep").join("secret.txt"),
        b"x",
    )
    .unwrap();
    fs::create_dir_all(root.join(".cache")).unwrap();

    let match_workspace_files = |root: &Path, query| {
        search::Walker::new(root.to_owned(), query)
            .page(&false.into())
            .unwrap()
            .0
    };
    let hits = match_workspace_files(&root, "notes");
    assert!(hits.iter().any(|hit| !hit.dir && hit.name == "notes.bat"));
    assert!(hits.iter().all(|hit| !hit.path.contains("secret.txt")));

    let folders = match_workspace_files(&root, "cache");
    assert!(folders
        .iter()
        .any(|hit| hit.dir && hit.name.eq_ignore_ascii_case(".cache")));

    let generated = match_workspace_files(&root, "secret");
    assert!(generated.is_empty());
    let named = match_workspace_files(&root, "intermediate");
    assert!(named
        .iter()
        .any(|hit| hit.dir && hit.name.eq_ignore_ascii_case("Intermediate")));
    assert!(named.iter().all(|hit| hit.dir));

    let _ = fs::remove_dir_all(&root);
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
