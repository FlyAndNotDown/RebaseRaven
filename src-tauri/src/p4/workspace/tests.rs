use super::browse::{fold_path, path_is_unchanged};
use super::changelists::delete_change_with;
use super::*;
use crate::repository_detection::{pick_closer, RepoDetection};
use std::collections::BTreeSet;

#[test]
fn connection_options_normalize_names_and_reject_missing_or_split_values() {
    let env = connection_env("  sample.invalid:1666 ", " user ", " UTF8 ").unwrap();
    assert_eq!(env.port, "sample.invalid:1666");
    assert_eq!(env.user, "user");
    assert_eq!(env.charset, "utf8");
    for invalid in ["", " ", "two words", "split\nline"] {
        assert!(connection_env(invalid, "user", "").is_err());
        assert!(connection_env("sample.invalid:1666", invalid, "").is_err());
    }
}

#[cfg(unix)]
fn isolated_p4_fixture(test: &str, script: &str) -> Option<tempfile::TempDir> {
    use std::os::unix::fs::PermissionsExt;

    // Both the selected executable and the working directory are process-wide.
    const CHILD: &str = "REBASERAVEN_TEST_P4_WORKSPACE";
    if std::env::var(CHILD).as_deref() != Ok(test) {
        let cwd = tempfile::tempdir().unwrap();
        let name = format!("p4::workspace::tests::{test}");
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &name])
            .current_dir(cwd.path())
            .env(CHILD, test)
            .env_remove("P4CONFIG")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}"
        );
        return None;
    }
    let temp = tempfile::tempdir().unwrap();
    let program = temp.path().join("p4");
    fs::write(&program, script).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    cli::set_p4_executable(program.to_str().unwrap());
    assert_eq!(cli::require_p4().unwrap(), program);
    Some(temp)
}

#[cfg(unix)]
#[test]
fn invalid_workspace_roots_stop_before_directory_creation_or_login() {
    let Some(temp) = isolated_p4_fixture(
        "invalid_workspace_roots_stop_before_directory_creation_or_login",
        "#!/bin/sh\necho called >> \"$0.calls\"\nexit 1\n",
    ) else {
        return;
    };
    for fragment in ["part\nother", "part\rother", "part\0other", "trailing\n"] {
        let request = P4CreateRequest {
            user: "example".into(),
            port: "example.invalid:1666".into(),
            password: "sample".into(),
            root: temp.path().join(fragment).to_string_lossy().into_owned(),
            charset: String::new(),
            client: "demo".into(),
            stream: "//sample/main".into(),
            depot_path: String::new(),
        };
        let error = create_workspace(request, |_, _| {}).unwrap_err();
        assert_eq!(
            fs::read_dir(temp.path()).unwrap().count(),
            1,
            "only the fake CLI should exist"
        );
        assert_eq!(
            error.to_string(),
            "Choose an absolute folder for the workspace."
        );
    }
}

#[cfg(unix)]
#[test]
fn a_relative_server_root_cannot_write_configuration_to_the_current_directory() {
    let Some(temp) = isolated_p4_fixture(
        "a_relative_server_root_cannot_write_configuration_to_the_current_directory",
        "#!/bin/sh\necho '... clientName demo'\necho '... clientRoot .'\n",
    ) else {
        return;
    };
    let auth = P4Auth {
        user: "example".into(),
        port: "example.invalid:1666".into(),
        password: String::new(),
        charset: String::new(),
    };
    let result = prepare_client(&auth, "demo");
    assert_eq!(fs::read_dir(".").unwrap().count(), 0);
    assert!(result.is_err());
    let env = env_for(&mutation_connection(temp.path()));
    let created = connection_after_create(&env, temp.path(), "").unwrap();
    assert_eq!(Path::new(&created.root), temp.path());
}

#[cfg(unix)]
#[test]
fn connection_setup_and_workspace_creation_pass_the_same_login_input() {
    let Some(temp) = isolated_p4_fixture(
        "connection_setup_and_workspace_creation_pass_the_same_login_input",
        r#"#!/bin/sh
case "$*" in
    *" login")
        IFS= read -r line || exit 1
        test "$line" = " sample " || exit 2
        echo ok >> "$0.calls" ;;
    *" clients -e demo") echo 'Client demo' ;;
    *) exit 3 ;;
esac
"#,
    ) else {
        return;
    };
    let program = temp.path().join("p4");
    let connection = mutation_connection(temp.path());
    let mut auth = P4Auth {
        port: connection.port.clone(),
        user: connection.user.clone(),
        password: String::new(),
        charset: String::new(),
    };
    prepare_auth(&auth).unwrap();
    auth.password = " sample ".into();
    login(&connection, &auth.password).unwrap();
    let checked = prepare_auth(&auth);
    let creation = create_workspace(
        P4CreateRequest {
            port: auth.port,
            user: auth.user,
            password: auth.password,
            charset: auth.charset,
            client: "demo".into(),
            root: connection.root,
            stream: String::new(),
            depot_path: "//sample/project".into(),
        },
        |_, _| {},
    );
    assert_eq!(
        fs::read_to_string(program.with_extension("calls")).unwrap(),
        "ok\nok\nok\n"
    );
    checked.unwrap();
    assert_eq!(
        creation.unwrap_err().to_string(),
        "Client 'demo' already exists."
    );
}

#[test]
fn user_and_client_lists_keep_distinct_case_and_reject_invalid_names() {
    for key in ["User", "client"] {
        let output = [
            "beta",
            "Alpha",
            "beta",
            "*unknown*",
            "alpha",
            "two words",
            "Beta",
            "Alpha",
        ]
        .map(|name| format!("... {key} {name}\r\n... Description Welcome\r\n\r\n"))
        .concat();
        assert_eq!(
            sorted_names(&output, key),
            ["Alpha", "alpha", "beta", "Beta"]
        );
    }
}

#[test]
fn notices_after_a_user_or_workspace_do_not_hide_the_name() {
    for key in ["User", "client"] {
        let text = format!(
            "... {key} Studio\r\nlisting notice\r\n... Description Example\r\n\
             ... ... {key} studio\r\n... {key} alpha\r\n... {key} studio"
        );
        assert_eq!(sorted_names(&text, key), ["alpha", "Studio", "studio"]);
    }
}

#[test]
#[ignore = "parses and sorts synthetic user and workspace lists"]
fn bench_sorted_names() {
    for (key, count) in [("User", 2000), ("client", 10_000)] {
        let output: String = (0..count)
            .map(|index| {
                format!(
                    "... {key} name-{:05}\n... Description Example\n\n",
                    (index * 7919) % count
                )
            })
            .collect();
        let start = Instant::now();
        let names = sorted_names(&output, key);
        println!("{count} {key} names: {:?}", start.elapsed());
        assert_eq!(names.len(), count);
        assert_eq!(names[0], "name-00000");
    }
}

#[test]
fn large_shelf_preserves_the_final_file_and_its_review_metadata() {
    use std::fmt::Write;
    let root = tempfile::tempdir().unwrap();
    let connection = mutation_connection(root.path());
    let mut output = String::from("... change 42\n");
    for index in 0..10_002 {
        writeln!(output, "... depotFile{index} //depot/item-{index}.txt").unwrap();
    }
    output.push_str(
        "... action10001 edit\n... rev10001 4\n... digest10001 abc\n... fileSize10001 25\n",
    );
    let record = parse_ztag(&output).remove(0);
    let files = files_from_groups(&connection, &indexed_groups(&record), true);
    assert_eq!(files.len(), 10_002);
    let last = files.last().unwrap();
    assert!(last.shelved);
    assert_eq!(last.depot_path, "//depot/item-10001.txt");
    assert_eq!(last.action, "edit");
    assert_eq!(last.rev, "4");
    assert_eq!(last.digest, "abc");
    assert_eq!(last.file_size, "25");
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
fn locate_distinguishes_trailing_spaces_in_the_request_and_all_returned_mappings() {
    let mappings = "... depotFile //depot/notes%23.txt\r\n... path /work/notes#.txt\r\n\
                    ... depotFile //depot/notes%23.txt \r\n... path /work/notes#.txt \r\n";
    for (query, expected) in [
        ("//depot/notes%23.txt ", "//depot/notes%23.txt "),
        ("/work/notes#.txt ", "/work/notes%23.txt "),
    ] {
        let result = locate_with("/work", query, |args| {
            assert_eq!(args, ["-ztag", "where", expected]);
            Ok(mappings.to_owned())
        })
        .unwrap();
        assert_eq!(result.depot, "//depot/notes%23.txt ");
        assert_eq!(result.local, "/work/notes#.txt ");
    }
}

#[test]
fn locate_skips_exclusions_and_preserves_directory_names_around_wildcards() {
    let result = locate_with("/work", "//depot/folder /", |args| {
        assert_eq!(args, ["-ztag", "where", "//depot/folder "]);
        Ok(
            "... depotFile //depot/folder \n... path /work/excluded\n... unmap\n\
            ... depotFile //depot/folder /...\n... path /work/folder /...\n"
                .into(),
        )
    })
    .unwrap();
    assert_eq!(result.depot, "//depot/folder ");
    assert_eq!(result.local, "/work/folder ");
    for invalid in ["", " ", "//", "///"] {
        assert!(locate_with("/work", invalid, |_| panic!("unexpected lookup")).is_err());
    }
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
fn reported_roots_must_be_absolute_single_line_paths() {
    for value in ["", "none", "*unknown*", ".", "relative/client", "bad\0root"] {
        let record = ZtagRecord::from([("clientRoot".into(), value.to_owned())]);
        assert!(reported_client_root(&record).is_none());
    }
    let root = std::env::temp_dir().join("example workspace");
    let mut record = ZtagRecord::from([("clientRoot".into(), root.to_string_lossy().into_owned())]);
    assert_eq!(
        reported_client_root(&record).as_deref(),
        Some(root.as_path())
    );
    record
        .get_mut("clientRoot")
        .unwrap()
        .push_str("\ncontinuation");
    assert!(reported_client_root(&record).is_none());
}

#[test]
fn workspace_discovery_keeps_the_reachable_endpoint_instead_of_server_identity() {
    let root = std::env::temp_dir().join("client");
    let mut env = P4Env {
        cwd: root.to_path_buf(),
        port: "ssl:perforce.example.com:1666".into(),
        user: "alice".into(),
        client: "dev-pc".into(),
        charset: String::new(),
    };
    let info = format!("... clientName dev-pc\n... clientRoot {}\n... serverAddress internal.example.com:1666\n... userName alice\n", root.display());
    assert_eq!(
        connection_from_info(&root, &env, &info).unwrap().port,
        env.port
    );
    env.port.clear();
    assert_eq!(
        connection_from_info(&root, &env, &info).unwrap().port,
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
