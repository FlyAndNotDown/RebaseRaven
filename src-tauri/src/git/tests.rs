use super::*;
mod benchmarks;

pub(super) fn initial_commit(path: &Path) {
    run_git_stdout(
        path,
        &[
            "-c",
            "user.name=Example",
            "-c",
            "user.email=git@example.invalid",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "-qm",
            "Initial commit",
        ],
    )
    .unwrap();
}

pub(super) fn temp_repo() -> (PathBuf, Repository) {
    // Tests run in parallel and the clock is too coarse to tell them apart.
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "rebaseraven-test-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    run_git_stdout(&root, &["init"]).unwrap();
    run_git_stdout(&root, &["config", "user.name", "RebaseRaven Test"]).unwrap();
    run_git_stdout(&root, &["config", "user.email", "test@example.com"]).unwrap();
    let repo = open_at(&root).unwrap();
    (root, repo)
}

#[test]
fn indexed_submodule_reads_can_be_cancelled_and_retried_with_literal_directory_names() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "README", "project", "base");
    let tip = head_id(&repo);
    let mut paths = vec!["src[1]/tool", "folder with spaces/tool"];
    if cfg!(unix) {
        paths.extend(["src?/tool", "lib*/tool", "lib\\name/tool", "a\ttab/tool"]);
    }
    for path in &paths {
        run_git_stdout(
            &root,
            &["update-index", "--add", "--cacheinfo", "160000", &tip, path],
        )
        .unwrap();
    }
    let entries: Vec<_> = paths.iter().map(|&path| (path, true)).collect();
    let started = std::cell::Cell::new(false);
    let cancelled = files::file_kinds(&repo, &entries, &|| {
        if started.replace(true) {
            Err(AppError::cancelled())
        } else {
            Ok(())
        }
    });
    let kinds = files::file_kinds(&repo, &entries, &|| Ok(())).unwrap();
    fs::remove_dir_all(root).unwrap();
    assert!(cancelled.unwrap_err().is_cancelled());
    for path in paths {
        assert_eq!(kinds.get(path), Some(&GitFileKind::Submodule), "{path}");
    }
}

#[test]
fn file_browser_marks_gitlinks_and_effective_lfs_attributes_without_reading_file_contents() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "README.md", "Project\n", "Initial commit");
    fs::create_dir_all(root.join("modules[shared]/tool")).unwrap();
    fs::create_dir_all(root.join("assets/nested")).unwrap();
    fs::write(root.join(".gitattributes"), "*.bin filter=lfs\n").unwrap();
    fs::write(root.join("assets/sample file.bin"), "content\n").unwrap();
    fs::write(root.join("assets/nested/.gitattributes"), "*.bin -filter\n").unwrap();
    fs::write(root.join("assets/nested/plain.bin"), "content\n").unwrap();
    run_git_stdout(
        &root,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            "160000",
            &head_id(&repo),
            "modules[shared]/tool",
        ],
    )
    .unwrap();
    let modules = list_directory(&repo, "modules[shared]").unwrap();
    assert!(modules
        .iter()
        .any(|entry| entry.name == "tool" && entry.dir && entry.kind == GitFileKind::Submodule));
    let assets = list_directory(&repo, "assets").unwrap();
    assert!(assets
        .iter()
        .any(|entry| entry.name == "sample file.bin" && entry.kind == GitFileKind::Lfs));
    let nested = list_directory(&repo, "assets/nested").unwrap();
    assert!(nested
        .iter()
        .any(|entry| entry.name == "plain.bin" && entry.kind == GitFileKind::Regular));
    let hits = FileSearchIndex::new(repo.clone()).page("tool", 1).unwrap();
    assert!(hits
        .hits
        .iter()
        .any(|hit| hit.path == "modules[shared]/tool"
            && hit.dir
            && hit.kind == GitFileKind::Submodule));
    let hits = FileSearchIndex::new(repo.clone())
        .page("sample", 1)
        .unwrap();
    assert!(hits
        .hits
        .iter()
        .any(|hit| hit.path == "assets/sample file.bin" && hit.kind == GitFileKind::Lfs));
    fs::remove_dir_all(root).unwrap();
}

fn head_id(repo: &Repository) -> String {
    head_oid(repo).unwrap()
}

fn switch_to(repo: &Repository, name: &str) {
    let name = name.strip_prefix("refs/heads/").unwrap_or(name);
    run_git_stdout(repo.workdir(), &["switch", "--quiet", name]).unwrap();
}

fn branch_here(repo: &Repository, name: &str) {
    run_git_stdout(repo.workdir(), &["branch", name]).unwrap();
}

fn main_tip(repo: &Repository) -> String {
    let name = if ref_exists(repo, "refs/heads/main") {
        "main"
    } else {
        "master"
    };
    let stdout = run_git_stdout(
        repo.workdir(),
        &["rev-parse", &format!("refs/heads/{name}")],
    )
    .unwrap();
    String::from_utf8_lossy(&stdout).trim().to_string()
}

fn other_branch(repo: &Repository, except: &str) -> String {
    let stdout = run_git_stdout(
        repo.workdir(),
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    )
    .unwrap();
    String::from_utf8_lossy(&stdout)
        .lines()
        .map(str::trim)
        .find(|name| !name.is_empty() && *name != except)
        .unwrap()
        .to_string()
}

#[test]
fn passive_discovery_uses_c_locale_without_changing_git_commands() {
    const CHILD_ENV: &str = "REBASERAVEN_GIT_LOCALE_TEST_CHILD";
    const ROOT_ENV: &str = "REBASERAVEN_GIT_LOCALE_TEST_ROOT";
    if std::env::var_os(CHILD_ENV).as_deref() != Some(std::ffi::OsStr::new("1")) {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().join("workspace");
        fs::create_dir(&root).unwrap();
        let mut command = crate::platform::background_command(std::env::current_exe().unwrap());
        command.args([
            "--exact",
            "git::tests::passive_discovery_uses_c_locale_without_changing_git_commands",
            "--nocapture",
        ]);
        command
            .env(CHILD_ENV, "1")
            .env(ROOT_ENV, &root)
            .env("LC_ALL", "zh_CN.UTF-8")
            .env("LANG", "fr_FR.UTF-8")
            .env("LANGUAGE", "zh_CN:fr")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", temporary.path().join("global.config"))
            .env("GIT_CONFIG_COUNT", "0")
            .env("GIT_CEILING_DIRECTORIES", temporary.path())
            .env("GIT_TRACE2_EVENT", temporary.path().join("probe.trace"))
            .env("GIT_TRACE2_ENV_VARS", "LC_ALL,LANG,LANGUAGE");
        for key in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_COMMON_DIR",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_TEMPLATE_DIR",
        ] {
            command.env_remove(key);
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "isolated locale test failed:\n{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }

    let root = PathBuf::from(std::env::var_os(ROOT_ENV).unwrap());
    let missing = open_for_detection(&root).unwrap_err().to_string();
    assert!(
        missing.starts_with("fatal: not a git repository"),
        "{missing}"
    );
    // Trace2 observes the actual Git child's environment, so this assertion
    // does not depend on a machine having translated Git catalogs installed.
    let trace = fs::read_to_string(std::env::var_os("GIT_TRACE2_EVENT").unwrap()).unwrap();
    let observed: HashMap<String, String> = trace
        .lines()
        .filter_map(|line| {
            let event: serde_json::Value = serde_json::from_str(line).ok()?;
            if event["event"] != "def_param" {
                return None;
            }
            Some((
                event["param"].as_str()?.to_string(),
                event["value"].as_str()?.to_string(),
            ))
        })
        .collect();
    for key in ["LC_ALL", "LANG", "LANGUAGE"] {
        assert_eq!(observed.get(key).map(String::as_str), Some("C"), "{key}");
    }
    run_git_stdout(&root, &["-c", "init.templateDir=", "init"]).unwrap();
    let repo = open_for_detection(&root).unwrap();
    assert_eq!(
        fs::canonicalize(repo.workdir()).unwrap(),
        fs::canonicalize(&root).unwrap()
    );

    let ordinary = run_git(
        &root,
        &[
            "-c",
            "alias.fixture-locale=!printf '%s' \"$LC_ALL|$LANG|$LANGUAGE\"",
            "fixture-locale",
        ],
    )
    .unwrap();
    assert!(ordinary.status.success());
    assert_eq!(
        String::from_utf8_lossy(&ordinary.stdout),
        "zh_CN.UTF-8|fr_FR.UTF-8|zh_CN:fr"
    );
    for (key, expected) in [
        ("LC_ALL", "zh_CN.UTF-8"),
        ("LANG", "fr_FR.UTF-8"),
        ("LANGUAGE", "zh_CN:fr"),
    ] {
        assert_eq!(std::env::var(key).unwrap(), expected);
    }

    fs::write(root.join(".git/config"), "[invalid\n").unwrap();
    let broken = open_for_detection(&root).unwrap_err().to_string();
    assert!(broken.contains("bad config line"), "{broken}");
}

#[test]
fn stash_diff_includes_tracked_and_untracked_files() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "tracked.txt", "base\n", "init");
    commit_file(&repo, &root, "gone.txt", "remove me\n", "init2");

    fs::write(root.join("tracked.txt"), "changed\n").unwrap();
    fs::remove_file(root.join("gone.txt")).unwrap();
    fs::write(root.join("extra.txt"), "new\n").unwrap();
    stash_save(&mut repo, "wip", true, &[]).unwrap();

    let id = list_stashes(&repo).unwrap()[0].id.clone();

    let details = stash_details(&repo, &id).unwrap();
    let kind = |path: &str| {
        details
            .files
            .iter()
            .find(|file| file.path == path)
            .map(|file| file.kind.as_str())
    };
    assert_eq!(kind("tracked.txt"), Some("modified"), "{:?}", details.files);
    assert_eq!(kind("gone.txt"), Some("deleted"), "{:?}", details.files);
    assert_eq!(kind("extra.txt"), Some("untracked"), "{:?}", details.files);

    let tracked =
        stash_file_diff(&repo, &id, "tracked.txt", false, &ReadProcesses::default()).unwrap();
    assert!(tracked
        .lines
        .iter()
        .any(|line| line.content.contains("changed")));
    let extra = stash_file_diff(&repo, &id, "extra.txt", false, &ReadProcesses::default()).unwrap();
    assert!(
        extra
            .lines
            .iter()
            .any(|line| line.kind == "add" && line.content.contains("new")),
        "{:?}",
        extra.lines
    );

    let _ = fs::remove_dir_all(&root);
}

fn commit_file(_repo: &Repository, root: &Path, name: &str, body: &str, message: &str) {
    fs::write(root.join(name), body).unwrap();
    run_git_stdout(root, &["add", "-f", "--", name]).unwrap();
    run_git_input(root, &["commit", "--file=-"], message.as_bytes()).unwrap();
}

#[test]
fn history_editor_uses_revision_content_after_renames_and_deletions() {
    let (root, repo) = temp_repo();
    let copies = crate::file_tools::ExternalFiles::default();
    commit_file(&repo, &root, "old name.txt", "original\n", "Add file");
    let first = head_id(&repo);
    run_git_stdout(&root, &["mv", "old name.txt", "new name.txt"]).unwrap();
    run_git_stdout(&root, &["commit", "-m", "Rename file"]).unwrap();
    let renamed = head_id(&repo);
    run_git_stdout(&root, &["rm", "new name.txt"]).unwrap();
    run_git_stdout(&root, &["commit", "-m", "Delete file"]).unwrap();
    let deleted = head_id(&repo);
    for source in [
        FileSource::Commit {
            oid: first.clone(),
            path: "old name.txt".into(),
            old_path: None,
        },
        FileSource::Commit {
            oid: renamed,
            path: "new name.txt".into(),
            old_path: Some("old name.txt".into()),
        },
        FileSource::Commit {
            oid: deleted.clone(),
            path: "new name.txt".into(),
            old_path: None,
        },
        FileSource::Compare {
            base: first,
            head: deleted,
            path: "new name.txt".into(),
            old_path: Some("old name.txt".into()),
        },
    ] {
        let file = editor_file(&repo, &source, &copies).unwrap();
        assert_eq!(fs::read(file).unwrap(), b"original\n");
    }
    fs::write(root.join("working.txt"), "unsaved work\n").unwrap();
    let actual = editor_file(
        &repo,
        &FileSource::Workdir {
            path: "working.txt".into(),
            staged: false,
        },
        &copies,
    )
    .unwrap();
    assert_eq!(actual, root.join("working.txt").canonicalize().unwrap());
    assert!(editor_file(
        &repo,
        &FileSource::Workdir {
            path: "../escape".into(),
            staged: false
        },
        &copies
    )
    .is_err());
    fs::remove_dir_all(root).unwrap();
}

fn head_summary(repo: &Repository) -> String {
    commit_info(repo, "HEAD").unwrap().summary
}

#[test]
fn rebase_onto_replays_commits() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base.txt", "base\n", "base");
    branch_here(&repo, "feature");
    commit_file(&repo, &root, "main.txt", "main\n", "main-tip");
    switch_to(&repo, "feature");
    commit_file(&repo, &root, "feature.txt", "one\n", "feature-one");
    commit_file(&repo, &root, "feature.txt", "two\n", "feature-two");

    let onto = main_tip(&repo);
    review_head(&repo)
        .rebase_onto(&mut repo, &onto, None)
        .unwrap();
    assert_eq!(head_summary(&repo), "feature-two");
    assert!(root.join("main.txt").exists());
    assert!(rebase_progress(&repo).is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn selected_rebase_refs_match_native_git_with_ambiguous_names_and_equivalent_patches() {
    let (dir, mut repo) = temp_repo();
    commit_file(&repo, &dir, "common", "common", "base");
    let base = head_id(&repo);
    branch_here(&repo, "topic");
    run_git_stdout(&dir, &["switch", "-c", "destination"]).unwrap();
    commit_file(&repo, &dir, "shared", "same patch", "upstream equivalent");
    commit_file(&repo, &dir, "local", "local", "local destination");
    let local = head_id(&repo);
    commit_file(&repo, &dir, "remote", "remote", "fetched destination");
    let remote = head_id(&repo);
    switch_to(&repo, "topic");
    run_git_stdout(&dir, &["update-ref", "refs/heads/destination", &local]).unwrap();
    run_git_stdout(
        &dir,
        &["update-ref", "refs/remotes/origin/destination", &remote],
    )
    .unwrap();
    run_git_stdout(&dir, &["tag", "destination", &base]).unwrap();
    run_git_stdout(&dir, &["branch", "origin/destination", &base]).unwrap();
    config_set_local(&repo, "core.warnAmbiguousRefs", "false").unwrap();
    commit_file(&repo, &dir, "shared", "same patch", "already upstream");
    let message = "topic change\n\nFirst paragraph.\n\nSecond paragraph.";
    commit_file(&repo, &dir, "work", "topic", message);
    let topic = head_id(&repo);
    let refs = branches(&repo, true).unwrap();
    for (index, entry) in [
        refs.local
            .iter()
            .find(|b| b.full_ref == "refs/heads/destination")
            .unwrap(),
        refs.remote
            .iter()
            .find(|b| b.full_ref == "refs/remotes/origin/destination")
            .unwrap(),
    ]
    .iter()
    .enumerate()
    {
        let target = entry.full_ref.as_str();
        let expected_parent = if entry.is_remote { &remote } else { &local };
        run_git_stdout(&dir, &["switch", "-c", &format!("control-{index}"), &topic]).unwrap();
        run_git_stdout(&dir, &["rebase", target]).unwrap();
        let expected_tree = rev_parse(&repo, "HEAD^{tree}").unwrap();
        let branch = format!("actual-{index}");
        run_git_stdout(&dir, &["switch", "-c", &branch, &topic]).unwrap();
        let plan = rebase_plan(&repo, target, &ReadProcesses::default()).unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(plan[0].id, topic);
        assert_eq!(plan[0].summary, "topic change");
        assert_eq!(plan[0].message, message);
        let result = review_head(&repo)
            .rebase_onto(&mut repo, target, None)
            .unwrap();
        assert_eq!(result.repo.current_branch.as_deref(), Some(branch.as_str()));
        assert_eq!(rev_parse(&repo, "HEAD^").as_ref(), Some(expected_parent));
        assert_eq!(rev_parse(&repo, "HEAD^{tree}"), Some(expected_tree));
        assert_eq!(head_summary(&repo), "topic change");
        assert_eq!(rev_parse(&repo, target).as_ref(), Some(expected_parent));
        assert!(result.repo.operation.is_none());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rebase_onto_transplants_only_the_topic_commits_after_the_selected_old_base() {
    let (dir, mut repo) = temp_repo();
    commit_file(&repo, &dir, "base", "base", "base");
    branch_here(&repo, "parent");
    commit_file(&repo, &dir, "destination", "target", "new destination");
    let target = head_id(&repo);
    switch_to(&repo, "parent");
    commit_file(&repo, &dir, "parent", "old base", "parent-only change");
    let old_base = head_id(&repo);
    run_git_stdout(&dir, &["switch", "-c", "topic"]).unwrap();
    commit_file(&repo, &dir, "work", "one", "first topic change");
    commit_file(&repo, &dir, "work", "two", "second topic change");
    review_head(&repo)
        .rebase_onto(&mut repo, &target, Some("refs/heads/parent"))
        .unwrap();
    assert_eq!(symbolic_branch(&repo).as_deref(), Some("topic"));
    assert_eq!(rev_parse(&repo, "HEAD~2"), Some(target));
    assert_eq!(rev_parse(&repo, "refs/heads/parent"), Some(old_base));
    assert!(!dir.join("parent").exists());
    assert_eq!(fs::read(dir.join("work")).unwrap(), b"two");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rebase_honors_native_autostash_and_preserves_worktree_changes() {
    let (dir, mut repo) = temp_repo();
    commit_file(&repo, &dir, "notes", "original", "base");
    branch_here(&repo, "topic");
    commit_file(&repo, &dir, "incoming", "upstream", "upstream");
    let target = head_id(&repo);
    switch_to(&repo, "topic");
    commit_file(&repo, &dir, "work", "local", "local");
    let before = head_id(&repo);
    fs::write(dir.join("notes"), "unsaved").unwrap();
    config_set_local(&repo, "rebase.autoStash", "false").unwrap();
    assert!(review_head(&repo)
        .rebase_onto(&mut repo, &target, None)
        .is_err());
    assert_eq!(head_id(&repo), before);
    config_set_local(&repo, "rebase.autoStash", "true").unwrap();
    review_head(&repo)
        .rebase_onto(&mut repo, &target, None)
        .unwrap();
    assert_eq!(rev_parse(&repo, "HEAD^"), Some(target));
    assert_eq!(fs::read(dir.join("notes")).unwrap(), b"unsaved");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rebase_onto_fast_forwards_to_fetched_targets_without_a_local_branch() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base.txt", "base\n", "base");
    let base = head_id(&repo);
    commit_file(&repo, &root, "incoming.txt", "incoming\n", "incoming");
    let target = head_id(&repo);
    run_git_stdout(
        &root,
        &["update-ref", "refs/remotes/origin/incoming", &target],
    )
    .unwrap();
    assert!(!ref_exists(&repo, "refs/heads/incoming"));

    for (ending, autocrlf, newline) in [("lf", "false", "\n"), ("crlf", "true", "\r\n")] {
        config_set_local(&repo, "core.autocrlf", autocrlf).unwrap();
        for (name, onto) in [
            ("by-remote", "refs/remotes/origin/incoming"),
            ("by-commit", target.as_str()),
        ] {
            let branch = format!("{name}-{ending}");
            run_git_stdout(&root, &["switch", "-c", &branch, &base]).unwrap();
            let result = review_head(&repo)
                .rebase_onto(&mut repo, onto, None)
                .unwrap();
            assert_eq!(head_id(&repo), target);
            assert_eq!(symbolic_branch(&repo).as_deref(), Some(branch.as_str()));
            assert!(result.repo.operation.is_none());
            assert_eq!(
                fs::read_to_string(root.join("incoming.txt")).unwrap(),
                format!("incoming{newline}")
            );
        }
    }
    assert!(!ref_exists(&repo, "refs/heads/incoming"));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn rebase_onto_an_ancestor_preserves_a_long_history_and_is_not_a_reset() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base.txt", "base\n", "base");
    let base = head_id(&repo);
    for index in 0..100 {
        commit_file(
            &repo,
            &root,
            "change.txt",
            &format!("{index}\n"),
            &format!("change {index}"),
        );
    }
    let original = head_id(&repo);
    for target in [&base, &original] {
        let result = review_head(&repo)
            .rebase_onto(&mut repo, target, None)
            .unwrap();
        assert_eq!(head_id(&repo), original);
        assert!(result.repo.operation.is_none());
        assert_eq!(fs::read_to_string(root.join("change.txt")).unwrap(), "99\n");
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn interactive_rebase_plan_keeps_intentionally_empty_commits() {
    let (dir, mut repo) = temp_repo();
    commit_file(&repo, &dir, "file", "base", "base");
    branch_here(&repo, "topic");
    run_git_stdout(&dir, &["commit", "--allow-empty", "-m", "upstream marker"]).unwrap();
    let target = head_id(&repo);
    switch_to(&repo, "topic");
    run_git_stdout(&dir, &["commit", "--allow-empty", "-m", "topic marker"]).unwrap();
    let plan = rebase_plan(&repo, &target, &ReadProcesses::default()).unwrap();
    assert_eq!(plan.len(), 1);
    assert_eq!(plan[0].id, head_id(&repo));
    review_head(&repo)
        .rebase_onto(&mut repo, &target, None)
        .unwrap();
    assert_eq!(head_summary(&repo), "topic marker");
    assert_eq!(rev_parse(&repo, "HEAD^"), Some(target));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn interactive_rebase_continue_keeps_planned_messages_after_a_conflict() {
    paused_interactive_rebase("--continue");
}

#[test]
fn interactive_rebase_skip_keeps_planned_messages_after_a_conflict() {
    paused_interactive_rebase("--skip");
}

#[test]
fn interactive_rebase_abort_drops_the_remaining_plan() {
    paused_interactive_rebase("--abort");
}

fn commit_rebase_steps(
    repo: &Repository,
    root: &Path,
    steps: &[(&str, &str, &str)],
) -> Vec<RebaseStep> {
    steps
        .iter()
        .map(|&(path, action, message)| {
            commit_file(repo, root, path, "topic\n", path);
            RebaseStep {
                id: head_id(repo),
                action: action.into(),
                message: message.into(),
            }
        })
        .collect()
}

fn paused_interactive_rebase(action: &str) {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "shared", "base\n", "base");
    branch_here(&repo, "topic");
    commit_file(&repo, &root, "shared", "upstream\n", "upstream");
    let onto = head_id(&repo);
    switch_to(&repo, "topic");
    let steps = commit_rebase_steps(
        &repo,
        &root,
        &[
            ("shared", "reword", "planned first"),
            ("next", "reword", "planned second"),
            ("group", "pick", ""),
            ("combined", "squash", "planned group"),
            ("last", "reword", "planned last"),
        ],
    );
    let original = head_id(&repo);
    assert!(review_head(&repo)
        .rebase_interactive(&mut repo, &onto, &steps)
        .is_err());
    let paused = git_operation(&repo).unwrap();
    drop(repo);
    repo = open_at(&root).unwrap();
    let finished = match action {
        "--skip" => rebase_skip(&mut repo),
        "--abort" => {
            fs::write(
                repo.path().join("rebase-merge/rebaseraven-messages.json"),
                "{",
            )
            .unwrap();
            assert!(rebase_skip(&mut repo).is_err());
            operation_abort(&mut repo)
        }
        _ => {
            resolve_conflict(&mut repo, "shared", "theirs").unwrap();
            operation_continue(&mut repo, Some("resolved manually"))
        }
    };
    let log = run_git_stdout(&root, &["log", "--format=%s"]).unwrap();
    let remaining = repo.path().join("rebase-merge").exists();
    fs::remove_dir_all(root).unwrap();
    let result = finished.unwrap();
    assert!(!remaining);
    assert!(result.repo.operation.is_none());
    if action == "--abort" {
        assert_eq!(result.repo.head_id, Some(original));
        return;
    }
    let mut expected = vec!["planned last", "planned group", "planned second"];
    if action == "--continue" {
        expected.push("resolved manually");
    }
    expected.extend(["upstream", "base"]);
    assert_eq!(
        String::from_utf8_lossy(&log).lines().collect::<Vec<_>>(),
        expected
    );
    assert_eq!(paused.message.as_deref(), Some("planned first"));
}

#[test]
fn planned_messages_survive_a_second_interactive_rebase_conflict() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "one", "base\n", "base one");
    commit_file(&repo, &root, "two", "base\n", "base two");
    branch_here(&repo, "topic");
    commit_file(&repo, &root, "one", "upstream\n", "edit one");
    commit_file(&repo, &root, "two", "upstream\n", "edit two");
    let onto = head_id(&repo);
    switch_to(&repo, "topic");
    let steps = commit_rebase_steps(
        &repo,
        &root,
        &[
            ("one", "pick", ""),
            ("two", "reword", "resolved two"),
            ("group", "pick", ""),
            ("combine", "squash", "grouped"),
            ("correction", "fixup", ""),
        ],
    );
    assert!(review_head(&repo)
        .rebase_interactive(&mut repo, &onto, &steps)
        .is_err());
    resolve_conflict(&mut repo, "one", "theirs").unwrap();
    assert!(rebase_continue(&mut repo).is_err());
    let second = git_operation(&repo).unwrap();
    resolve_conflict(&mut repo, "two", "theirs").unwrap();
    let finished = operation_continue(&mut repo, None);
    let log = run_git_stdout(&root, &["log", "--format=%s", "-3"]).unwrap();
    fs::remove_dir_all(root).unwrap();
    assert_eq!(second.message.as_deref(), Some("resolved two"));
    assert!(finished.unwrap().repo.operation.is_none());
    assert_eq!(
        String::from_utf8_lossy(&log).lines().collect::<Vec<_>>(),
        ["grouped", "resolved two", "one"]
    );
}

#[test]
fn interactive_rebase_uses_one_final_message_per_squash_chain() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base", "a\n", "base");
    let onto = head_id(&repo);
    let mut steps = Vec::new();
    for (index, (action, message)) in [
        ("reword", "initial"),
        ("squash", "intermediate"),
        ("fixup", ""),
        ("drop", ""),
        ("squash", "combined"),
        ("reword", "independent"),
        ("pick", ""),
        ("squash", "second group"),
        ("fixup", ""),
        ("reword", "final"),
        ("pick", ""),
        ("squash", "trailing group"),
    ]
    .into_iter()
    .enumerate()
    {
        let name = format!("file-{index}");
        commit_file(&repo, &root, &name, "content\n", &name);
        steps.push(RebaseStep {
            id: head_id(&repo),
            action: action.into(),
            message: message.into(),
        });
    }
    let result = review_head(&repo).rebase_interactive(&mut repo, &onto, &steps);
    let log = run_git_stdout(&root, &["log", "--format=%s"]).unwrap();
    fs::remove_dir_all(root).unwrap();
    result.unwrap();
    assert_eq!(
        String::from_utf8_lossy(&log).lines().collect::<Vec<_>>(),
        [
            "trailing group",
            "final",
            "second group",
            "independent",
            "combined",
            "base"
        ]
    );
}

#[test]
fn interactive_rebase_can_reword_and_drop() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "a\n", "base");
    let onto = head_id(&repo);
    commit_file(&repo, &root, "file.txt", "b\n", "keep");
    let keep = head_id(&repo);
    commit_file(&repo, &root, "file.txt", "c\n", "change-me");
    let change = head_id(&repo);
    commit_file(&repo, &root, "file.txt", "d\n", "drop-me");
    let drop = head_id(&repo);

    review_head(&repo)
        .rebase_interactive(
            &mut repo,
            &onto,
            &[
                RebaseStep {
                    id: keep,
                    action: "pick".to_string(),
                    message: String::new(),
                },
                RebaseStep {
                    id: change,
                    action: "reword".to_string(),
                    message: "rewritten".to_string(),
                },
                RebaseStep {
                    id: drop,
                    action: "drop".to_string(),
                    message: String::new(),
                },
            ],
        )
        .unwrap();
    assert_eq!(head_summary(&repo), "rewritten");
    let log = run_git_stdout(&root, &["log", "--format=%s"]).unwrap();
    let text = String::from_utf8_lossy(&log);
    assert!(text.contains("keep"));
    assert!(!text.contains("drop-me"));
    assert!(!text.contains("change-me"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rebase_conflict_can_abort() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    branch_here(&repo, "other");
    commit_file(&repo, &root, "file.txt", "left\n", "left");
    switch_to(&repo, "other");
    commit_file(&repo, &root, "file.txt", "right\n", "right");
    let original = head_id(&repo);
    let onto = main_tip(&repo);
    let err = review_head(&repo)
        .rebase_onto(&mut repo, &onto, None)
        .unwrap_err();
    assert!(err.to_string().contains("conflicts"), "{err}");
    assert!(rebase_progress(&repo).is_some());
    rebase_abort(&mut repo).unwrap();
    assert!(rebase_progress(&repo).is_none());
    assert_eq!(head_id(&repo), original);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rebase_skip_keeps_later_commits_after_a_conflict() {
    let (dir, mut repo) = temp_repo();
    commit_file(&repo, &dir, "shared", "base", "base");
    branch_here(&repo, "topic");
    commit_file(&repo, &dir, "shared", "upstream", "upstream edit");
    let target = head_id(&repo);
    switch_to(&repo, "topic");
    commit_file(&repo, &dir, "shared", "topic", "conflicting edit");
    commit_file(&repo, &dir, "later", "keep", "later change");
    assert!(review_head(&repo)
        .rebase_onto(&mut repo, &target, None)
        .is_err());
    assert!(rebase_progress(&repo).is_some());
    let result = rebase_skip(&mut repo).unwrap();
    assert!(result.repo.operation.is_none());
    assert_eq!(result.repo.current_branch.as_deref(), Some("topic"));
    assert_eq!(rev_parse(&repo, "HEAD^"), Some(target));
    assert_eq!(head_summary(&repo), "later change");
    assert_eq!(fs::read(dir.join("shared")).unwrap(), b"upstream");
    assert_eq!(fs::read(dir.join("later")).unwrap(), b"keep");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rebase_conflict_uses_the_repository_comment_prefix() {
    check_rebase_comment_prefix(";");
}

#[test]
fn rebase_conflict_keeps_headings_with_automatic_comments() {
    check_rebase_comment_prefix("auto");
}

fn check_rebase_comment_prefix(prefix: &str) {
    let (root, mut repo) = temp_repo();
    config_set_local(&repo, "core.commentChar", prefix).unwrap();
    commit_file(&repo, &root, "note.txt", "base\n", "base");
    branch_here(&repo, "topic");
    commit_file(&repo, &root, "note.txt", "upstream\n", "upstream");
    let onto = head_id(&repo);
    switch_to(&repo, "topic");
    commit_file(
        &repo,
        &root,
        "note.txt",
        "local\n",
        "#42 Update\n\n# Details",
    );
    assert!(review_head(&repo)
        .rebase_onto(&mut repo, &onto, None)
        .is_err());
    let message = git_operation(&repo).unwrap().message;
    resolve_conflict(&mut repo, "note.txt", "theirs").unwrap();
    let continued = operation_continue(&mut repo, message.as_deref());
    let summary = head_summary(&repo);
    fs::remove_dir_all(root).unwrap();
    assert_eq!(message.as_deref(), Some("#42 Update\n\n# Details"));
    continued.unwrap();
    assert_eq!(summary, "#42 Update");
}

#[test]
fn rebase_conflict_can_continue() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    branch_here(&repo, "other");
    commit_file(&repo, &root, "file.txt", "left\n", "left");
    switch_to(&repo, "other");
    commit_file(&repo, &root, "file.txt", "right\n", "right");
    let onto = main_tip(&repo);
    assert!(review_head(&repo)
        .rebase_onto(&mut repo, &onto, None)
        .is_err());
    fs::write(root.join("file.txt"), "both\n").unwrap();
    run_git_stdout(&root, &["add", "file.txt"]).unwrap();
    rebase_continue(&mut repo).unwrap();
    assert!(rebase_progress(&repo).is_none());
    assert_eq!(head_summary(&repo), "right");
    assert_eq!(fs::read_to_string(root.join("file.txt")).unwrap(), "both\n");
    let _ = fs::remove_dir_all(&root);
}

fn review_checkout(repo: &Repository) -> ReviewedCheckout {
    ReviewedCheckout {
        branch: symbolic_branch(repo),
        head_id: head_oid(repo),
    }
}

fn review_head(repo: &Repository) -> ReviewedHead {
    ReviewedHead {
        branch: symbolic_branch(repo).unwrap(),
        head_id: head_id(repo),
    }
}

#[test]
fn merge_and_rebase_do_not_write_to_an_unreviewed_branch_with_the_same_tip() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base", "base", "base");
    branch_here(&repo, "topic");
    commit_file(&repo, &root, "incoming", "incoming", "incoming");
    let onto = head_id(&repo);
    switch_to(&repo, "topic");
    commit_file(&repo, &root, "local", "local", "local");
    let review = review_head(&repo);
    let steps = [RebaseStep {
        id: review.head_id.clone(),
        action: "pick".into(),
        message: String::new(),
    }];
    branch_here(&repo, "different");
    switch_to(&repo, "different");
    assert!(matches!(
        review.merge_ref(&mut repo, &onto),
        Err(AppError::StaleReview(_))
    ));
    assert!(matches!(
        review.rebase_onto(&mut repo, &onto, None),
        Err(AppError::StaleReview(_))
    ));
    assert!(matches!(
        review.rebase_interactive(&mut repo, &onto, &steps),
        Err(AppError::StaleReview(_))
    ));
    assert_eq!(head_id(&repo), review.head_id);
    assert!(git_operation(&repo).is_none());
    assert!(!root.join("incoming").exists());
    switch_to(&repo, "topic");
    initial_commit(&root);
    assert!(matches!(
        review.merge_ref(&mut repo, &onto),
        Err(AppError::StaleReview(_))
    ));
    assert!(matches!(
        review.rebase_onto(&mut repo, &onto, None),
        Err(AppError::StaleReview(_))
    ));
    assert!(!root.join("incoming").exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn stale_reset_preserves_tracked_work_when_the_branch_or_tip_changed() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "notes.txt", "base\n", "base");
    let target = head_id(&repo);
    commit_file(&repo, &root, "notes.txt", "next\n", "next");
    let review = review_head(&repo);
    branch_here(&repo, "review");
    switch_to(&repo, "review");
    fs::write(root.join("notes.txt"), "uncommitted\n").unwrap();
    assert!(matches!(
        reset_to_commit(&mut repo, &target, "hard", &review),
        Err(AppError::StaleReview(_))
    ));
    assert_eq!(head_id(&repo), review.head_id);
    assert_eq!(
        fs::read_to_string(root.join("notes.txt")).unwrap(),
        "uncommitted\n"
    );

    let review = review_head(&repo);
    commit_file(&repo, &root, "notes.txt", "later\n", "later");
    let later = head_id(&repo);
    fs::write(root.join("notes.txt"), "staged\n").unwrap();
    stage_paths(&repo, &["notes.txt".into()]).unwrap();
    fs::write(root.join("notes.txt"), "unstaged\n").unwrap();
    for mode in ["soft", "mixed", "hard", "merge", "keep"] {
        assert!(matches!(
            reset_to_commit(&mut repo, &target, mode, &review),
            Err(AppError::StaleReview(_))
        ));
    }
    assert_eq!(head_id(&repo), later);
    assert_eq!(
        run_git_stdout(&root, &["show", ":notes.txt"]).unwrap(),
        b"staged\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("notes.txt")).unwrap(),
        "unstaged\n"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn reset_can_move_to_a_commit_on_another_branch() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    let current = symbolic_branch(&repo).unwrap();
    branch_here(&repo, "other");
    commit_file(&repo, &root, "file.txt", "left\n", "left");
    let other_tip = {
        switch_to(&repo, "other");
        commit_file(&repo, &root, "other.txt", "side\n", "side");
        let tip = head_id(&repo);
        switch_to(&repo, &current);
        tip
    };
    let expected = review_head(&repo);
    reset_to_commit(&mut repo, &other_tip, "hard", &expected).unwrap();
    assert_eq!(head_id(&repo), other_tip);
    assert_eq!(head_summary(&repo), "side");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn merge_conflict_can_take_ours_and_continue() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    branch_here(&repo, "other");
    commit_file(&repo, &root, "file.txt", "left\n", "left");
    let incoming = head_id(&repo);
    switch_to(&repo, "other");
    commit_file(&repo, &root, "file.txt", "right\n", "right");
    assert!(review_head(&repo)
        .merge_ref(&mut repo, &incoming)
        .unwrap_err()
        .to_string()
        .contains("conflicts"));
    assert_eq!(git_operation(&repo).unwrap().kind, "merge");
    let prepared = git_operation(&repo).unwrap().message.unwrap();
    assert!(prepared.starts_with("Merge commit"), "{prepared}");
    assert!(!prepared.contains("Conflicts"), "{prepared}");
    resolve_conflict(&mut repo, "file.txt", "ours").unwrap();
    operation_continue(&mut repo, None).unwrap();
    assert!(git_operation(&repo).is_none());
    assert_eq!(head_summary(&repo), prepared.lines().next().unwrap());
    assert_eq!(
        fs::read_to_string(root.join("file.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "right\n"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn amend_keeps_original_author() {
    let (root, repo) = temp_repo();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    run_git_stdout(&root, &["add", "--", "a.txt"]).unwrap();
    let committed = run_git_env(
        &root,
        &["commit", "-m", "first"],
        &[
            ("GIT_AUTHOR_NAME", "Original Author"),
            ("GIT_AUTHOR_EMAIL", "author@example.com"),
        ],
    )
    .unwrap();
    assert!(committed.status.success());
    commit(&repo, "reworded", true).unwrap();
    let head = commit_info(&repo, "HEAD").unwrap();
    assert_eq!(head.summary, "reworded");
    assert_eq!(head.author_name, "Original Author");
    assert_eq!(head.committer_name, "RebaseRaven Test");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn merge_commit_lists_files_against_first_parent() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base.txt", "base\n", "base");
    let main_ref = symbolic_branch(&repo).unwrap();
    branch_here(&repo, "side");
    commit_file(&repo, &root, "main.txt", "main\n", "main");
    switch_to(&repo, "side");
    commit_file(&repo, &root, "side.txt", "side\n", "side");
    let side_tip = head_id(&repo);
    switch_to(&repo, &main_ref);
    review_head(&repo).merge_ref(&mut repo, &side_tip).unwrap();

    let head = commit_info(&repo, "HEAD").unwrap();
    assert_eq!(head.parents.len(), 2);
    let details = commit_details(repo.workdir(), &head.id).unwrap();
    let paths: Vec<_> = details
        .files
        .iter()
        .map(|file| file.path.as_str())
        .collect();
    assert_eq!(paths, vec!["side.txt"]);
    let patch = commit_file_diff(
        repo.workdir(),
        &head.id,
        "side.txt",
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    assert!(patch
        .lines
        .iter()
        .any(|line| line.kind == "add" && line.content == "side"));
    assert!(commit_file_diff(
        repo.workdir(),
        &head.id,
        "main.txt",
        false,
        &ReadProcesses::default()
    )
    .unwrap()
    .lines
    .is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn commit_details_preserve_wrapped_subjects_and_message_paragraphs() {
    let (root, repo) = temp_repo();
    let message = "feat: describe navigation\ncontinued subject\n\n- Keep indentation\n  on this line\n\nFinal paragraph.";
    commit_file(&repo, &root, "navigation.txt", "routes\n", message);
    let details = commit_details(repo.workdir(), "HEAD").unwrap();
    assert_eq!(details.message, message);
    let patch = commit_file_diff(
        repo.workdir(),
        "HEAD",
        "navigation.txt",
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    assert!(patch
        .lines
        .iter()
        .any(|line| line.kind == "add" && line.content == "routes"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn checked_refs_distinguish_unborn_and_detached_heads_from_failed_reads() {
    let (root, repo) = temp_repo();
    assert_eq!(repo::checked_revision(&repo, "HEAD").unwrap(), None);
    assert!(repo::checked_branch(&repo).unwrap().is_some());
    fs::write(root.join("note"), "keep").unwrap();
    stage_paths(&repo, &["note".into()]).unwrap();
    unstage_paths(&repo, &["note".into()]).unwrap();
    assert!(status_snapshot(&repo).unwrap().staged.is_empty());
    assert_eq!(fs::read(root.join("note")).unwrap(), b"keep");

    initial_commit(&root);
    let id = head_id(&repo);
    run_git_stdout(&root, &["checkout", "--detach", "--quiet", &id]).unwrap();
    assert_eq!(repo::checked_revision(&repo, "HEAD").unwrap(), Some(id));
    assert_eq!(repo::checked_branch(&repo).unwrap(), None);
    fs::remove_dir_all(root).unwrap();
    assert!(repo::checked_revision(&repo, "HEAD").is_err());
    assert!(repo::checked_branch(&repo).is_err());
}

#[test]
fn discard_restores_tracked_and_removes_new_files() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "tracked.txt", "base\n", "base");
    commit_file(&repo, &root, "odd[1].txt", "base\n", "odd");
    fs::write(root.join("tracked.txt"), "changed\n").unwrap();
    fs::write(root.join("odd[1].txt"), "changed\n").unwrap();
    fs::write(root.join("staged-new.txt"), "new\n").unwrap();
    fs::write(root.join("untracked.txt"), "loose\n").unwrap();
    stage_paths(&repo, &["tracked.txt".into(), "staged-new.txt".into()]).unwrap();

    discard_paths(
        &repo,
        &[
            "tracked.txt".into(),
            "odd[1].txt".into(),
            "staged-new.txt".into(),
            "untracked.txt".into(),
        ],
    )
    .unwrap();

    let read = |name: &str| {
        fs::read_to_string(root.join(name))
            .unwrap()
            .replace("\r\n", "\n")
    };
    assert_eq!(read("tracked.txt"), "base\n");
    assert_eq!(read("odd[1].txt"), "base\n");
    assert!(!root.join("staged-new.txt").exists());
    assert!(!root.join("untracked.txt").exists());
    let status = status_from_git(repo.workdir()).unwrap();
    assert!(status.staged.is_empty(), "{:?}", status.staged);
    assert!(status.unstaged.is_empty(), "{:?}", status.unstaged);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn safe_repo_path_rejects_escapes() {
    assert_eq!(
        safe_repo_path("src\\main.rs").unwrap(),
        if cfg!(windows) {
            "src/main.rs"
        } else {
            "src\\main.rs"
        }
    );
    assert_eq!(safe_repo_path("/src/").unwrap(), "src");
    assert!(safe_repo_path("../secret").is_err());
    assert!(safe_repo_path("a/./b").is_err());
    if cfg!(windows) {
        assert!(safe_repo_path("C:/Windows/win.ini").is_err());
        assert!(safe_repo_path("C:foo").is_err());
        assert!(safe_repo_path("file.txt:stream").is_err());
    }
}

#[test]
fn unstaging_an_edited_new_file_preserves_its_worktree_contents() {
    let (root, repo) = temp_repo();
    fs::write(root.join("new.txt"), "staged\n").unwrap();
    stage_paths(&repo, &["new.txt".to_string()]).unwrap();
    fs::write(root.join("new.txt"), "edited after staging\n").unwrap();

    unstage_paths(&repo, &["new.txt".to_string()]).unwrap();

    assert_eq!(
        fs::read_to_string(root.join("new.txt")).unwrap(),
        "edited after staging\n"
    );
    let status = status_snapshot(&repo).unwrap();
    assert!(status.staged.is_empty());
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].kind, "untracked");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn discarding_an_untracked_symlink_preserves_its_target() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "target.txt", "keep this\n", "base");
    let link = root.join("link.txt");
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("target.txt"), &link).unwrap();
    #[cfg(windows)]
    if let Err(err) = std::os::windows::fs::symlink_file(root.join("target.txt"), &link) {
        if err.raw_os_error() == Some(1314) {
            eprintln!("Skipping symlink test: Windows symlink privileges are unavailable");
            let _ = fs::remove_dir_all(&root);
            return;
        }
        panic!("Could not create test symlink: {err}");
    }

    discard_paths(&repo, &["link.txt".to_string()]).unwrap();

    assert_eq!(
        fs::read_to_string(root.join("target.txt")).unwrap(),
        "keep this\n"
    );
    assert!(fs::symlink_metadata(&link).is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn discarding_a_directory_keeps_siblings_and_rejects_parent_traversal() {
    let (root, repo) = temp_repo();
    fs::create_dir_all(root.join("loose").join("nested")).unwrap();
    fs::create_dir_all(root.join("loose-other")).unwrap();
    fs::write(
        root.join("loose").join("nested").join("remove.txt"),
        "remove\n",
    )
    .unwrap();
    fs::write(root.join("loose-other").join("keep.txt"), "keep\n").unwrap();

    assert!(discard_paths(&repo, &["../outside.txt".to_string()]).is_err());
    discard_paths(&repo, &["loose".to_string()]).unwrap();

    assert!(!root.join("loose").exists());
    assert_eq!(
        fs::read_to_string(root.join("loose-other").join("keep.txt")).unwrap(),
        "keep\n"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn discard_preflights_all_paths_and_preserves_case_aliases() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "Tracked.txt", "keep\n", "base");
    config_set_local(&repo, "core.ignorecase", "true").unwrap();
    fs::write(root.join("loose"), "keep this until validated").unwrap();
    fs::write(root.join("Tracked.txt"), "edited\n").unwrap();
    assert!(discard_paths(&repo, &["loose".into(), "tracked.txt".into()]).is_err());
    assert!(root.join("loose").is_file());
    assert_eq!(fs::read(root.join("Tracked.txt")).unwrap(), b"edited\n");
    assert!(discard_paths(&repo, &["loose".into(), "../outside".into()]).is_err());
    assert!(root.join("loose").is_file());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn discard_handles_overlapping_paths_and_literal_names_in_one_selection() {
    let (root, repo) = temp_repo();
    config_set_local(&repo, "core.autocrlf", "false").unwrap();
    fs::create_dir(root.join("dir")).unwrap();
    commit_file(&repo, &root, "dir/keep", "base\n", "base");
    fs::write(root.join("dir/keep"), "edit\n").unwrap();
    for file in ["dir/item[1]", "dir/item1", "dir/staged"] {
        fs::write(root.join(file), "new").unwrap();
    }
    stage_paths(&repo, &["dir/staged".into()]).unwrap();
    discard_paths(
        &repo,
        &["dir".into(), "dir/item[1]".into(), "dir/staged".into()],
    )
    .unwrap();
    assert_eq!(fs::read(root.join("dir/keep")).unwrap(), b"base\n");
    assert!(root.join("dir/item1").is_file());
    assert!(!root.join("dir/item[1]").exists());
    assert!(!root.join("dir/staged").exists());
    assert!(status_snapshot(&repo).unwrap().staged.is_empty());
    let _ = fs::remove_dir_all(root);
}

#[cfg(windows)]
#[test]
fn clearing_readonly_on_a_symlink_does_not_change_its_target() {
    let (root, _) = temp_repo();
    let target = root.join("target.txt");
    let link = root.join("link.txt");
    fs::write(&target, "keep\n").unwrap();
    if let Err(err) = std::os::windows::fs::symlink_file(&target, &link) {
        if err.raw_os_error() == Some(1314) {
            eprintln!("Skipping symlink test: Windows symlink privileges are unavailable");
            let _ = fs::remove_dir_all(&root);
            return;
        }
        panic!("Could not create test symlink: {err}");
    }
    let original_permissions = fs::metadata(&target).unwrap().permissions();
    let mut readonly = original_permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&target, readonly).unwrap();

    let result = clear_readonly(&link);
    let target_stayed_readonly = fs::metadata(&target).unwrap().permissions().readonly();
    fs::set_permissions(&target, original_permissions).unwrap();

    result.unwrap();
    assert!(target_stayed_readonly);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn pathspec_chunks_split_long_lists() {
    let paths: Vec<String> = (0..3000).map(|n| format!("dir/file-{n:05}.txt")).collect();
    let chunks = pathspec_chunks(&paths);
    assert!(chunks.len() > 1);
    assert_eq!(
        chunks.iter().map(|chunk| chunk.len()).sum::<usize>(),
        paths.len()
    );
    assert!(pathspec_chunks(&[]).is_empty());
}

#[test]
fn stash_actions_distinguish_reflog_entries_for_the_same_commit() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    for message in ["original", "unrelated"] {
        fs::write(root.join("file.txt"), message).unwrap();
        stash_save(&mut repo, message, false, &[]).unwrap();
    }
    let original = list_stashes(&repo).unwrap().remove(1);
    run_git_stdout(&root, &["stash", "store", "-m", "copy", &original.id]).unwrap();
    let copy = list_stashes(&repo).unwrap().remove(0);
    assert_eq!(original.id, copy.id);
    assert_ne!(original.entry_id, copy.entry_id);

    stash_drop(&mut repo, &original.entry_id).unwrap();
    let remaining = list_stashes(&repo).unwrap();
    assert_eq!(remaining.len(), 2);
    assert_eq!(remaining[0].message, "copy");
    assert!(stash_pop(&mut repo, &original.entry_id).is_err());
    assert_eq!(workdir_text(&root, "file.txt"), "base\n");
    assert_eq!(list_stashes(&repo).unwrap().len(), 2);
    stash_pop(&mut repo, &copy.entry_id).unwrap();
    assert_eq!(workdir_text(&root, "file.txt"), "original");
    assert_eq!(list_stashes(&repo).unwrap().len(), 1);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stash_actions_follow_the_id_after_indexes_shift() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    fs::write(root.join("file.txt"), "first\n").unwrap();
    stash_save(&mut repo, "first", false, &[]).unwrap();
    let first = list_stashes(&repo).unwrap()[0].entry_id.clone();
    fs::write(root.join("file.txt"), "second\n").unwrap();
    stash_save(&mut repo, "second", false, &[]).unwrap();

    // "first" is now stash@{1}; dropping by id must not touch "second".
    stash_drop(&mut repo, &first).unwrap();
    let left = list_stashes(&repo).unwrap();
    assert_eq!(left.len(), 1);
    assert!(left[0].message.contains("second"), "{:?}", left[0].message);
    assert!(stash_apply(&mut repo, &first).is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn file_history_follows_a_rename() {
    let (root, repo) = temp_repo();
    commit_file(
        &repo,
        &root,
        "old.txt",
        "one\ntwo\nthree\nfour\n",
        "add old",
    );
    commit_file(
        &repo,
        &root,
        "old.txt",
        "one\ntwo\nthree\nfour\nfive\n",
        "edit old",
    );
    run_git_stdout(&root, &["mv", "old.txt", "new name.txt"]).unwrap();
    run_git_stdout(&root, &["commit", "-q", "-m", "rename"]).unwrap();

    let history = FileHistory::open(&repo, "new name.txt").unwrap();
    let commits = history.page(10, 0).unwrap();
    let seen: Vec<_> = commits
        .iter()
        .map(|commit| {
            (
                commit.summary.as_str(),
                commit.path.as_deref().unwrap_or(""),
            )
        })
        .collect();
    assert_eq!(
        seen,
        vec![
            ("rename", "new name.txt"),
            ("edit old", "old.txt"),
            ("add old", "old.txt")
        ]
    );
    assert_eq!(history.page(1, 0).unwrap()[0].id, commits[0].id);
    let paged = history.page(1, 1).unwrap();
    assert_eq!(paged[0].path.as_deref(), Some("old.txt"));
    history.expire(Duration::ZERO);
    commit_file(&repo, &root, "new name.txt", "later", "another commit");
    assert_eq!(history.page(1, 2).unwrap()[0].id, commits[2].id);
    assert!(history.page(1, 3).unwrap().is_empty());
    tauri::Resource::close(history.clone());
    assert!(history.page(1, 0).unwrap_err().is_cancelled());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn file_history_adds_only_missing_first_page_pins_without_expanding_the_commit() {
    let (root, repo) = temp_repo();
    let path = "notes.txt";
    commit_file(&repo, &root, path, "base", "First revision\n\nMessage body");
    let first = head_id(&repo);
    commit_file(&repo, &root, path, "edit", "Edit notes");
    let tip = head_id(&repo);
    let history = FileHistory::open(&repo, path).unwrap();
    let recent = history.page_with_pin(1, 0, Some(&tip)).unwrap();
    let selected = history.page_with_pin(1, 0, Some(&first)).unwrap();
    let next = history.page_with_pin(1, 1, Some(&tip)).unwrap();
    let invalid = history.page_with_pin(1, 0, Some("--all"));
    tauri::Resource::close(history.clone());
    let cancelled = history.page_with_pin(1, 0, Some(&first));
    fs::remove_dir_all(root).unwrap();
    assert!(recent.pinned.is_none());
    assert_eq!(selected.commits.len(), 1);
    assert_eq!(selected.commits[0].id, tip);
    let pin = selected.pinned.unwrap();
    assert_eq!(pin.id, first);
    assert_eq!(pin.summary, "First revision");
    assert!(pin.body.is_empty());
    assert!(pin.path.is_none());
    assert!(next.pinned.is_none());
    assert_eq!(next.commits[0].id, pin.id);
    assert_eq!(next.commits[0].path.as_deref(), Some(path));
    assert!(invalid.is_err());
    assert!(matches!(cancelled, Err(error) if error.is_cancelled()));
}

#[test]
fn file_history_jumps_across_renames_and_rewinds_at_the_original_tip() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "first.txt", "original\n", "first");
    for (from, to) in [("first.txt", "second.txt"), ("second.txt", "third.txt")] {
        run_git_stdout(&root, &["mv", "--", from, to]).unwrap();
        run_git_stdout(&root, &["commit", "-q", "-m", to]).unwrap();
    }
    commit_file(&repo, &root, "third.txt", "edited\n", "edit");
    let reader = FileHistory::open(&repo, "third.txt").unwrap();
    let tip = reader.page(1, 0).unwrap();
    commit_file(&repo, &root, "third.txt", "later\n", "new tip");
    let oldest = reader.page(1, 3).unwrap();
    let previous = reader.page(1, 2).unwrap();
    let again = reader.page(1, 0).unwrap();
    let past_end = reader.page(1, 10).unwrap();
    tauri::Resource::close(reader);
    fs::remove_dir_all(root).unwrap();
    assert_eq!(oldest[0].path.as_deref(), Some("first.txt"));
    assert_eq!(previous[0].path.as_deref(), Some("second.txt"));
    assert_eq!(again[0].id, tip[0].id);
    assert!(past_end.is_empty());
}

#[test]
fn blame_skips_binary_and_oversized_files_and_honors_closed_previews() {
    let (root, repo) = temp_repo();
    fs::write(root.join("image.bin"), [1, 0, 2]).unwrap();
    fs::write(
        root.join("large.txt"),
        vec![b'x'; MAX_TEXT_BYTES as usize + 1],
    )
    .unwrap();
    for name in ["image.bin", "large.txt"] {
        let (file, reader) = FileBlame::preview(&repo, name).unwrap();
        assert!(file.binary && reader.is_none());
    }
    fs::write(root.join("file.txt"), "text").unwrap();
    let reader = Arc::new(FileBlame::preview(&repo, "file.txt").unwrap().1.unwrap());
    tauri::Resource::close(reader.clone());
    assert!(reader.read().unwrap_err().is_cancelled());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn blame_of_a_file_not_in_head_is_empty_but_other_failures_surface() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "tracked.txt", "a\n", "base");
    fs::write(root.join("loose.txt"), "b\n").unwrap();
    assert!(FileBlame::preview(&repo, "loose.txt")
        .unwrap()
        .1
        .unwrap()
        .read()
        .unwrap()
        .is_empty());
    assert_eq!(
        FileBlame::preview(&repo, "tracked.txt")
            .unwrap()
            .1
            .unwrap()
            .read()
            .unwrap()
            .len(),
        1
    );
    fs::create_dir_all(root.join("dir")).unwrap();
    assert!(FileBlame::preview(&repo, "../outside.txt").is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn editing_a_staged_rename_keeps_the_source_only_on_the_index_side() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "old.txt", "original\n", "base");
    run_git_stdout(&root, &["mv", "old.txt", "new.txt"]).unwrap();
    fs::write(root.join("new.txt"), "modified\n").unwrap();
    let status = status_snapshot(&repo).unwrap();
    fs::remove_dir_all(root).unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].kind, "renamed");
    assert_eq!(status.staged[0].old_path.as_deref(), Some("old.txt"));
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].kind, "modified");
    assert_eq!(status.unstaged[0].path, "new.txt");
    assert!(status.unstaged[0].old_path.is_none());
}

#[test]
fn porcelain_keeps_filename_whitespace_and_skips_ignored_entries() {
    let status = parse_porcelain(b"!! ignored\0CM  new\tfile\0old\nname\0?? next\nname\0").unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].kind, "copied");
    assert_eq!(status.staged[0].path, " new\tfile");
    assert_eq!(status.staged[0].old_path.as_deref(), Some("old\nname"));
    assert_eq!(status.unstaged.len(), 2);
    assert!(status.unstaged[0].old_path.is_none());
    assert_eq!(status.unstaged[1].path, "next\nname");
}

#[test]
fn git_status_and_diff_reject_lossy_action_paths_in_both_rename_positions() {
    for invalid in [
        &b"?? name-\xff.txt\0?? name-\xef\xbf\xbd.txt\0"[..],
        b"R  new\0old-\xff\0",
        b"C  new-\xff\0old\0",
    ] {
        assert!(parse_porcelain(invalid).is_err());
    }
    for invalid in [
        &b"M\0file-\xff\0"[..],
        b"R100\0old-\xff\0new\0",
        b"C099\0old\0new-\xff\0",
    ] {
        assert!(parse_name_status_z(invalid).is_err());
    }
    let valid = "name-\u{fffd}.txt";
    assert_eq!(
        parse_porcelain(format!("?? {valid}\0").as_bytes())
            .unwrap()
            .unstaged[0]
            .path,
        valid
    );
    assert_eq!(
        parse_name_status_z(format!("M\0{valid}\0").as_bytes()).unwrap()[0].path,
        valid
    );
}

#[cfg(unix)]
#[test]
fn git_status_does_not_redirect_an_index_path_to_a_real_replacement_character() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file", "base\n", "base");
    let blob = run_git_stdout(&root, &["rev-parse", "HEAD:file"]).unwrap();
    let mut entry = format!("100644 {}\t", std::str::from_utf8(&blob).unwrap().trim()).into_bytes();
    entry.extend_from_slice(b"name-\xff.txt\0");
    run_git_input(&root, &["update-index", "-z", "--index-info"], &entry).unwrap();
    let real = root.join("name-\u{fffd}.txt");
    fs::write(&real, b"keep").unwrap();
    let status = status_snapshot(&repo);
    let files = run_git_stdout(&root, &["diff", "--cached", "--name-status", "-z"]).unwrap();
    let search = FileSearchIndex::new(repo).page("name-", 1).unwrap();
    assert_eq!(fs::read(real).unwrap(), b"keep");
    let _ = fs::remove_dir_all(root);
    assert!(status.is_err());
    assert!(parse_name_status_z(&files).is_err());
    assert_eq!(search.hits.len(), 1);
    assert_eq!(search.hits[0].path, "name-\u{fffd}.txt");
}

#[test]
fn git_status_and_diff_reject_incomplete_paths_instead_of_reporting_partial_changes() {
    for truncated in [
        &b" M ok\0 M"[..],
        b" M missing-terminator",
        b"R  new\0",
        b"C  new\0\0",
        b" M \0",
        b" M:missing-space\0",
    ] {
        assert!(parse_porcelain(truncated).is_err(), "{truncated:?}");
    }
    for truncated in [
        &b"M\0ok\0M\0"[..],
        b"R100\0old\0",
        b"C100\0old\0\0",
        b"M\0missing-terminator",
    ] {
        assert!(parse_name_status_z(truncated).is_err(), "{truncated:?}");
    }
}

#[test]
fn worktree_rename_and_copy_consume_the_source_before_the_next_status() {
    let status =
        parse_porcelain(b" R moved.txt\0first.txt\0 C copy.txt\0original.txt\0 M second.txt\0")
            .unwrap();
    assert!(status.staged.is_empty());
    let files: Vec<_> = status
        .unstaged
        .iter()
        .map(|file| {
            (
                file.kind.as_str(),
                file.path.as_str(),
                file.old_path.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        files,
        vec![
            ("renamed", "moved.txt", Some("first.txt")),
            ("copied", "copy.txt", Some("original.txt")),
            ("modified", "second.txt", None),
        ]
    );
}

#[test]
fn porcelain_status_splits_staged_unstaged_renames_and_conflicts() {
    let raw = b" M a.txt\0M  b.txt\0MM c.txt\0R  new.txt\0old.txt\0?? dir/u.txt\0UU both.txt\0AA added.txt\0 D gone.txt\0";
    let status = parse_porcelain(raw).unwrap();
    let staged: Vec<_> = status
        .staged
        .iter()
        .map(|file| {
            (
                file.path.as_str(),
                file.old_path.as_deref(),
                file.kind.as_str(),
            )
        })
        .collect();
    assert_eq!(
        staged,
        vec![
            ("b.txt", None, "modified"),
            ("c.txt", None, "modified"),
            ("new.txt", Some("old.txt"), "renamed"),
        ]
    );
    let unstaged: Vec<_> = status
        .unstaged
        .iter()
        .map(|file| (file.path.as_str(), file.kind.as_str()))
        .collect();
    assert_eq!(
        unstaged,
        vec![
            ("a.txt", "modified"),
            ("c.txt", "modified"),
            ("dir/u.txt", "untracked"),
            ("both.txt", "conflicted"),
            ("added.txt", "conflicted"),
            ("gone.txt", "deleted"),
        ]
    );
}

#[cfg(unix)]
#[test]
fn status_and_search_keep_literal_backslashes_through_file_actions() {
    let (root, repo) = temp_repo();
    config_set_local(&repo, "core.autocrlf", "false").unwrap();
    let literal = r"dir\note.txt";
    let nested = "dir/note.txt";
    fs::create_dir(root.join("dir")).unwrap();
    for path in [literal, nested] {
        fs::write(root.join(path), "base\n").unwrap();
    }
    stage_paths(&repo, &[literal.into(), nested.into()]).unwrap();
    run_git_stdout(&root, &["commit", "-m", "Add both files"]).unwrap();
    fs::write(root.join(literal), "literal edit\n").unwrap();
    fs::write(root.join(nested), "nested edit\n").unwrap();

    let status = status_snapshot(&repo).unwrap();
    let selected = status
        .unstaged
        .iter()
        .find(|file| file.path == literal)
        .unwrap();
    assert!(status.unstaged.iter().any(|file| file.path == nested));
    let search = FileSearchIndex::new(repo.clone())
        .page("note.txt", 1)
        .unwrap();
    assert!(search.hits.iter().any(|hit| hit.path == literal));
    assert!(search.hits.iter().any(|hit| hit.path == nested));
    let diff = workdir_diff(
        &repo,
        &selected.path,
        WorkdirSource::Unstaged,
        false,
        &ReadProcesses::default(),
    )
    .unwrap()
    .diff;
    assert_eq!(diff.path, literal);
    assert!(diff.lines.iter().any(|line| line.content == "literal edit"));

    stage_paths(&repo, std::slice::from_ref(&selected.path)).unwrap();
    let status = status_snapshot(&repo).unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, literal);
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].path, nested);
    discard_paths(&repo, std::slice::from_ref(&status.staged[0].path)).unwrap();
    assert_eq!(fs::read(root.join(literal)).unwrap(), b"base\n");
    assert_eq!(fs::read(root.join(nested)).unwrap(), b"nested edit\n");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn comparison_endpoints_peel_tags_and_support_relative_and_message_revisions() {
    let (root, repo) = sha256_repo();
    commit_file(&repo, root.path(), "note.txt", "base\n", "Initial notes");
    let first = head_id(&repo);
    run_git_stdout(
        root.path(),
        &[
            "-c",
            "tag.gpgSign=false",
            "tag",
            "-a",
            "baseline",
            "-m",
            "Base",
        ],
    )
    .unwrap();
    commit_file(&repo, root.path(), "note.txt", "updated\n", "Update notes");
    let last = head_id(&repo);
    for (base, head) in [
        ("HEAD~", "HEAD"),
        (" refs/tags/baseline ", &last[..14]),
        (":/Initial notes", "HEAD^{/Update notes}"),
        ("HEAD^{/In..ial notes}", ":/Up..te notes"),
    ] {
        let pair = repo::comparison_commits(&repo, base, head).unwrap();
        assert_eq!(pair.0, first);
        assert_eq!(pair.1, last);
        let root = peel_commit(&repo, base).unwrap();
        assert_eq!(root.id, first);
        assert!(root.parents.is_empty());
        let child = peel_commit(&repo, head).unwrap();
        assert_eq!(child.id, last);
        assert_eq!(child.parents, std::slice::from_ref(&first));
    }
    let pair = repo::comparison_commits(&repo, "HEAD", "HEAD").unwrap();
    assert_eq!(pair.0, pair.1);
}

#[test]
fn single_commit_actions_reject_revision_sets_before_moving_head() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file", "one\n", "One");
    commit_file(&repo, &root, "file", "two\n", "Two");
    commit_file(&repo, &root, "file", "three\n", "Three");
    let before = head_id(&repo);
    let details = commit_info(&repo, "HEAD~2..HEAD~1");
    let expected = review_head(&repo);
    let reset = reset_to_commit(&mut repo, "HEAD~2..HEAD~1", "soft", &expected);
    let after = head_id(&repo);
    let invalid = ["HEAD^!", "HEAD^@", "HEAD^-", "HEAD^{tree}", "--all", ""];
    let accepted: Vec<_> = invalid
        .into_iter()
        .filter(|spec| peel_commit(&repo, spec).is_ok())
        .collect();
    fs::remove_dir_all(root).unwrap();
    assert!(details.is_err() && reset.is_err());
    assert_eq!(before, after);
    assert!(accepted.is_empty(), "{accepted:?}");
}

#[test]
fn comparison_requires_exactly_two_commit_revisions() {
    let (root, repo) = sha256_repo();
    commit_file(&repo, root.path(), "note.txt", "content\n", "Initial notes");
    for invalid in [
        "",
        "unknown",
        "HEAD^{tree}",
        "HEAD:note.txt",
        "HEAD..HEAD",
        "HEAD\nHEAD",
        "--all",
    ] {
        assert!(
            repo::comparison_commits(&repo, "HEAD", invalid).is_err(),
            "{invalid}"
        );
        assert!(
            repo::comparison_commits(&repo, invalid, "HEAD").is_err(),
            "{invalid}"
        );
    }
}

#[test]
#[ignore = "measures parent lookups with long commit messages"]
fn bench_commit_parents() {
    let (root, repo) = temp_repo();
    let message = format!("Notes\n\n{}", "detail\n".repeat(40_000));
    commit_file(&repo, &root, "note.txt", "base\n", "Base");
    let base = head_id(&repo);
    commit_file(&repo, &root, "note.txt", "changed\n", &message);
    let start = std::time::Instant::now();
    for _ in 0..20 {
        let commit = peel_commit(&repo, "HEAD").unwrap();
        assert_eq!(commit.parents, std::slice::from_ref(&base));
    }
    eprintln!("Read 20 sets of parents in {:?}", start.elapsed());
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "measures local comparison lookups with long commit messages"]
fn bench_comparison_lookups() {
    let (root, repo) = temp_repo();
    let message = format!("Update notes\n\n{}", "detail\n".repeat(40_000));
    commit_file(&repo, &root, "note.txt", "base\n", &message);
    commit_file(&repo, &root, "note.txt", "changed\n", &message);
    let start = std::time::Instant::now();
    for _ in 0..20 {
        let files = compare_files(&repo, "HEAD~", "HEAD").unwrap();
        assert_eq!(files.len(), 1);
    }
    eprintln!("Compared 20 revision pairs in {:?}", start.elapsed());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn revision_comparison_shows_only_the_edit_inside_a_rename() {
    let (root, repo) = temp_repo();
    let original = numbered_lines(30);
    commit_file(&repo, &root, "old name.txt", &original, "base");
    let base = head_id(&repo);
    run_git_stdout(&root, &["mv", "old name.txt", "new name.txt"]).unwrap();
    commit_file(
        &repo,
        &root,
        "new name.txt",
        &original.replace("line 9\n", "edited\n"),
        "rename",
    );
    let files = compare_files(&repo, &base, "HEAD").unwrap();
    let file = &files[0];
    let diff = compare_file_diff(
        &repo,
        &base,
        "HEAD",
        &file.path,
        file.old_path.as_deref(),
        false,
        &ReadProcesses::default(),
    );
    let stale = compare_file_diff(
        &repo,
        &base,
        "HEAD",
        &file.path,
        Some("obsolete.txt"),
        false,
        &ReadProcesses::default(),
    );
    fs::remove_dir_all(root).unwrap();
    assert!(stale.is_err());
    assert_eq!(files.len(), 1);
    assert_eq!(file.old_path.as_deref(), Some("old name.txt"));
    let diff = diff.unwrap();
    assert_eq!(diff.path, file.path);
    assert_eq!(diff.old_path, file.old_path);
    let changes = diff
        .lines
        .iter()
        .filter(|line| matches!(line.kind.as_str(), "add" | "delete"))
        .map(|line| line.content.as_str())
        .collect::<Vec<_>>();
    assert_eq!(changes, ["line 9", "edited"]);
}

#[test]
fn staged_rename_is_listed_under_its_new_name() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "old.txt", "one\ntwo\nthree\nfour\n", "base");
    run_git_stdout(&root, &["mv", "old.txt", "new.txt"]).unwrap();
    let status = status_from_git(&root).unwrap();
    assert_eq!(status.staged.len(), 1, "{:?}", status.staged);
    assert_eq!(status.staged[0].path, "new.txt");
    assert_eq!(status.staged[0].old_path.as_deref(), Some("old.txt"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn git_log_parser_reads_fields_and_parents() {
    let raw = b"aaaaaaa1\0aaaaaaa\0Merge side\0Ann\0ann@x\x001700000000\0bbbbbbb1 ccccccc1\n\
                bbbbbbb1\0bbbbbbb\0Root\0Bob\0bob@x\x001600000000\0\n";
    let commits: Vec<_> = raw
        .split(|&byte| byte == b'\n')
        .filter_map(|row| parse_log_row(row, None, &HashMap::new()))
        .collect();
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].summary, "Merge side");
    assert_eq!(commits[0].parents, vec!["bbbbbbb1", "ccccccc1"]);
    assert_eq!(commits[0].timestamp, 1_700_000_000);
    assert!(commits[1].parents.is_empty());
}

#[test]
fn diff_blame_tracks_index_offsets_and_history_after_rename() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "old.txt", "first\nlast\n", "original");
    let original = head_id(&repo);
    run_git_stdout(&root, &["mv", "--", "old.txt", "current.txt"]).unwrap();
    run_git_stdout(&root, &["commit", "-q", "-m", "rename"]).unwrap();
    let source = FileSource::Commit {
        oid: head_id(&repo),
        path: "current.txt".into(),
        old_path: Some("old.txt".into()),
    };
    for before in [true, false] {
        let reader = FileBlame::diff_side(&repo, source.clone(), before)
            .unwrap()
            .unwrap();
        assert_eq!(reader.read().unwrap()[0].commit_id, original);
    }
    fs::write(root.join("current.txt"), "added\nfirst\nlast\n").unwrap();
    run_git_stdout(&root, &["add", "current.txt"]).unwrap();
    fs::write(root.join("current.txt"), "last\n").unwrap();
    for staged in [false, true] {
        let source = FileSource::Workdir {
            path: "current.txt".into(),
            staged,
        };
        let reader = FileBlame::diff_side(&repo, source, true).unwrap().unwrap();
        let hunks = reader.read().unwrap();
        assert_eq!(hunks[0].start, if staged { 0 } else { 1 });
        assert_eq!(hunks[0].commit_id, original);
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn blame_recovers_the_historical_filename_for_disjoint_lines_after_a_rename() {
    let (root, repo) = temp_repo();
    let original = "naïve sample.txt";
    let current = "current.txt";
    config_set_local(&repo, "core.quotePath", "true").unwrap();
    commit_file(&repo, &root, original, "first\nmiddle\nlast\n", "original");
    let id = head_id(&repo);
    run_git_stdout(&root, &["mv", "--", original, current]).unwrap();
    run_git_stdout(&root, &["commit", "-q", "-m", "rename"]).unwrap();
    commit_file(
        &repo,
        &root,
        current,
        "first\nedited\nlast\n",
        "edit middle",
    );
    let (_, blame) = FileBlame::preview(&repo, current).unwrap();
    let hunks = blame.unwrap().read().unwrap();
    let names = hunks
        .iter()
        .map(|hunk| hunk.path.as_deref())
        .collect::<Vec<_>>();
    let lookup = names.first().copied().flatten().unwrap_or(current);
    let diff = commit_file_diff(&root, &id, lookup, false, &ReadProcesses::default()).unwrap();
    fs::remove_dir_all(root).unwrap();
    assert_eq!(names, [Some(original), None, Some(original)]);
    assert_eq!(hunks[2].commit_id, id);
    assert!(diff.lines.iter().any(|line| line.content == "last"));
    assert!(serde_json::to_value(&hunks[1])
        .unwrap()
        .get("path")
        .is_none());
}

#[test]
fn blame_parser_rejects_ambiguous_historical_paths() {
    let parse = |filename: &[u8]| {
        let mut raw = format!("{} 1 1 1\nauthor Example\nfilename ", "a".repeat(40)).into_bytes();
        raw.extend_from_slice(filename);
        raw.extend_from_slice(b"\n\tline-\xff\n");
        parse_blame_porcelain(raw.as_slice(), "new")
    };
    for path in [
        &b"old-\xff"[..],
        br#""old-\377""#,
        br#""old-\400""#,
        br#""old"#,
    ] {
        assert!(parse(path).is_err());
    }
    let hunks = parse(br#""old-\357\277\275""#).unwrap();
    assert_eq!(hunks[0].path.as_deref(), Some("old-\u{fffd}"));
}

#[test]
fn blame_parser_merges_runs_and_skips_uncommitted_lines() {
    let first = "1".repeat(40);
    let second = "2".repeat(40);
    let zero = "0".repeat(40);
    let raw = format!(
        "{first} 1 1 2\nauthor Alice\nauthor-mail <a@x>\nauthor-time 100\nauthor-tz +0000\nsummary one\nfilename a.txt\n\tline one\n\
         {first} 2 2\n\tline two\n\
         {zero} 3 3 1\nauthor Not Committed Yet\nauthor-time 0\nfilename a.txt\n\tline three\n\
         {second} 4 4 1\nauthor Bob\nauthor-time 200\nfilename a.txt\n\tline four\n"
    );
    let hunks = parse_blame_porcelain(raw.as_bytes(), "a.txt").unwrap();
    assert!(hunks.iter().all(|hunk| hunk.path.is_none()));
    let seen: Vec<_> = hunks
        .iter()
        .map(|hunk| (hunk.start, hunk.count, hunk.author.as_str(), hunk.time))
        .collect();
    assert_eq!(seen, vec![(0, 2, "Alice", 100), (3, 1, "Bob", 200)]);
}

#[test]
fn blame_parser_counts_raw_source_lines_without_treating_them_as_metadata() {
    let id = "a".repeat(40);
    let other = "b".repeat(40);
    let mut input =
        format!("{id} 1 1 2\nauthor Example\nauthor-time 100\n\tauthor Someone Else\n{id} 2 2\n\t")
            .into_bytes();
    input.extend_from_slice(b"\xff\xfe\n");
    input.extend_from_slice(
        format!(
            "{other} 1 3 1\nauthor Other\nauthor-time 200\n\t\n\
             {id} 3 4 1\n\tauthor-time 300\n"
        )
        .as_bytes(),
    );
    let hunks =
        parse_blame_porcelain(BufReader::with_capacity(3, input.as_slice()), "new.txt").unwrap();
    assert_eq!(hunks.len(), 3);
    assert_eq!((hunks[0].start, hunks[0].count), (0, 2));
    assert_eq!(hunks[1].author, "Other");
    assert_eq!(hunks[2].start, 3);
    assert_eq!(hunks[2].commit_id, id);
    assert_eq!(hunks[2].author, "Example");
    assert_eq!(hunks[2].time, 100);
}

#[test]
fn blame_parser_keeps_author_names_that_start_with_metadata_words() {
    for author in ["mail author", "timely author", "tz author"] {
        let id = "1".repeat(40);
        let raw = format!(
            "{id} 1 1 1\nauthor {author}\nauthor-mail <alice@example.com>\nauthor-time 100\nauthor-tz +0000\nfilename a.txt\n\tline one\n\
             {id} 2 2\n\tline two\n"
        );
        let hunks = parse_blame_porcelain(raw.as_bytes(), "a.txt").unwrap();
        assert_eq!(hunks.len(), 1);
        assert_eq!(hunks[0].author, author);
        assert_eq!(hunks[0].time, 100);
        assert_eq!(hunks[0].count, 2);
    }
}

#[test]
fn page_membership_respects_changing_shallow_boundaries() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "first\n", "first");
    let first = head_id(&repo);
    commit_file(&repo, &root, "file.txt", "second\n", "second");
    let second = head_id(&repo);
    commit_file(&repo, &root, "file.txt", "third\n", "third");
    let third = head_id(&repo);

    let membership = || {
        page_membership(
            &ReadProcesses::default(),
            &repo,
            &BranchTips {
                head: Some(third.clone()),
                upstream: Some(second.clone()),
            },
            &[&first, &second, &third],
        )
        .unwrap()
    };
    let shallow = repo.commondir().join("shallow");
    fs::write(&shallow, format!("{third}\n")).unwrap();
    assert_eq!(membership()[&first], 2);
    fs::write(&shallow, format!("{second}\n")).unwrap();
    assert_eq!(membership()[&first], 0);
    fs::remove_file(&shallow).unwrap();
    let result = membership();
    assert_eq!((result[&first], result[&second], result[&third]), (3, 3, 1));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn page_membership_respects_repository_specific_replacements() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "first\n", "first");
    let first = head_id(&repo);
    commit_file(&repo, &root, "file.txt", "second\n", "second");
    let tip = head_id(&repo);
    assert_eq!(
        page_membership(
            &ReadProcesses::default(),
            &repo,
            &BranchTips {
                head: Some(tip.clone()),
                upstream: None
            },
            &[&first]
        )
        .unwrap()[&first],
        1
    );

    let (other_root, other_repo) = temp_repo();
    run_git_stdout(
        &other_root,
        &["fetch", "--no-tags", root.to_str().unwrap(), &tip],
    )
    .unwrap();
    run_git_stdout(&other_root, &["replace", "--graft", &tip]).unwrap();
    assert_eq!(
        page_membership(
            &ReadProcesses::default(),
            &other_repo,
            &BranchTips {
                head: Some(tip.clone()),
                upstream: None
            },
            &[&first]
        )
        .unwrap()[&first],
        0
    );
    assert_eq!(
        page_membership(
            &ReadProcesses::default(),
            &repo,
            &BranchTips {
                head: Some(tip.clone()),
                upstream: None
            },
            &[&first]
        )
        .unwrap()[&first],
        1
    );
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&other_root);
}

#[test]
fn name_status_parser_reads_renames_old_path_first() {
    let files = parse_name_status_z(b"M\0a.txt\0R100\0old.txt\0new.txt\0A\0img.png\0").unwrap();
    let seen: Vec<_> = files
        .iter()
        .map(|file| {
            (
                file.path.as_str(),
                file.old_path.as_deref(),
                file.kind.as_str(),
                file.binary,
            )
        })
        .collect();
    assert_eq!(
        seen,
        vec![
            ("a.txt", None, "modified", false),
            ("new.txt", Some("old.txt"), "renamed", false),
            ("img.png", None, "added", true),
        ]
    );
}

#[test]
fn default_history_includes_unreferenced_detached_head_but_respects_branch_filters() {
    let (root, repo) = temp_repo();
    assert!(commits(&repo, 10, 0, None, &[], |_| {}).unwrap().is_empty());
    commit_file(&repo, &root, "note", "base", "base");
    let base = head_id(&repo);
    branch_here(&repo, "saved");
    run_git_stdout(&root, &["switch", "--detach", "HEAD"]).unwrap();
    commit_file(&repo, &root, "note", "draft", "detached work");
    let detached = head_id(&repo);

    let rows = commits(&repo, 10, 0, None, &[], |_| {}).unwrap();
    let matches = commits(&repo, 10, 0, Some("detached"), &[], |_| {}).unwrap();
    let selected = commits(&repo, 10, 0, None, &["refs/heads/saved".into()], |_| {}).unwrap();
    fs::remove_dir_all(root).unwrap();

    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].id, detached);
    assert!(rows[0].refs.iter().any(|label| label.name == "HEAD"));
    assert!(rows.iter().all(|item| item.on_current_branch));
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].id, detached);
    assert_eq!(selected.len(), 1);
    assert_eq!(selected[0].id, base);
}

#[test]
fn history_reuses_labels_between_pages_and_reloads_them_on_restart() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "note", "base", "base");
    commit_file(&repo, &root, "note", "later", "later");
    let reader = HistoryReader::search();
    let page = |skip| {
        read_commits(&reader, &repo, 1, skip, None, &[], |_| {})
            .unwrap()
            .remove(0)
    };
    let head = page(0);
    run_git_stdout(&root, &["tag", "release", "HEAD^"]).unwrap();
    let before = page(1);
    assert_eq!(page(0).id, head.id);
    let after = page(1);
    tauri::Resource::close(reader);
    fs::remove_dir_all(root).unwrap();

    assert_eq!(before.id, after.id);
    assert!(!before.refs.iter().any(|label| label.name == "release"));
    assert!(after.refs.iter().any(|label| label.name == "release"));
}

#[test]
fn history_search_never_reuses_a_page_from_another_worktree() {
    let (one, first) = temp_repo();
    let (two, second) = temp_repo();
    for (root, repo, label) in [(&one, &first, "first"), (&two, &second, "second")] {
        for number in 1..=3 {
            let message = format!("{label} item {number}");
            commit_file(repo, root, "note", &message, &message);
        }
    }
    let reader = HistoryReader::search();
    let page =
        |repo: &Repository, skip| read_commits(&reader, repo, 1, skip, Some("item"), &[], |_| {});
    let start = page(&first, 0);
    let middle = page(&second, 1);
    let last = page(&first, 2);
    tauri::Resource::close(reader);
    fs::remove_dir_all(one).unwrap();
    fs::remove_dir_all(two).unwrap();

    assert_eq!(start.unwrap()[0].summary, "first item 3");
    let middle = middle.unwrap();
    assert_eq!(middle[0].summary, "second item 2");
    assert!(middle[0].on_current_branch);
    assert_eq!(last.unwrap()[0].summary, "first item 1");
}

#[test]
fn history_pages_are_contiguous_whether_or_not_the_stream_is_reused() {
    let (root, repo) = temp_repo();
    for n in 0..10 {
        commit_file(
            &repo,
            &root,
            "file.txt",
            &format!("{n}\n"),
            &format!("c{n}"),
        );
    }
    let page = |skip| {
        commits(&repo, 3, skip, None, &[], |_| {})
            .unwrap()
            .into_iter()
            .map(|commit| commit.summary)
            .collect::<Vec<_>>()
    };
    let mut seen = page(0);
    seen.extend(page(3));
    seen.extend(page(6));
    seen.extend(page(9));
    assert_eq!(
        seen,
        (0..10).rev().map(|n| format!("c{n}")).collect::<Vec<_>>()
    );
    // Out of order: the open stream is at 12, so this restarts and reads through.
    assert_eq!(page(3), vec!["c6", "c5", "c4"]);
    assert!(page(10).is_empty());
    retain_log_streams(&[]);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn history_keeps_selected_branches_and_upstreams_when_a_saved_branch_is_deleted() {
    let (root, repo) = temp_repo();
    run_git_stdout(&root, &["symbolic-ref", "HEAD", "refs/heads/unselected"]).unwrap();
    commit_file(&repo, &root, "base.txt", "base", "base change");
    let base = head_id(&repo);
    let tree = rev_parse(&repo, "HEAD^{tree}").unwrap();
    let refs = [
        ("refs/heads/work/feature/current", "local feature change"),
        ("refs/heads/stable", "local stable change"),
        (
            "refs/remotes/origin/work/feature/current",
            "remote feature change",
        ),
        ("refs/remotes/origin/stable", "remote stable change"),
    ];
    for (reference, message) in refs {
        let oid =
            run_git_stdout(&root, &["commit-tree", &tree, "-p", &base, "-m", message]).unwrap();
        run_git_stdout(
            &root,
            &[
                "update-ref",
                reference,
                std::str::from_utf8(&oid).unwrap().trim(),
            ],
        )
        .unwrap();
    }
    commit_file(&repo, &root, "unselected.txt", "extra", "unselected change");
    branch_here(&repo, "work/feature/retired");
    run_git_stdout(
        &root,
        &["update-ref", "-d", "refs/heads/work/feature/retired"],
    )
    .unwrap();

    let selections = [
        "work/feature/current",
        "stable",
        "work/feature/retired",
        "origin/work/feature/current",
        "origin/stable",
    ]
    .map(str::to_string);
    let mut expected = refs.map(|(_, subject)| subject).to_vec();
    expected.push("base change");
    expected.sort_unstable();
    for query in [None, Some("change")] {
        let rows = commits(&repo, 10, 0, query, &selections, |_| {}).unwrap();
        let mut subjects = rows
            .iter()
            .map(|commit| commit.summary.as_str())
            .collect::<Vec<_>>();
        subjects.sort_unstable();
        assert_eq!(subjects, expected);
    }

    let default = commits(&repo, 10, 0, None, &[], |_| {}).unwrap();
    let stale_only = commits(&repo, 10, 0, None, &selections[2..3], |_| {}).unwrap();
    assert_eq!(
        stale_only
            .iter()
            .map(|commit| &commit.id)
            .collect::<Vec<_>>(),
        default.iter().map(|commit| &commit.id).collect::<Vec<_>>(),
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn failed_history_command_surfaces_git_diagnostics_and_can_be_retried() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "base.txt", "base", "base");
    let missing_ref = "refs/heads/history-command-fixture";
    let mut request = prepare_history(&repo, Vec::new(), None, true, &mut |_| {}).unwrap();
    request.args = ["log", missing_ref, "--"].map(str::to_string).into();
    let error = log_page(
        &HistoryReader::for_root(repo.workdir()),
        &Arc::new(request),
        0,
        10,
    )
    .unwrap_err();
    assert!(error.to_string().contains(missing_ref), "{error}");
    let rows = commits(&repo, 10, 0, None, &[], |_| {}).unwrap();
    assert_eq!(rows[0].summary, "base");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_pages_preserve_divergent_and_merged_branch_membership() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "base", "base", "common");
    run_git_stdout(&root, &["checkout", "-b", "upstream"]).unwrap();
    commit_file(&repo, &root, "theirs", "theirs", "upstream only");
    run_git_stdout(&root, &["checkout", "-b", "work", "HEAD~1"]).unwrap();
    run_git_stdout(&root, &["branch", "--set-upstream-to", "upstream"]).unwrap();
    commit_file(&repo, &root, "ours", "ours", "local only");
    let check = |count: usize, revs: &[String]| {
        for skip in (0..count).chain([0, count - 1]) {
            let page = commits(&repo, 1, skip, None, revs, |_| {}).unwrap();
            let item = &page[0];
            for (tip, actual) in [
                ("HEAD", item.on_current_branch),
                ("upstream", item.on_tracking_branch),
            ] {
                let expected =
                    run_git_stdout(&root, &["merge-base", "--is-ancestor", &item.id, tip]).is_ok();
                assert_eq!(actual, expected, "{} on {tip}", item.summary);
            }
        }
    };
    check(3, &[]);
    check(2, &["upstream".into()]);
    run_git_stdout(
        &root,
        &["merge", "--no-ff", "-m", "merge upstream", "upstream"],
    )
    .unwrap();
    check(4, &[]);
    assert!(commits(&repo, 1, 4, None, &[], |_| {}).unwrap().is_empty());
    fs::remove_dir_all(root).unwrap();
}

/// `REBASERAVEN_BENCH_REPO=<path> cargo test bench_history_pages -- --ignored --nocapture`
#[test]
#[ignore]
fn bench_history_pages() {
    let Ok(path) = std::env::var("REBASERAVEN_BENCH_REPO") else {
        return;
    };
    let mut repo = open_at(Path::new(&path)).unwrap();
    for skip in [0, 80, 160, 240] {
        let started = std::time::Instant::now();
        let items = commits(&repo, 80, skip, None, &[], |_| {}).unwrap();
        println!(
            "skip={skip}: {} commits in {:?}",
            items.len(),
            started.elapsed()
        );
    }
    let started = std::time::Instant::now();
    snapshot(&mut repo).unwrap();
    println!("snapshot: {:?}", started.elapsed());
    let started = std::time::Instant::now();
    for _ in 0..50 {
        let repo = open_at(Path::new(&path)).unwrap();
        let _ = head_oid(&repo).unwrap();
    }
    println!("open + head: {:?} each", started.elapsed() / 50);
}

#[test]
fn follow_log_parser_rejects_invalid_paths_but_preserves_readable_metadata() {
    let parse = |fields: &[u8]| {
        let mut raw = b"\x1eaaaaaaa\0aaaaaaa\0edit-\xff\0A\0a@x\x001\0bbbbbbb\0\n".to_vec();
        raw.extend_from_slice(fields);
        file_history::FollowLog::new(raw.as_slice(), "new.txt").next_commit()
    };
    for fields in [
        &b"M\0a-\xff\0"[..],
        b"R100\0a-\xff\0b\0",
        b"R100\0a\0b-\xff\0",
    ] {
        assert!(parse(fields).is_err());
    }
    let commit = parse(b"M\0file-\xef\xbf\xbd\0").unwrap().unwrap();
    assert_eq!(commit.summary, "edit-\u{fffd}");
    assert_eq!(commit.path.as_deref(), Some("file-\u{fffd}"));
}

#[test]
fn follow_log_parser_tracks_names_across_records() {
    let raw = "\u{1e}aaaaaaa\0aaaaaaa\0rename\0A\0a@x\x001\0bbbbbbb\0\nR100\0old.txt\0new.txt\0\
               \u{1e}bbbbbbb\0bbbbbbb\0merge\0A\0a@x\x000\0ccccccc ddddddd\0\
               \u{1e}ccccccc\0ccccccc\0edit\0A\0a@x\x000\0\0\nM\0old.txt\0";
    let mut log =
        file_history::FollowLog::new(BufReader::with_capacity(2, raw.as_bytes()), "new.txt");
    let mut commits = Vec::new();
    while let Some(commit) = log.next_commit().unwrap() {
        commits.push(commit);
    }
    let paths: Vec<_> = commits
        .iter()
        .map(|commit| commit.path.clone().unwrap())
        .collect();
    assert_eq!(paths, vec!["new.txt", "old.txt", "old.txt"]);
    assert_eq!(commits[1].parents.len(), 2);
}

/// A clean/smudge pair standing in for Git LFS: the index stores `CLEAN` and the
/// working tree reads `smudged`, so either side shows whether git ran the filter.
fn use_test_filter(repo: &Repository, root: &Path) {
    run_git_stdout(
        repo.workdir(),
        &[
            "config",
            "filter.probe.clean",
            "sed -e s/plain/CLEAN/ -e s/smudged/CLEAN/",
        ],
    )
    .unwrap();
    run_git_stdout(
        repo.workdir(),
        &["config", "filter.probe.smudge", "sed s/CLEAN/smudged/"],
    )
    .unwrap();
    fs::write(root.join(".gitattributes"), "*.dat filter=probe\n").unwrap();
}

fn blob_text(repo: &Repository, spec: &str) -> String {
    let bytes = run_git_stdout(repo.workdir(), &["cat-file", "blob", spec]).unwrap();
    String::from_utf8_lossy(&bytes).replace("\r\n", "\n")
}

fn workdir_text(root: &Path, name: &str) -> String {
    fs::read_to_string(root.join(name))
        .unwrap()
        .replace("\r\n", "\n")
}

#[test]
fn staging_and_committing_run_the_clean_filter() {
    let (root, mut repo) = temp_repo();
    use_test_filter(&repo, &root);
    fs::write(root.join("asset.dat"), "plain\n").unwrap();
    stage_paths(&repo, &[".gitattributes".into(), "asset.dat".into()]).unwrap();
    assert_eq!(blob_text(&repo, ":asset.dat"), "CLEAN\n");
    commit(&repo, "add asset", false).unwrap();
    assert_eq!(blob_text(&repo, "HEAD:asset.dat"), "CLEAN\n");
    let _ = snapshot(&mut repo).unwrap();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn checkout_runs_the_smudge_filter() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "readme.txt", "base\n", "base");
    create_branch(&repo, "assets", true, None).unwrap();
    use_test_filter(&repo, &root);
    fs::write(root.join("asset.dat"), "plain\n").unwrap();
    stage_paths(&repo, &[".gitattributes".into(), "asset.dat".into()]).unwrap();
    commit(&repo, "add asset", false).unwrap();

    let main = other_branch(&repo, "assets");
    checkout_branch(&repo, &main).unwrap();
    assert!(!root.join("asset.dat").exists());
    checkout_branch(&repo, "assets").unwrap();
    assert_eq!(workdir_text(&root, "asset.dat"), "smudged\n");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stash_round_trip_runs_both_filters() {
    let (root, mut repo) = temp_repo();
    use_test_filter(&repo, &root);
    fs::write(root.join("asset.dat"), "plain\n").unwrap();
    stage_paths(&repo, &[".gitattributes".into(), "asset.dat".into()]).unwrap();
    commit(&repo, "add asset", false).unwrap();
    fs::write(root.join("asset.dat"), "plain\nplain\n").unwrap();

    stash_save(&mut repo, "wip", false, &[]).unwrap();
    let stash = list_stashes(&repo).unwrap().remove(0);
    assert_eq!(
        blob_text(&repo, &format!("{}:asset.dat", stash.id)),
        "CLEAN\nCLEAN\n"
    );
    stash_pop(&mut repo, &stash.entry_id).unwrap();
    assert_eq!(workdir_text(&root, "asset.dat"), "smudged\nsmudged\n");
    assert!(list_stashes(&repo).unwrap().is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn invalid_path_selections_leave_the_index_worktree_and_stashes_untouched() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "a", "old\n", "base");
    fs::write(root.join("a"), "new\n").unwrap();
    fs::write(root.join("b"), "extra\n").unwrap();
    let stage = stage_paths(&repo, &["a\0b".into()]);
    let staged = run_git_stdout(&root, &["diff", "--cached", "--name-only"]).unwrap();
    stage_paths(&repo, &["a".into()]).unwrap();
    let unstage = unstage_paths(&repo, &["a".into(), "".into()]);
    let index = run_git_stdout(&root, &["show", ":a"]).unwrap();
    let discard = discard_paths(&repo, &["b".into(), "/".into()]);
    let stash = stash_save(&mut repo, "partial", true, &["/".into()]);
    let stashes = list_stashes(&repo).unwrap();
    let a = fs::read(root.join("a")).ok();
    let b = fs::read(root.join("b")).ok();
    fs::remove_dir_all(root).unwrap();

    assert!(stash.is_err() && stashes.is_empty());
    assert!(stage.is_err() && staged.is_empty());
    assert!(unstage.is_err());
    assert_eq!(index, b"new\n");
    assert!(discard.is_err());
    assert_eq!(a.as_deref(), Some(b"new\n".as_slice()));
    assert_eq!(b.as_deref(), Some(b"extra\n".as_slice()));
}

#[test]
fn stashing_nothing_is_an_error_and_paths_limit_the_stash() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "a.txt", "a\n", "a");
    commit_file(&repo, &root, "b.txt", "b\n", "b");
    assert!(stash_save(&mut repo, "empty", false, &[]).is_err());

    fs::write(root.join("a.txt"), "a2\n").unwrap();
    fs::write(root.join("b.txt"), "b2\n").unwrap();
    stash_save(&mut repo, "only a", false, &["a.txt".into()]).unwrap();
    assert_eq!(workdir_text(&root, "a.txt"), "a\n");
    assert_eq!(workdir_text(&root, "b.txt"), "b2\n");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn commit_runs_the_pre_commit_hook() {
    let (root, repo) = temp_repo();
    let hook = repo.path().join("hooks").join("pre-commit");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\necho blocked-by-hook >&2\nexit 1\n").unwrap();
    make_executable(&hook).unwrap();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    stage_paths(&repo, &["a.txt".into()]).unwrap();
    let err = commit(&repo, "first", false).unwrap_err().to_string();
    assert!(err.contains("blocked-by-hook"), "{err}");
    assert!(head_oid(&repo).is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn committing_during_a_merge_records_both_parents() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    branch_here(&repo, "other");
    commit_file(&repo, &root, "file.txt", "left\n", "left");
    let incoming = head_id(&repo);
    checkout_branch(&repo, "other").unwrap();
    commit_file(&repo, &root, "file.txt", "right\n", "right");
    assert!(review_head(&repo).merge_ref(&mut repo, &incoming).is_err());
    resolve_conflict(&mut repo, "file.txt", "ours").unwrap();

    commit(&repo, "merge left", false).unwrap();
    let head = commit_info(&repo, "HEAD").unwrap();
    assert_eq!(head.parents.len(), 2);
    assert_eq!(head.summary, "merge left");
    assert!(git_operation(&repo).is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn replay_checks_the_branch_and_tip_between_commits() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base", "base", "base");
    branch_here(&repo, "target");
    commit_file(&repo, &root, "first", "one", "first");
    let first = head_id(&repo);
    commit_file(&repo, &root, "second", "two", "second");
    let second = head_id(&repo);
    switch_to(&repo, "target");
    let before = review_checkout(&repo);
    let applied = replay_commit(&mut repo, &first, ReplayAction::CherryPick, &before).unwrap();
    assert_eq!(applied.repo.head_id, Some(head_id(&repo)));
    let reviewed = review_checkout(&repo);
    branch_here(&repo, "other");
    switch_to(&repo, "other");
    for (action, oid) in [
        (ReplayAction::CherryPick, &second),
        (ReplayAction::Revert, &first),
    ] {
        assert!(matches!(
            replay_commit(&mut repo, oid, action, &reviewed),
            Err(AppError::StaleReview(_))
        ));
        assert_eq!(head_oid(&repo), reviewed.head_id);
    }
    switch_to(&repo, "target");
    assert!(matches!(
        replay_commit(&mut repo, &second, ReplayAction::CherryPick, &before),
        Err(AppError::StaleReview(_))
    ));
    assert!(!root.join("second").exists());
    replay_commit(&mut repo, &second, ReplayAction::CherryPick, &reviewed).unwrap();
    let next = review_checkout(&repo);
    replay_commit(&mut repo, &second, ReplayAction::Revert, &next).unwrap();
    assert_eq!(fs::read(root.join("first")).unwrap(), b"one");
    assert!(!root.join("second").exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn replay_supports_a_reviewed_detached_tip_and_merge_mainline() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base", "base", "base");
    let base = head_id(&repo);
    branch_here(&repo, "target");
    commit_file(&repo, &root, "side", "side", "side");
    let side = head_id(&repo);
    switch_to(&repo, "target");
    commit_file(&repo, &root, "target", "target", "target");
    review_head(&repo).merge_ref(&mut repo, &side).unwrap();
    let merge = head_id(&repo);
    assert_eq!(commit_info(&repo, "HEAD").unwrap().parents.len(), 2);
    checkout_detached(&repo, &base).unwrap();
    let reviewed = review_checkout(&repo);
    assert_eq!(reviewed.branch, None);
    replay_commit(&mut repo, &merge, ReplayAction::CherryPick, &reviewed).unwrap();
    assert_eq!(fs::read(root.join("side")).unwrap(), b"side");
    assert!(!root.join("target").exists());
    let expected = review_checkout(&repo);
    replay_commit(&mut repo, &merge, ReplayAction::Revert, &expected).unwrap();
    assert!(!root.join("side").exists());
    assert_eq!(symbolic_branch(&repo), None);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn continuing_a_cherry_pick_with_an_edited_message_keeps_the_author() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    create_branch(&repo, "side", true, None).unwrap();
    fs::write(root.join("file.txt"), "side\n").unwrap();
    stage_paths(&repo, &["file.txt".into()]).unwrap();
    run_git_input(
        &root,
        &[
            "-c",
            "user.name=Side Author",
            "-c",
            "user.email=side@example.com",
            "commit",
            "--file=-",
        ],
        b"side change",
    )
    .unwrap();
    let picked = head_id(&repo);
    let main = other_branch(&repo, "side");
    checkout_branch(&repo, &main).unwrap();
    commit_file(&repo, &root, "file.txt", "main\n", "main change");

    let expected = review_checkout(&repo);
    assert!(replay_commit(&mut repo, &picked, ReplayAction::CherryPick, &expected).is_err());
    assert_eq!(
        git_operation(&repo).unwrap().message.as_deref(),
        Some("side change")
    );
    resolve_conflict(&mut repo, "file.txt", "theirs").unwrap();
    operation_continue(&mut repo, Some("side change, reworded")).unwrap();

    assert!(git_operation(&repo).is_none());
    let head = commit_info(&repo, "HEAD").unwrap();
    assert_eq!(head.summary, "side change, reworded");
    assert_eq!(head.author_name, "Side Author");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn editing_the_first_conflict_resumes_remaining_cherry_picks() {
    continue_sequence_with_edited_message("cherry-pick");
}

#[test]
fn editing_the_first_conflict_resumes_remaining_reverts() {
    continue_sequence_with_edited_message("revert");
}

#[test]
fn edited_cherry_pick_stops_at_the_next_conflict_and_can_still_abort() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "shared", "base\n", "base");
    branch_here(&repo, "target");
    commit_file(&repo, &root, "shared", "first\n", "first");
    let first = head_id(&repo);
    commit_file(&repo, &root, "shared", "second\n", "second");
    let second = head_id(&repo);
    switch_to(&repo, "target");
    commit_file(&repo, &root, "shared", "local\n", "local");
    let original = head_id(&repo);
    assert!(run_git_stdout(&root, &["cherry-pick", &first, &second]).is_err());
    fs::write(root.join("shared"), "combined\n").unwrap();
    stage_paths(&repo, &["shared".into()]).unwrap();
    let result = operation_continue(&mut repo, Some("resolved first"));
    let operation = git_operation(&repo);
    let edited = head_summary(&repo);
    let aborted = operation_abort(&mut repo);
    fs::remove_dir_all(root).unwrap();
    assert!(result.is_err());
    assert_eq!(operation.unwrap().message.as_deref(), Some("second"));
    assert_eq!(edited, "resolved first");
    assert_eq!(aborted.unwrap().repo.head_id, Some(original));
}

fn continue_sequence_with_edited_message(command: &str) {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "shared", "base\n", "base");
    branch_here(&repo, "target");
    commit_file(&repo, &root, "shared", "incoming\n", "first");
    let first = head_id(&repo);
    commit_file(&repo, &root, "sibling", "content\n", "second");
    let second = head_id(&repo);
    if command == "cherry-pick" {
        switch_to(&repo, "target");
    }
    commit_file(&repo, &root, "shared", "local\n", "local");
    assert!(run_git_stdout(&root, &[command, "--no-edit", &first, &second]).is_err());
    assert_eq!(git_operation(&repo).unwrap().kind, command);
    resolve_conflict(&mut repo, "shared", "theirs").unwrap();
    let result = operation_continue(&mut repo, Some("resolved first"));
    let sequencer = repo.path().join("sequencer").exists();
    let sibling = root.join("sibling").exists();
    let previous = commit_info(&repo, "HEAD^").unwrap().summary;
    fs::remove_dir_all(root).unwrap();
    assert!(result.unwrap().repo.operation.is_none());
    assert!(!sequencer);
    assert_eq!(sibling, command == "cherry-pick");
    assert_eq!(previous, "resolved first");
}

#[test]
fn patch_export_matches_git_and_mail_import_preserves_the_commit() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "README", "base\n", "base");
    branch_here(&repo, "receiver");
    commit_file(&repo, &root, "note", "content\n", "Add a note");
    let target = head_id(&repo);
    let expected = run_git_stdout(&root, &["format-patch", "-1", "--stdout", &target]).unwrap();
    let files = tempfile::tempdir().unwrap();
    let patch = files.path().join("change with spaces.patch");
    let dest = patch.to_str().unwrap();
    write_commit_patch(&repo, &target, dest).unwrap();
    assert_eq!(fs::read(&patch).unwrap(), expected);
    assert!(write_commit_patch(&repo, "missing-revision", dest).is_err());
    assert_eq!(fs::read(&patch).unwrap(), expected);

    switch_to(&repo, "receiver");
    let result = apply_patch(&mut repo, dest).unwrap();
    assert_eq!(result.head_commit.unwrap().summary, "Add a note");
    assert_eq!(
        fs::read_to_string(root.join("note")).unwrap().trim(),
        "content"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn merge_patch_exports_the_selected_commit_against_its_first_parent() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base", "base\n", "base");
    branch_here(&repo, "first");
    commit_file(&repo, &root, "side", "side\n", "side edit");
    let side = head_id(&repo);
    switch_to(&repo, "first");
    commit_file(&repo, &root, "local", "local\n", "local edit");
    branch_here(&repo, "receiver");
    run_git_stdout(&root, &["merge", "-m", "Combine edits", &side]).unwrap();
    let merge = head_id(&repo);
    let files = tempfile::tempdir().unwrap();
    let patch = files.path().join("combine.patch");
    let dest = patch.to_str().unwrap();
    write_commit_patch(&repo, &merge, dest).unwrap();
    let content = fs::read_to_string(&patch).unwrap();

    switch_to(&repo, "receiver");
    let result = apply_patch(&mut repo, dest);
    let added = root.join("side").is_file();
    fs::remove_dir_all(root).unwrap();
    assert!(content.starts_with(&format!("From {merge} ")));
    assert!(content.contains("diff --git a/side b/side"));
    assert!(!content.contains("diff --git a/local b/local"));
    assert_eq!(
        result.unwrap().head_commit.unwrap().summary,
        "Combine edits"
    );
    assert!(added);
}

#[test]
fn applying_plain_and_empty_patches_preserves_head() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "note", "before\n", "base");
    let initial = head_id(&repo);
    let files = tempfile::tempdir().unwrap();
    let patch = files.path().join("plain.patch");
    let dest = patch.to_str().unwrap();
    fs::write(&patch, []).unwrap();
    assert!(apply_patch(&mut repo, dest)
        .unwrap_err()
        .to_string()
        .contains("empty"));
    fs::write(root.join("note"), "after\n").unwrap();
    let bytes = run_git_stdout(&root, &["diff", "--", "note"]).unwrap();
    fs::write(&patch, bytes).unwrap();
    fs::write(root.join("note"), "before\n").unwrap();
    // Restoring identical bytes in a later second leaves Git's cached stat stale.
    fs::File::options()
        .write(true)
        .open(root.join("note"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - Duration::from_secs(60))
        .unwrap();
    let result = apply_patch(&mut repo, dest).unwrap();
    assert_eq!(result.repo.head_id, Some(initial));
    assert_eq!(result.status.staged[0].path, "note");
    assert_eq!(
        fs::read_to_string(root.join("note")).unwrap().trim(),
        "after"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn plain_patches_respect_unstaged_edits_and_unrelated_index_entries() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "note", "base\n", "base");
    let files = tempfile::tempdir().unwrap();
    let patch = files.path().join("change.patch");
    let dest = patch.to_str().unwrap();
    fs::write(root.join("note"), "incoming\n").unwrap();
    fs::write(
        &patch,
        run_git_stdout(&root, &["diff", "--", "note"]).unwrap(),
    )
    .unwrap();
    fs::write(root.join("other"), "staged\n").unwrap();
    run_git_stdout(&root, &["add", "other"]).unwrap();
    fs::write(root.join("other"), "unstaged\n").unwrap();
    fs::write(root.join("note"), "local edit\n").unwrap();
    assert!(apply_patch(&mut repo, dest).is_err());
    assert_eq!(fs::read(root.join("note")).unwrap(), b"local edit\n");
    assert_eq!(
        run_git_stdout(&root, &["show", ":note"]).unwrap(),
        b"base\n"
    );
    fs::write(root.join("note"), "base\n").unwrap();
    apply_patch(&mut repo, dest).unwrap();
    assert_eq!(
        run_git_stdout(&root, &["show", ":note"]).unwrap(),
        b"incoming\n"
    );
    assert_eq!(
        run_git_stdout(&root, &["show", ":other"]).unwrap(),
        b"staged\n"
    );
    assert_eq!(fs::read(root.join("other")).unwrap(), b"unstaged\n");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_stopped_mail_patch_is_not_a_rebase() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "shared", "base\n", "base");
    branch_here(&repo, "apply-here");
    commit_file(&repo, &root, "shared", "patch\n", "patch");
    let patch = run_git_stdout(&root, &["format-patch", "-1", "--stdout"]).unwrap();
    switch_to(&repo, "apply-here");
    commit_file(&repo, &root, "shared", "local\n", "local edit");
    assert!(run_git_input(&root, &["am", "--no-3way"], &patch).is_err());
    assert!(repo.path().join("rebase-apply/applying").is_file());
    assert!(rebase_progress(&repo).is_none());
    assert!(git_operation(&repo).is_none());
    assert!(rebase_abort(&mut repo).is_err());
    run_git_stdout(&root, &["am", "--abort"]).unwrap();
    assert_eq!(head_summary(&repo), "local edit");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn apply_backend_reports_rebase_progress_and_uses_the_edited_message() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "shared", "base\n", "base");
    let branch = "refs/heads/topic";
    branch_here(&repo, branch);
    commit_file(&repo, &root, "shared", "upstream\n", "upstream edit");
    let target = head_id(&repo);
    run_git_stdout(&root, &["switch", branch]).unwrap();
    commit_file(&repo, &root, "shared", "topic\n", "#123 feature\n\nDetails");
    assert!(run_git_stdout(&root, &["rebase", "--apply", &target]).is_err());

    let info = snapshot(&mut repo).unwrap().repo;
    let progress = info.rebase.unwrap();
    let operation = info.operation.unwrap();
    fs::write(root.join("shared"), "resolved\n").unwrap();
    run_git_stdout(&root, &["add", "shared"]).unwrap();
    let result = operation_continue(&mut repo, Some("Edited feature")).unwrap();
    let summary = head_summary(&repo);
    fs::remove_dir_all(root).unwrap();

    assert_eq!(progress.head_name.as_deref(), Some(branch));
    assert_eq!(progress.onto.as_deref(), Some(target.as_str()));
    assert_eq!((progress.step, progress.total), (Some(1), Some(1)));
    assert_eq!(operation.kind, "rebase");
    assert_eq!(
        operation.message.as_deref(),
        Some("#123 feature\n\nDetails")
    );
    assert_eq!(operation.step, progress.step);
    assert_eq!(operation.head_name, progress.head_name);
    assert!(result.repo.operation.is_none());
    assert_eq!(summary, "Edited feature");
}

#[test]
fn continuing_a_rebase_with_an_edited_message_uses_it() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    create_branch(&repo, "feature", true, None).unwrap();
    commit_file(&repo, &root, "file.txt", "feature\n", "feature change");
    let main = other_branch(&repo, "feature");
    checkout_branch(&repo, &main).unwrap();
    commit_file(&repo, &root, "file.txt", "main\n", "main change");
    checkout_branch(&repo, "feature").unwrap();

    assert!(review_head(&repo)
        .rebase_onto(&mut repo, &main, None)
        .is_err());
    assert_eq!(
        git_operation(&repo).unwrap().message.as_deref(),
        Some("feature change")
    );
    resolve_conflict(&mut repo, "file.txt", "theirs").unwrap();
    operation_continue(&mut repo, Some("feature change, rebased")).unwrap();

    assert!(git_operation(&repo).is_none());
    assert_eq!(head_summary(&repo), "feature change, rebased");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn conflicts_from_a_stash_apply_can_be_resolved() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    fs::write(root.join("file.txt"), "stashed\n").unwrap();
    stash_save(&mut repo, "wip", false, &[]).unwrap();
    commit_file(&repo, &root, "file.txt", "committed\n", "move on");
    let entry = list_stashes(&repo).unwrap().remove(0);
    assert!(stash_apply(&mut repo, &entry.entry_id).is_err());
    assert!(git_operation(&repo).is_none());
    resolve_conflict(&mut repo, "file.txt", "theirs").unwrap();
    assert_eq!(workdir_text(&root, "file.txt"), "stashed\n");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn cancelling_before_a_clone_starts_does_not_create_the_destination() {
    let temp = tempfile::tempdir().unwrap();
    let dest = temp.path().join("checkout");
    let result = with_cancel(Some("test-cancel-clone"), || {
        assert!(cancel_activity("test-cancel-clone"));
        clone_repository("source", &dest.to_string_lossy(), |_| {})
    });
    assert!(result.unwrap_err().is_cancelled());
    assert!(!dest.exists());
    assert!(!cancel_activity("test-cancel-clone"));
}

#[cfg(unix)]
#[test]
fn cancelling_a_clone_preserves_the_original_empty_directory() {
    use std::os::unix::fs::MetadataExt;

    let temp = tempfile::tempdir().unwrap();
    let dest = temp.path().join("checkout");
    fs::create_dir(&dest).unwrap();
    let original = fs::File::open(&dest).unwrap();
    let operation = "cancel-existing-clone";
    let result = with_cancel(Some(operation), || {
        assert!(cancel_activity(operation));
        clone_repository("source", &dest.to_string_lossy(), |_| {})
    });
    assert!(result.unwrap_err().is_cancelled());
    assert_eq!(
        fs::metadata(dest).unwrap().ino(),
        original.metadata().unwrap().ino()
    );
}

#[test]
fn cancelling_a_clone_after_checkout_preserves_concurrent_writes() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "note", "base\n", "base");
    let temp = tempfile::tempdir().unwrap();
    let dest = temp.path().join("checkout");
    let other = dest.join("other.txt");
    let operation = "cancel-completed-clone";
    let mut cancelled = false;
    let result = with_cancel(Some(operation), || {
        clone_repository(&root.to_string_lossy(), &dest.to_string_lossy(), |_| {
            if cancelled {
                return;
            }
            // Progress can still be in the channel after Git has checked out the files.
            let started = std::time::Instant::now();
            while !dest.join(".git/index").is_file() && started.elapsed() < Duration::from_secs(5) {
                thread::sleep(Duration::from_millis(10));
            }
            if dest.join("note").is_file() {
                fs::write(&other, "another writer").unwrap();
                cancelled = cancel_activity(operation);
            }
        })
    });
    fs::remove_dir_all(root).unwrap();
    assert!(cancelled);
    assert!(result.unwrap_err().is_cancelled());
    assert_eq!(fs::read_to_string(other).unwrap(), "another writer");
}

#[cfg(unix)]
#[test]
fn cancelling_a_ref_transaction_releases_only_the_commands_own_lock() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "note", "base\n", "base");
    let hook = repo.path().join("hooks/reference-transaction");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(
        &hook,
        "#!/bin/sh\nif test \"$1\" = prepared; then\n echo prepared >&2\n exec sleep 5\nfi\n",
    )
    .unwrap();
    make_executable(&hook).unwrap();
    let other = repo.path().join("config.lock");
    let operation = "cancel-ref-transaction";
    let result = with_cancel(Some(operation), || {
        run_git_ok_progress(
            &root,
            &[
                "-c",
                "core.hooksPath=.git/hooks",
                "update-ref",
                "refs/heads/incoming",
                "HEAD",
            ],
            |line| {
                if line == "prepared" {
                    fs::write(&other, "another writer").unwrap();
                    assert!(cancel_activity(operation));
                }
            },
        )
    });
    let concurrent = fs::read_to_string(&other);
    let committed = ref_exists(&repo, "refs/heads/incoming");
    let locked = repo.path().join("refs/heads/incoming.lock").exists();
    fs::remove_dir_all(root).unwrap();
    assert!(result.unwrap_err().is_cancelled());
    assert!(!committed);
    assert!(!locked);
    assert_eq!(concurrent.unwrap(), "another writer");
}

#[test]
fn detached_head_cannot_be_used_as_a_branch_for_pull_or_push() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    run_git_stdout(&root, &["switch", "--detach"]).unwrap();
    let pull = pull_remote(&mut repo, Some("."), false, |_| {});
    let push = push_remote(&mut repo, Some("."), false, true, Some("HEAD"), |_| {});
    assert_eq!(
        pull.unwrap_err().to_string(),
        "Cannot pull while HEAD is detached"
    );
    assert_eq!(
        push.unwrap_err().to_string(),
        "Cannot push while HEAD is detached"
    );
    assert!(!repo.path().join("FETCH_HEAD").exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn pull_and_push_follow_an_upstream_with_a_different_name() {
    let (origin_root, origin) = temp_repo();
    commit_file(&origin, &origin_root, "a.txt", "a\n", "base");
    create_branch(&origin, "feat-x", false, None).unwrap();

    let local_root = PathBuf::from(format!("{}-local", origin_root.display()));
    let _ = fs::remove_dir_all(&local_root);
    clone_repository(
        &origin_root.to_string_lossy(),
        &local_root.to_string_lossy(),
        |_| {},
    )
    .unwrap();
    let mut local = open_at(&local_root).unwrap();
    run_git_stdout(&local_root, &["config", "user.name", "RebaseRaven Test"]).unwrap();
    run_git_stdout(&local_root, &["config", "user.email", "test@example.com"]).unwrap();
    run_git_stdout(
        &local_root,
        &["switch", "-c", "feature", "--track", "origin/feat-x"],
    )
    .unwrap();

    switch_to(&origin, "feat-x");
    commit_file(&origin, &origin_root, "b.txt", "b\n", "upstream change");
    let upstream_tip = head_id(&origin);
    let main = other_branch(&origin, "feat-x");
    checkout_branch(&origin, &main).unwrap();

    pull_remote(&mut local, Some("origin"), false, |_| {}).unwrap();
    assert_eq!(head_id(&local), upstream_tip);

    commit_file(&local, &local_root, "c.txt", "c\n", "local change");
    let local_tip = head_id(&local);
    push_remote(
        &mut local,
        Some("origin"),
        false,
        false,
        Some("feature"),
        |_| {},
    )
    .unwrap();
    let pushed = run_git_stdout(origin.workdir(), &["rev-parse", "refs/heads/feat-x"]).unwrap();
    assert_eq!(String::from_utf8_lossy(&pushed).trim(), local_tip);
    assert!(!ref_exists(&origin, "refs/heads/feature"));

    let _ = fs::remove_dir_all(&local_root);
    let _ = fs::remove_dir_all(&origin_root);
}

#[test]
fn a_delayed_push_rejects_a_changed_branch_without_mutating_either_repository() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    let original = symbolic_branch(&repo).unwrap();
    let temporary = tempfile::tempdir().unwrap();
    let remote = temporary.path().join("remote.git");
    run_git_stdout(
        temporary.path(),
        &["init", "-q", "--bare", remote.to_str().unwrap()],
    )
    .unwrap();
    run_git_stdout(
        &root,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    )
    .unwrap();
    push_remote(
        &mut repo,
        Some("origin"),
        false,
        true,
        Some(&original),
        |_| {},
    )
    .unwrap();
    let remote_refs = run_git_stdout(&remote, &["for-each-ref", "refs/heads"]).unwrap();
    create_branch(&repo, "another", true, None).unwrap();
    commit_file(&repo, &root, "file.txt", "another\n", "another branch");
    fs::write(root.join("file.txt"), "keep local work\n").unwrap();
    fs::write(root.join("untracked.txt"), "keep untracked\n").unwrap();
    let local_status = run_git_stdout(&root, &["status", "--porcelain=v2"]).unwrap();
    let config = fs::read(repo.commondir().join("config")).unwrap();
    let head = head_id(&repo);
    let error = push_remote(
        &mut repo,
        Some("origin"),
        false,
        true,
        Some(&original),
        |_| {},
    )
    .unwrap_err();
    assert!(error.to_string().contains("branch changed"));
    assert_eq!(
        run_git_stdout(&remote, &["for-each-ref", "refs/heads"]).unwrap(),
        remote_refs
    );
    assert_eq!(fs::read(repo.commondir().join("config")).unwrap(), config);
    assert_eq!(head_id(&repo), head);
    assert_eq!(
        run_git_stdout(&root, &["status", "--porcelain=v2"]).unwrap(),
        local_status
    );
    push_remote(
        &mut repo,
        Some("origin"),
        false,
        true,
        Some("another"),
        |_| {},
    )
    .unwrap();
    let pushed = run_git_stdout(&remote, &["rev-parse", "refs/heads/another"]).unwrap();
    assert_eq!(String::from_utf8_lossy(&pushed).trim(), head);
    assert_eq!(workdir_text(&root, "file.txt"), "keep local work\n");
    assert_eq!(workdir_text(&root, "untracked.txt"), "keep untracked\n");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn renaming_a_branch_preserves_its_tip_tracking_config_and_reflog() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    create_branch(&repo, "feature/original", true, None).unwrap();
    commit_file(&repo, &root, "file.txt", "feature\n", "feature");
    let tip = head_id(&repo);
    run_git_stdout(
        &root,
        &["config", "branch.feature/original.remote", "origin"],
    )
    .unwrap();
    run_git_stdout(
        &root,
        &[
            "config",
            "branch.feature/original.merge",
            "refs/heads/remote-feature",
        ],
    )
    .unwrap();
    let reflog = run_git_stdout(
        &root,
        &["reflog", "show", "--format=%H", "feature/original"],
    )
    .unwrap();

    rename_branch(&repo, "feature/original", "feature/renamed").unwrap();
    assert_eq!(symbolic_branch(&repo).as_deref(), Some("feature/renamed"));
    assert_eq!(head_id(&repo), tip);
    assert!(!ref_exists(&repo, "refs/heads/feature/original"));
    assert_eq!(
        config_get(&repo, "branch.feature/renamed.remote").as_deref(),
        Some("origin")
    );
    assert_eq!(
        config_get(&repo, "branch.feature/renamed.merge").as_deref(),
        Some("refs/heads/remote-feature")
    );
    assert!(config_get(&repo, "branch.feature/original.remote").is_none());
    let renamed_log =
        run_git_stdout(&root, &["reflog", "show", "--format=%H", "feature/renamed"]).unwrap();
    assert!(renamed_log.ends_with(&reflog));

    create_branch(&repo, "occupied", false, None).unwrap();
    assert!(rename_branch(&repo, "feature/renamed", "occupied").is_err());
    assert!(rename_branch(&repo, "feature/renamed", "invalid..name").is_err());
    assert!(rename_branch(&repo, "feature/renamed", "--force").is_err());
    assert!(rename_branch(&repo, "missing", "new").is_err());
    assert_eq!(symbolic_branch(&repo).as_deref(), Some("feature/renamed"));
    assert_eq!(head_id(&repo), tip);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn upstream_can_be_changed_and_removed_without_switching_or_pushing() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    let original_branch = symbolic_branch(&repo).unwrap();
    let tip = head_id(&repo);
    create_branch(&repo, "feature", false, None).unwrap();
    add_remote(&repo, "origin", "https://git.example.com/team/project.git").unwrap();
    for name in ["first", "second"] {
        run_git_stdout(
            &root,
            &["update-ref", &format!("refs/remotes/origin/{name}"), &tip],
        )
        .unwrap();
    }

    set_branch_upstream(&repo, "feature", Some("origin/first")).unwrap();
    assert_eq!(
        config_get(&repo, "branch.feature.remote").as_deref(),
        Some("origin")
    );
    assert_eq!(
        config_get(&repo, "branch.feature.merge").as_deref(),
        Some("refs/heads/first")
    );
    set_branch_upstream(&repo, "feature", Some("origin/second")).unwrap();
    let listed = branches(&repo, true).unwrap();
    assert_eq!(
        listed
            .local
            .iter()
            .find(|branch| branch.name == "feature")
            .unwrap()
            .upstream
            .as_deref(),
        Some("origin/second")
    );
    assert!(set_branch_upstream(&repo, "feature", Some("origin/missing")).is_err());
    assert!(set_branch_upstream(&repo, "feature", Some("origin/HEAD")).is_err());
    assert!(set_branch_upstream(&repo, "feature", Some("--help")).is_err());
    assert!(set_branch_upstream(&repo, "origin/first", None).is_err());
    assert_eq!(
        config_get(&repo, "branch.feature.merge").as_deref(),
        Some("refs/heads/second")
    );

    set_branch_upstream(&repo, "feature", None).unwrap();
    assert!(config_get(&repo, "branch.feature.remote").is_none());
    assert!(config_get(&repo, "branch.feature.merge").is_none());
    assert_eq!(
        symbolic_branch(&repo).as_deref(),
        Some(original_branch.as_str())
    );
    assert_eq!(head_id(&repo), tip);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn editing_a_remote_fetch_url_persists_without_changing_its_explicit_push_url() {
    let (root, repo) = temp_repo();
    add_remote(&repo, "origin", "https://git.example.com/team/old.git").unwrap();
    run_git_stdout(
        &root,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "ssh://git@git.example.com/team/push.git",
        ],
    )
    .unwrap();
    set_remote_url(&repo, "origin", "https://git.example.com/team/new.git").unwrap();
    let reopened = open_at(&root).unwrap();
    let remotes = list_remotes(&reopened).unwrap();
    let remote = remotes
        .iter()
        .find(|remote| remote.name == "origin")
        .unwrap();
    assert_eq!(
        remote.url.as_deref(),
        Some("https://git.example.com/team/new.git")
    );
    assert_eq!(
        remote.push_url.as_deref(),
        Some("ssh://git@git.example.com/team/push.git")
    );
    assert!(set_remote_url(&repo, "origin", " ").is_err());
    assert_eq!(
        config_get(&repo, "remote.origin.url").as_deref(),
        Some("https://git.example.com/team/new.git")
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn renaming_a_remote_preserves_urls_tracking_heads_upstreams_and_local_work() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    let branch = symbolic_branch(&repo).unwrap();
    let head = head_id(&repo);
    add_remote(&repo, "origin", "https://git.example.com/read/project.git").unwrap();
    run_git_stdout(
        &root,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "https://git.example.com/write/project.git",
        ],
    )
    .unwrap();
    run_git_stdout(&root, &["update-ref", "refs/remotes/origin/main", &head]).unwrap();
    run_git_stdout(
        &root,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ],
    )
    .unwrap();
    set_branch_upstream(&repo, &branch, Some("origin/main")).unwrap();
    create_branch(&repo, "origin/local-name", false, None).unwrap();
    fs::write(root.join("file.txt"), "staged work\n").unwrap();
    stage_paths(&repo, &["file.txt".into()]).unwrap();
    fs::write(root.join("untracked.txt"), "keep local work\n").unwrap();
    let status = run_git_stdout(&root, &["status", "--porcelain=v1", "-z"]).unwrap();
    rename_remote(&repo, "origin", "upstream").unwrap();
    assert!(ref_exists(&repo, "refs/remotes/upstream/main"));
    assert!(!ref_exists(&repo, "refs/remotes/origin/main"));
    assert!(ref_exists(&repo, "refs/heads/origin/local-name"));
    assert_eq!(
        config_get(&repo, &format!("branch.{branch}.remote")).as_deref(),
        Some("upstream")
    );
    assert_eq!(
        config_get(&repo, "remote.upstream.url").as_deref(),
        Some("https://git.example.com/read/project.git")
    );
    assert_eq!(
        config_get(&repo, "remote.upstream.pushurl").as_deref(),
        Some("https://git.example.com/write/project.git")
    );
    assert_eq!(
        String::from_utf8(
            run_git_stdout(&root, &["symbolic-ref", "refs/remotes/upstream/HEAD"]).unwrap()
        )
        .unwrap()
        .trim(),
        "refs/remotes/upstream/main"
    );
    assert_eq!(head_id(&repo), head);
    assert_eq!(
        run_git_stdout(&root, &["status", "--porcelain=v1", "-z"]).unwrap(),
        status
    );
    assert_eq!(symbolic_branch(&repo).as_deref(), Some(branch.as_str()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn remote_edits_return_the_updated_tracking_refs_even_after_removing_the_last_one() {
    use crate::commands::git_history;
    use tauri::async_runtime::block_on;

    let (root, repo) = temp_repo();
    initial_commit(&root);
    add_remote(&repo, "origin", "https://git.example.invalid/project.git").unwrap();
    run_git_stdout(&root, &["update-ref", "refs/remotes/origin/main", "HEAD"]).unwrap();
    let path = root.to_string_lossy().into_owned();
    let renamed = block_on(git_history::rename_remote(
        path.clone(),
        "origin".into(),
        "upstream".into(),
    ))
    .unwrap();
    let removed = block_on(git_history::delete_remote(path, "upstream".into())).unwrap();
    fs::remove_dir_all(root).unwrap();

    assert!(renamed.branches.remote_loaded);
    assert_eq!(renamed.branches.remote.len(), 1);
    assert_eq!(
        renamed.branches.remote[0].full_ref,
        "refs/remotes/upstream/main"
    );
    assert!(removed.branches.remote_loaded);
    assert!(removed.branches.remote.is_empty());
    assert!(removed.remotes.is_empty());
}

#[test]
fn invalid_or_duplicate_remote_renames_do_not_remove_existing_configuration() {
    let (root, repo) = temp_repo();
    add_remote(&repo, "origin", "https://git.example.com/project.git").unwrap();
    add_remote(&repo, "backup", "https://git.example.com/backup.git").unwrap();
    for next in ["", "--delete", "bad name", "backup", "origin"] {
        assert!(rename_remote(&repo, "origin", next).is_err());
        assert_eq!(
            config_get(&repo, "remote.origin.url").as_deref(),
            Some("https://git.example.com/project.git")
        );
    }
    assert!(rename_remote(&repo, "missing", "new-name").is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn ignoring_appends_new_patterns_once_and_hides_the_files() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, ".gitignore", "target/\r\n", "ignore");
    fs::write(root.join("debug.log"), "x\n").unwrap();
    fs::write(root.join("keep.txt"), "x\n").unwrap();
    ignore_patterns(&repo, &["*.log".into(), "target/".into(), "*.log".into()]).unwrap();
    assert_eq!(
        fs::read_to_string(root.join(".gitignore")).unwrap(),
        "target/\r\n*.log\r\n"
    );
    let status = status_snapshot(&repo).unwrap();
    let untracked: Vec<_> = status
        .unstaged
        .iter()
        .filter(|file| file.kind == "untracked")
        .map(|file| file.path.as_str())
        .collect();
    assert_eq!(untracked, vec!["keep.txt"]);
    let _ = fs::remove_dir_all(&root);
}

fn numbered_lines(count: usize) -> String {
    (1..=count).map(|n| format!("line {n}\n")).collect()
}

/// Picks the changed lines in the displayed diff whose text matches `pick`.
fn pick_lines(
    repo: &Repository,
    path: &str,
    staged: bool,
    pick: impl Fn(&str) -> bool,
) -> (Vec<LineRef>, String) {
    let review = workdir_diff(
        repo,
        path,
        WorkdirSource::from_status(staged, false),
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    let lines = review
        .diff
        .lines
        .iter()
        .filter(|line| matches!(line.kind.as_str(), "add" | "delete") && pick(&line.content))
        .map(|line| LineRef {
            old: if line.kind == "delete" {
                line.old_lineno
            } else {
                None
            },
            new: if line.kind == "add" {
                line.new_lineno
            } else {
                None
            },
        })
        .collect();
    (lines, review.fingerprint.unwrap())
}

#[test]
fn line_staging_preserves_bytes_outside_utf8() {
    let (root, mut repo) = temp_repo();
    config_set_local(&repo, "core.autocrlf", "false").unwrap();
    commit_file(&repo, &root, "note.txt", "base\n", "base");
    let edited = b"base\ncaf\xe9\nunselected\n";
    fs::write(root.join("note.txt"), edited).unwrap();
    let (lines, fingerprint) = pick_lines(&repo, "note.txt", false, |line| line.starts_with("caf"));
    let result = apply_lines(&mut repo, "note.txt", false, "stage", &lines, &fingerprint);
    let indexed = run_git_stdout(&root, &["show", ":note.txt"]).unwrap();
    let worktree = fs::read(root.join("note.txt")).unwrap();
    fs::remove_dir_all(root).unwrap();
    result.unwrap();
    assert_eq!(indexed, b"base\ncaf\xe9\n");
    assert_eq!(worktree, edited);
}

#[test]
fn reverse_line_actions_restore_non_utf8_files_without_a_final_newline() {
    for action in ["unstage", "discard"] {
        let (root, mut repo) = temp_repo();
        config_set_local(&repo, "core.autocrlf", "false").unwrap();
        let original = b"context \xe9\nold \xe0";
        fs::write(root.join("note.txt"), original).unwrap();
        stage_paths(&repo, &["note.txt".into()]).unwrap();
        commit(&repo, "base", false).unwrap();
        fs::write(root.join("note.txt"), b"context \xe9\nnew \xe8").unwrap();
        let staged = action == "unstage";
        if staged {
            stage_paths(&repo, &["note.txt".into()]).unwrap();
        }
        let (lines, fingerprint) = pick_lines(&repo, "note.txt", staged, |_| true);
        let result = apply_lines(&mut repo, "note.txt", staged, action, &lines, &fingerprint);
        let restored = if staged {
            run_git_stdout(&root, &["show", ":note.txt"]).unwrap()
        } else {
            fs::read(root.join("note.txt")).unwrap()
        };
        fs::remove_dir_all(root).unwrap();
        result.unwrap();
        assert_eq!(restored, original, "{action}");
    }
}

#[test]
fn staging_selected_lines_leaves_the_rest_unstaged() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", &numbered_lines(20), "base");
    let edited = numbered_lines(20)
        .replace("line 2\n", "line two\nline two and a half\n")
        .replace("line 15\n", "line fifteen\n");
    fs::write(root.join("file.txt"), &edited).unwrap();

    let (lines, fingerprint) = pick_lines(&repo, "file.txt", false, |text| {
        text == "line 2" || text == "line two"
    });
    assert_eq!(lines.len(), 2);
    apply_lines(&mut repo, "file.txt", false, "stage", &lines, &fingerprint).unwrap();

    let expected_index = numbered_lines(20).replace("line 2\n", "line two\n");
    assert_eq!(blob_text(&repo, ":file.txt"), expected_index);
    assert_eq!(workdir_text(&root, "file.txt"), edited);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn line_selections_keep_offsets_across_skipped_insertions_and_deletions() {
    let (root, mut repo) = temp_repo();
    let base = numbered_lines(60);
    commit_file(&repo, &root, "file.txt", &base, "base");
    let selected = base
        .replace("line 4\n", "line 4\nfirst\nsecond\n")
        .replace("line 52\n", "");
    let edited = selected
        .replace("line 18\n", "line 18\nskip\n")
        .replace("line 35\n", "");
    fs::write(root.join("file.txt"), &edited).unwrap();

    for (staged, action) in [(false, "stage"), (true, "unstage"), (false, "discard")] {
        let (mut picked, fingerprint) = pick_lines(&repo, "file.txt", staged, |text| {
            matches!(text, "first" | "second" | "line 52")
        });
        assert_eq!(picked.len(), 3);
        picked.reverse();
        apply_lines(&mut repo, "file.txt", staged, action, &picked, &fingerprint).unwrap();
        let expected = if action == "stage" { &selected } else { &base };
        assert_eq!(&blob_text(&repo, ":file.txt"), expected);
    }
    let remaining = workdir_text(&root, "file.txt");
    fs::remove_dir_all(root).unwrap();
    assert_eq!(
        remaining,
        base.replace("line 18\n", "line 18\nskip\n")
            .replace("line 35\n", "")
    );
}

#[test]
fn unstaging_and_discarding_selected_lines_touch_only_those_lines() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", &numbered_lines(20), "base");
    let edited = numbered_lines(20)
        .replace("line 2\n", "line two\n")
        .replace("line 15\n", "line fifteen\n");
    fs::write(root.join("file.txt"), &edited).unwrap();
    stage_paths(&repo, &["file.txt".into()]).unwrap();

    let (fifteen, fingerprint) = pick_lines(&repo, "file.txt", true, |text| {
        text.contains("15") || text.contains("fifteen")
    });
    apply_lines(
        &mut repo,
        "file.txt",
        true,
        "unstage",
        &fifteen,
        &fingerprint,
    )
    .unwrap();
    assert_eq!(
        blob_text(&repo, ":file.txt"),
        numbered_lines(20).replace("line 2\n", "line two\n")
    );

    let (unstaged, fingerprint) = pick_lines(&repo, "file.txt", false, |_| true);
    apply_lines(
        &mut repo,
        "file.txt",
        false,
        "discard",
        &unstaged,
        &fingerprint,
    )
    .unwrap();
    assert_eq!(
        workdir_text(&root, "file.txt"),
        numbered_lines(20).replace("line 2\n", "line two\n")
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn untracked_preview_keeps_known_binary_files_out_of_the_text_preview() {
    let (root, repo) = temp_repo();
    let path = "asset.bin";
    fs::write(root.join(path), vec![b'x'; MAX_TEXT_BYTES as usize + 1]).unwrap();
    let preview = workdir_diff(
        &repo,
        path,
        WorkdirSource::Untracked,
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    fs::remove_dir_all(root).unwrap();
    assert!(preview.diff.binary);
    assert!(!preview.diff.truncated);
    assert!(preview.fingerprint.is_none());
}

#[test]
fn untracked_preview_hints_are_rechecked_against_the_index() {
    let (root, repo) = temp_repo();
    let path = "draft.txt";
    fs::write(root.join(path), "draft\n").unwrap();
    let preview = |staged, hint| {
        workdir_diff(
            &repo,
            path,
            WorkdirSource::from_status(staged, hint),
            false,
            &ReadProcesses::default(),
        )
        .unwrap()
    };
    let initial = preview(false, true);
    let fallback = preview(false, false);
    stage_paths(&repo, &[path.into()]).unwrap();
    fs::write(root.join(path), "edited\n").unwrap();
    let staged = preview(true, true);
    let working = preview(false, true);
    let tracked = preview(false, false);
    fs::remove_dir_all(root).unwrap();
    assert!(initial
        .diff
        .lines
        .iter()
        .any(|line| line.content == "draft"));
    assert_eq!(initial.fingerprint, fallback.fingerprint);
    assert!(staged.diff.lines.iter().any(|line| line.content == "draft"));
    assert!(working
        .diff
        .lines
        .iter()
        .any(|line| line.kind == "delete" && line.content == "draft"));
    assert_eq!(working.fingerprint, tracked.fingerprint);
}

#[test]
fn untracked_preview_matches_status_when_git_hides_new_files() {
    let (root, repo) = temp_repo();
    config_set_local(&repo, "status.showUntrackedFiles", "no").unwrap();
    fs::write(root.join(".gitignore"), "*.ignored\n").unwrap();
    fs::write(root.join("local.ignored"), "ignored\n").unwrap();
    let path = "note[1].txt";
    fs::write(root.join(path), "visible\n").unwrap();
    let status = status_snapshot(&repo).unwrap();
    let preview = |path| {
        workdir_diff(
            &repo,
            path,
            WorkdirSource::Unstaged,
            false,
            &ReadProcesses::default(),
        )
        .unwrap()
        .diff
    };
    let visible = preview(path);
    let ignored = preview("local.ignored");
    fs::remove_dir_all(root).unwrap();
    assert!(status
        .unstaged
        .iter()
        .any(|file| file.path == path && file.kind == "untracked"));
    assert!(visible.lines.iter().any(|line| line.content == "visible"));
    assert!(ignored.lines.is_empty());
}

#[test]
fn untracked_preview_supports_partial_staging_after_a_staged_removal() {
    let (root, mut repo) = temp_repo();
    let path = "recreated.txt";
    commit_file(&repo, &root, path, "original\n", "base");
    run_git_stdout(&root, &["rm", "--", path]).unwrap();
    fs::write(root.join(path), "one\ntwo\n").unwrap();
    let (picked, fingerprint) = pick_lines(&repo, path, false, |text| text == "two");
    let result = apply_lines(&mut repo, path, false, "stage", &picked, &fingerprint);
    let staged = result.map(|_| blob_text(&repo, ":recreated.txt"));
    fs::remove_dir_all(root).unwrap();
    assert_eq!(staged.unwrap(), "two\n");
}

#[test]
fn untracked_previews_limit_short_lines_and_still_check_the_hidden_tail() {
    use std::io::{Seek, SeekFrom, Write};

    let (root, mut repo) = temp_repo();
    let path = "many.txt";
    fs::write(
        root.join(path),
        format!("first\n{}last\n", "x\n".repeat(100_000)),
    )
    .unwrap();
    // Change only the hidden line. Windows can reject truncation while
    // a Git for Windows helper is releasing a memory mapping.
    let overwrite_tail = |line: &[u8; 5]| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .open(root.join(path))
            .unwrap();
        file.seek(SeekFrom::End(-(line.len() as i64))).unwrap();
        file.write_all(line).unwrap();
    };
    let (bytes, truncated) =
        untracked_diff_bytes(&repo, path, false, &ReadProcesses::default()).unwrap();
    let (picked, fingerprint) = pick_lines(&repo, path, false, |line| line == "first");
    overwrite_tail(b"tail\n");
    let stale = apply_lines(&mut repo, path, false, "stage", &picked, &fingerprint);
    overwrite_tail(b"last\n");
    let staged = apply_lines(&mut repo, path, false, "stage", &picked, &fingerprint)
        .map(|_| blob_text(&repo, ":many.txt"));
    fs::remove_dir_all(root).unwrap();
    assert!(truncated);
    assert!(bytes.ends_with(b"\n"));
    assert!(bytes.split_inclusive(|&b| b == b'\n').count() <= 2 * MAX_DIFF_LINES + 16);
    assert!(stale.is_err());
    assert_eq!(staged.unwrap(), "first\n");
}

#[test]
fn part_of_a_new_file_can_be_staged() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "base.txt", "base\n", "base");
    fs::write(root.join("new.txt"), "alpha\nbeta\ngamma\n").unwrap();
    let diff = workdir_diff(
        &repo,
        "new.txt",
        WorkdirSource::Unstaged,
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    assert_eq!(diff.diff.lines[0].kind, "hunk");
    assert_eq!(diff.diff.lines.len(), 4);

    let (picked, fingerprint) = pick_lines(&repo, "new.txt", false, |text| text != "beta");
    apply_lines(&mut repo, "new.txt", false, "stage", &picked, &fingerprint).unwrap();
    assert_eq!(blob_text(&repo, ":new.txt"), "alpha\ngamma\n");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_last_line_without_a_newline_can_be_staged() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "one\ntwo", "base");
    fs::write(root.join("file.txt"), "one\nTWO").unwrap();
    let (picked, fingerprint) = pick_lines(&repo, "file.txt", false, |_| true);
    apply_lines(&mut repo, "file.txt", false, "stage", &picked, &fingerprint).unwrap();
    assert_eq!(blob_text(&repo, ":file.txt"), "one\nTWO");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn line_actions_work_on_crlf_working_trees() {
    let (root, mut repo) = temp_repo();
    run_git_stdout(repo.workdir(), &["config", "core.autocrlf", "true"]).unwrap();
    fs::write(
        root.join("file.txt"),
        numbered_lines(12).replace('\n', "\r\n"),
    )
    .unwrap();
    stage_paths(&repo, &["file.txt".into()]).unwrap();
    commit(&repo, "base", false).unwrap();
    let edited = numbered_lines(12)
        .replace("line 1\n", "line one\n")
        .replace("line 11\n", "line eleven\n")
        .replace('\n', "\r\n");
    fs::write(root.join("file.txt"), &edited).unwrap();

    let (first, fingerprint) = pick_lines(&repo, "file.txt", false, |text| {
        text.ends_with(" 1") || text == "line one"
    });
    apply_lines(&mut repo, "file.txt", false, "stage", &first, &fingerprint).unwrap();
    assert_eq!(
        blob_text(&repo, ":file.txt"),
        numbered_lines(12).replace("line 1\n", "line one\n")
    );

    let (rest, fingerprint) = pick_lines(&repo, "file.txt", false, |_| true);
    apply_lines(&mut repo, "file.txt", false, "discard", &rest, &fingerprint).unwrap();
    let on_disk = fs::read_to_string(root.join("file.txt")).unwrap();
    assert_eq!(
        on_disk,
        numbered_lines(12)
            .replace("line 1\n", "line one\n")
            .replace('\n', "\r\n")
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn hiding_whitespace_drops_indentation_only_changes() {
    let (root, repo) = temp_repo();
    commit_file(
        &repo,
        &root,
        "file.txt",
        "fn main() {\nbody();\n}\n",
        "base",
    );
    fs::write(root.join("file.txt"), "fn main() {\n    body();\n}\n").unwrap();
    let shown = workdir_diff(
        &repo,
        "file.txt",
        WorkdirSource::Unstaged,
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    assert!(shown.diff.lines.iter().any(|line| line.kind == "add"));
    let hidden = workdir_diff(
        &repo,
        "file.txt",
        WorkdirSource::Unstaged,
        true,
        &ReadProcesses::default(),
    )
    .unwrap();
    assert!(!hidden
        .diff
        .lines
        .iter()
        .any(|line| line.kind == "add" || line.kind == "delete"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stale_line_selections_are_rejected() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "one\ntwo\n", "base");
    fs::write(root.join("file.txt"), "one\nTWO\n").unwrap();
    let (mut selected, fingerprint) = pick_lines(&repo, "file.txt", false, |_| true);
    let stale = vec![LineRef {
        old: Some(40),
        new: None,
    }];
    let err = apply_lines(&mut repo, "file.txt", false, "stage", &stale, &fingerprint).unwrap_err();
    assert!(err.to_string().contains("no longer changes"), "{err}");
    assert!(apply_lines(&mut repo, "file.txt", true, "stage", &stale, &fingerprint).is_err());
    selected.extend(stale);
    for action in ["stage", "discard"] {
        assert!(apply_lines(
            &mut repo,
            "file.txt",
            false,
            action,
            &selected,
            &fingerprint
        )
        .is_err());
        assert_eq!(
            run_git_stdout(&root, &["show", ":file.txt"]).unwrap(),
            b"one\ntwo\n"
        );
        assert_eq!(workdir_text(&root, "file.txt"), "one\nTWO\n");
    }
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn image_pairs_read_each_side_and_flag_lfs_pointers() {
    let (root, repo) = temp_repo();
    let png_v1: &[u8] = b"\x89PNG\r\n\x1a\nfirst";
    let png_v2: &[u8] = b"\x89PNG\r\n\x1a\nsecond";
    fs::write(root.join("icon.png"), png_v1).unwrap();
    stage_paths(&repo, &["icon.png".into()]).unwrap();
    commit(&repo, "add icon", false).unwrap();
    fs::write(root.join("icon.png"), png_v2).unwrap();

    let source = FileSource::Workdir {
        path: "icon.png".into(),
        staged: false,
    };
    let pair = image_pair(&repo, &source).unwrap();
    let before = pair.before.unwrap();
    let after = pair.after.unwrap();
    assert!(before
        .data_url
        .unwrap()
        .starts_with("data:image/png;base64,"));
    assert_eq!(after.size, png_v2.len() as u64);
    assert!(!after.lfs);

    stage_paths(&repo, &["icon.png".into()]).unwrap();
    commit(&repo, "update icon", false).unwrap();
    let head = head_id(&repo);
    let source = FileSource::Commit {
        oid: head,
        path: "icon.png".into(),
        old_path: None,
    };
    let pair = image_pair(&repo, &source).unwrap();
    assert_eq!(pair.before.unwrap().size, png_v1.len() as u64);
    assert_eq!(pair.after.unwrap().size, png_v2.len() as u64);

    let pointer = crate::diff::image_side(
        "big.png",
        b"version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 9\n",
    );
    assert!(pointer.lfs && pointer.data_url.is_none());

    fs::write(root.join("new.png"), png_v1).unwrap();
    let source = FileSource::Workdir {
        path: "new.png".into(),
        staged: false,
    };
    let pair = image_pair(&repo, &source).unwrap();
    assert!(pair.before.is_none() && pair.after.is_some());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn oversized_images_are_described_without_loading_their_contents() {
    let (root, repo) = temp_repo();
    let path = root.join("large.png");
    let size = 20 * 1024 * 1024 + 1;
    fs::File::create(&path).unwrap().set_len(size).unwrap();
    let source = FileSource::Workdir {
        path: "large.png".into(),
        staged: false,
    };
    let worktree = image_pair(&repo, &source).unwrap().after.unwrap();
    assert!(worktree.too_large && worktree.data_url.is_none());
    assert_eq!(worktree.size, size);

    stage_paths(&repo, &["large.png".into()]).unwrap();
    let source = FileSource::Workdir {
        path: "large.png".into(),
        staged: true,
    };
    let index = image_pair(&repo, &source).unwrap().after.unwrap();
    assert!(index.too_large && index.data_url.is_none());
    assert_eq!(index.size, size);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn ref_names_cannot_be_interpreted_as_mutating_options() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    let oid = head_id(&repo);
    run_git_stdout(&root, &["tag", &oid]).unwrap();
    run_git_stdout(&root, &["branch", &oid]).unwrap();

    assert!(create_tag(&repo, "--delete", None, Some("HEAD")).is_err());
    assert!(ref_exists(&repo, &format!("refs/tags/{oid}")));
    assert!(create_branch(&repo, "--delete", false, Some("HEAD")).is_err());
    assert!(ref_exists(&repo, &format!("refs/heads/{oid}")));
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn file_views_reject_symlinks_that_leave_the_repository() {
    let (root, repo) = temp_repo();
    let outside = root.with_extension("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("private.txt"), b"outside").unwrap();
    std::os::unix::fs::symlink(&outside, root.join("linked-directory")).unwrap();
    std::os::unix::fs::symlink(outside.join("private.txt"), root.join("linked-file")).unwrap();

    fs::write(root.join("note.txt"), "inside\n").unwrap();
    std::os::unix::fs::symlink("note.txt", root.join("local-link")).unwrap();
    assert_eq!(read_file(&repo, "local-link").unwrap().text, "inside");
    assert!(list_directory(&repo, "linked-directory").is_err());
    assert!(read_file(&repo, "linked-file").is_err());
    assert!(read_file(&repo, "linked-directory/private.txt").is_err());
    assert!(ensure_inside_workdir(&repo, "linked-directory/missing.txt").is_err());
    std::os::unix::fs::symlink(outside.join("missing.txt"), root.join("broken-link")).unwrap();
    assert!(ensure_inside_workdir(&repo, "broken-link").is_err());
    assert!(ensure_inside_workdir(&repo, "../missing.txt").is_err());
    assert!(ensure_inside_workdir(&repo, "new-folder/missing.txt").is_ok());
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}

#[test]
fn difftool_arguments_mirror_each_diff_view() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "a.txt", "a\n", "root");
    let root_commit = head_id(&repo);
    commit_file(&repo, &root, "a.txt", "b\n", "second");
    let head = head_id(&repo);

    let staged = difftool_args(
        &repo,
        &FileSource::Workdir {
            path: "a.txt".into(),
            staged: true,
        },
    )
    .unwrap();
    assert_eq!(
        staged,
        vec!["difftool", "--no-prompt", "--cached", "--", "a.txt"]
    );

    let commit = FileSource::Commit {
        oid: head.clone(),
        path: "b.txt".into(),
        old_path: Some("a.txt".into()),
    };
    let args = difftool_args(&repo, &commit).unwrap();
    assert_eq!(
        args,
        vec![
            "difftool",
            "--no-prompt",
            "-M",
            &root_commit,
            &head,
            "--",
            "a.txt",
            "b.txt"
        ]
    );

    let first = FileSource::Commit {
        oid: root_commit.clone(),
        path: "a.txt".into(),
        old_path: None,
    };
    let args = difftool_args(&repo, &first).unwrap();
    assert_eq!(args[4], root_commit);
    assert!(run_git_stdout(&root, &["ls-tree", &args[3]])
        .unwrap()
        .is_empty());
    assert!(difftool_args(
        &repo,
        &FileSource::Workdir {
            path: "../x".into(),
            staged: false
        }
    )
    .is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn fetch_can_prune_and_remote_tags_can_be_deleted() {
    let (origin_root, origin) = temp_repo();
    commit_file(&origin, &origin_root, "a.txt", "a\n", "base");
    create_branch(&origin, "gone", false, None).unwrap();
    create_tag(&origin, "v1", None, None).unwrap();

    let local_root = PathBuf::from(format!("{}-local", origin_root.display()));
    let _ = fs::remove_dir_all(&local_root);
    clone_repository(
        &origin_root.to_string_lossy(),
        &local_root.to_string_lossy(),
        |_| {},
    )
    .unwrap();
    let mut local = open_at(&local_root).unwrap();
    assert!(ref_exists(&local, "refs/remotes/origin/gone"));

    run_git_stdout(origin.workdir(), &["branch", "-D", "gone"]).unwrap();
    with_background(true, || {
        fetch_remote(&mut local, Some("origin"), false, false, |_| {})
    })
    .unwrap();
    assert!(ref_exists(&local, "refs/remotes/origin/gone"));
    fetch_remote(&mut local, Some("origin"), false, true, |_| {}).unwrap();
    assert!(!ref_exists(&local, "refs/remotes/origin/gone"));

    delete_remote_tag(&mut local, "origin", "v1", |_| {}).unwrap();
    assert!(!ref_exists(&origin, "refs/tags/v1"));
    assert!(ref_exists(&local, "refs/tags/v1"));

    let _ = fs::remove_dir_all(&local_root);
    let _ = fs::remove_dir_all(&origin_root);
}

#[test]
fn commit_details_and_undo_preserve_separator_characters_in_messages() {
    let (root, mut repo) = temp_repo();
    let subject = "Design\u{1f}notes";
    let body = "One\u{1e}two\u{1f}three";
    let message = format!("{subject}\n\n{body}");
    commit_file(&repo, &root, "notes.txt", "new\n", &message);
    let info = commit_info(&repo, "HEAD").unwrap();
    assert_eq!(info.summary, subject);
    assert_eq!(info.body, body);
    assert_eq!(info.message, message);
    let expected = review_head(&repo);
    let undone = undo_last_commit(&mut repo, &expected).unwrap();
    assert_eq!(undone.message, message);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn head_metadata_is_unambiguous_when_a_file_is_named_head() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "HEAD", "sample\n", "Add marker");
    let head = commit_info(&repo, "HEAD").unwrap();
    let entries = head_reflog(&repo, 1).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, head.id);
    assert_eq!(entries[0].summary, "Add marker");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn reflog_is_empty_before_the_first_commit() {
    let (root, repo) = temp_repo();
    let entries = head_reflog(&repo, 10);
    fs::remove_dir_all(root).unwrap();
    assert!(entries.unwrap().is_empty());
}

#[test]
fn reflog_is_empty_when_git_is_configured_not_to_record_updates() {
    let (root, repo) = temp_repo();
    run_git_stdout(&root, &["config", "core.logAllRefUpdates", "false"]).unwrap();
    initial_commit(&root);
    let entries = head_reflog(&repo, 10);
    fs::remove_dir_all(root).unwrap();
    assert!(entries.unwrap().is_empty());
}

#[test]
fn reflog_dates_the_movement_not_the_destination_commit() {
    let (root, repo) = temp_repo();
    for (message, date) in [
        ("First", "1600000010 +0000"),
        ("Second", "1620000001 +0000"),
    ] {
        let output = run_git_env(
            &root,
            &["commit", "--no-gpg-sign", "--allow-empty", "-m", message],
            &[("GIT_COMMITTER_DATE", date)],
        )
        .unwrap();
        assert!(output.status.success());
    }
    let checkout = run_git_env(
        &root,
        &["switch", "--detach", "HEAD~"],
        &[("GIT_COMMITTER_DATE", "1650000000 +0530")],
    )
    .unwrap();
    assert!(checkout.status.success());
    run_git_stdout(&root, &["config", "log.date", "relative"]).unwrap();
    let entries = head_reflog(&repo, 3).unwrap();
    fs::remove_dir_all(root).unwrap();

    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].id, entries[2].id);
    assert_eq!(entries[0].selector, "HEAD@{0}");
    assert_eq!(entries[2].selector, "HEAD@{2}");
    assert_eq!(entries[0].timestamp, 1_650_000_000);
    assert_eq!(entries[1].timestamp, 1_620_000_001);
    assert_eq!(entries[2].timestamp, 1_600_000_010);
}

#[test]
fn reflog_keeps_the_selector_and_subject_when_the_message_contains_separators() {
    let (root, repo) = temp_repo();
    let subject = "Café\u{1f}notes";
    commit_file(&repo, &root, "notes.txt", "new\n", subject);
    let first = head_id(&repo);
    commit_file(&repo, &root, "notes.txt", "next\n", "Second");
    run_git_stdout(&root, &["config", "i18n.logOutputEncoding", "ISO-8859-1"]).unwrap();
    let entries = head_reflog(&repo, 2).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].summary, "Second");
    assert_eq!(entries[1].id, first);
    assert_eq!(entries[1].selector, "HEAD@{1}");
    assert_eq!(entries[1].summary, subject);
    assert!(entries[1].message.ends_with(subject));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn undo_rejects_a_changed_tip_or_a_different_branch_at_the_same_commit() {
    let (root, mut repo) = temp_repo();
    initial_commit(&root);
    let first = review_head(&repo);
    commit_file(&repo, &root, "notes.txt", "updated\n", "later");
    let second = review_head(&repo);
    assert!(matches!(
        undo_last_commit(&mut repo, &first),
        Err(AppError::StaleReview(_))
    ));
    assert_eq!(head_id(&repo), second.head_id);
    branch_here(&repo, "other");
    switch_to(&repo, "other");
    assert!(matches!(
        undo_last_commit(&mut repo, &second),
        Err(AppError::StaleReview(_))
    ));
    assert_eq!(head_id(&repo), second.head_id);
    assert_eq!(blob_text(&repo, ":notes.txt"), "updated\n");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn undo_does_not_delete_a_branch_at_a_shallow_boundary() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "notes.txt", "older\n", "older");
    commit_file(&repo, &root, "notes.txt", "shallow\n", "shallow");
    let tip = head_id(&repo);
    fs::write(repo.commondir().join("shallow"), format!("{tip}\n")).unwrap();
    assert!(commit_info(&repo, &tip).unwrap().parents.is_empty());
    fs::write(root.join("notes.txt"), "draft\n").unwrap();
    let expected = review_head(&repo);
    let undone = undo_last_commit(&mut repo, &expected);
    let after = head_oid(&repo);
    let index = blob_text(&repo, ":notes.txt");
    let draft = fs::read_to_string(root.join("notes.txt")).unwrap();
    fs::remove_dir_all(root).unwrap();
    assert!(undone.is_err());
    assert_eq!(after.as_deref(), Some(tip.as_str()));
    assert_eq!(index, "shallow\n");
    assert_eq!(draft, "draft\n");
}

#[test]
fn undo_does_not_delete_a_branch_when_a_replacement_hides_the_parent() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "notes.txt", "first\n", "first");
    commit_file(&repo, &root, "notes.txt", "second\n", "second");
    let tip = head_id(&repo);
    run_git_stdout(&root, &["replace", "--graft", &tip]).unwrap();
    assert!(commit_info(&repo, &tip).unwrap().parents.is_empty());
    let expected = review_head(&repo);
    let undone = undo_last_commit(&mut repo, &expected);
    let after = head_oid(&repo);
    fs::remove_dir_all(root).unwrap();
    assert!(undone.is_err());
    assert_eq!(after.as_deref(), Some(tip.as_str()));
}

#[test]
fn undoing_commits_keeps_their_changes_staged_and_shows_in_the_reflog() {
    let (root, mut repo) = temp_repo();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    stage_paths(&repo, &["a.txt".into()]).unwrap();
    commit(&repo, "first", false).unwrap();
    fs::write(root.join("a.txt"), "b\n").unwrap();
    stage_paths(&repo, &["a.txt".into()]).unwrap();
    commit(&repo, "second\n\nwith a body", false).unwrap();

    let expected = review_head(&repo);
    let undone = undo_last_commit(&mut repo, &expected).unwrap();
    assert_eq!(undone.message, "second\n\nwith a body");
    assert_eq!(head_summary(&repo), "first");
    assert_eq!(undone.snapshot.status.staged.len(), 1);
    assert_eq!(blob_text(&repo, ":a.txt"), "b\n");

    let reflog = head_reflog(&repo, 10).unwrap();
    assert_eq!(reflog[0].selector, "HEAD@{0}");
    assert!(
        reflog[0].message.starts_with("reset:"),
        "{:?}",
        reflog[0].message
    );
    assert!(reflog.iter().any(|entry| entry.summary == "second"));

    let expected = review_head(&repo);
    let undone = undo_last_commit(&mut repo, &expected).unwrap();
    assert_eq!(undone.message, "first");
    assert!(head_oid(&repo).is_none());
    assert_eq!(undone.snapshot.status.staged.len(), 1);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn search_queries_split_filters_from_free_text() {
    let parsed = parse_search_query(
        r#"author:alice path:src/app.rs content:"fn main" fix  since:2.weeks other"#,
    );
    assert_eq!(parsed.text, "fix other");
    assert_eq!(parsed.authors, vec!["alice"]);
    assert_eq!(parsed.paths, vec!["src/app.rs"]);
    assert_eq!(parsed.content.as_deref(), Some("fn main"));
    assert_eq!(parsed.since.as_deref(), Some("2.weeks"));
    assert_eq!(parse_search_query("http://x").text, "http://x");
    assert_eq!(parse_search_query("author:").text, "author:");
}

#[test]
fn history_views_keep_unicode_when_git_defaults_to_another_output_encoding() {
    let (root, repo) = temp_repo();
    run_git_stdout(&root, &["config", "user.name", "André"]).unwrap();
    commit_file(&repo, &root, "notes.txt", "draft\n", "Café notes");
    run_git_stdout(&root, &["config", "i18n.logOutputEncoding", "ISO-8859-1"]).unwrap();
    let ordinary = commits(&repo, 10, 0, None, &[], |_| {}).unwrap();
    let filtered = commits(&repo, 10, 0, Some("CAFÉ"), &[], |_| {}).unwrap();
    let history = FileHistory::open(&repo, "notes.txt").unwrap();
    let file = history.page(10, 0).unwrap();
    for page in [ordinary, filtered, file] {
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].summary, "Café notes");
        assert_eq!(page[0].author_name, "André");
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_text_matches_oid_prefixes_author_email_and_labels_before_paging() {
    let (root, repo) = temp_repo();
    run_git_stdout(&root, &["config", "user.name", "Renée"]).unwrap();
    run_git_stdout(&root, &["config", "user.email", "dev@example.invalid"]).unwrap();
    commit_file(&repo, &root, "file.txt", "first\n", "Initial");
    let first = head_id(&repo);
    run_git_stdout(&root, &["tag", "release/One"]).unwrap();
    commit_file(&repo, &root, "file.txt", "second\n", "Second");
    let prefix = first[..12].to_ascii_uppercase();
    for query in [prefix.as_str(), "RELEASE/one", "initial"] {
        let matches = commits(&repo, 1, 0, Some(query), &[], |_| {}).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].id, first);
        assert!(matches[0]
            .refs
            .iter()
            .any(|label| label.name == "release/One"));
    }
    for query in ["RENÉE", "EXAMPLE.INVALID"] {
        let matches = commits(&repo, 1, 1, Some(query), &[], |_| {}).unwrap();
        assert_eq!(matches[0].id, first);
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_search_filters_by_author_path_and_content() {
    let (root, repo) = temp_repo();
    let commit_as = |author: &str, file: &str, body: &str, message: &str| {
        fs::write(root.join(file), body).unwrap();
        stage_paths(&repo, &[file.to_string()]).unwrap();
        run_git_input(
            &root,
            &[
                "-c",
                &format!("user.name={author}"),
                "-c",
                "user.email=x@example.com",
                "commit",
                "--file=-",
            ],
            message.as_bytes(),
        )
        .unwrap();
    };
    commit_as("Alice", "a.txt", "plain\n", "alice adds a");
    commit_as("Bob", "b.txt", "has the needle\n", "bob adds b");
    commit_as("Alice", "b.txt", "has the needle\nmore\n", "alice edits b");

    let summaries = |query: &str| {
        commits(&repo, 20, 0, Some(query), &[], |_| {})
            .unwrap()
            .into_iter()
            .map(|commit| commit.summary)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        summaries("author:alice"),
        vec!["alice edits b", "alice adds a"]
    );
    assert_eq!(summaries("path:b.txt"), vec!["alice edits b", "bob adds b"]);
    assert_eq!(summaries("content:needle"), vec!["bob adds b"]);
    assert_eq!(summaries(r#"content:"the needle""#), vec!["bob adds b"]);
    assert!(matches!(
        commits(&repo, 20, 0, Some("content:needle REGEX:more"), &[], |_| {}),
        Err(AppError::ConflictingHistoryFilters)
    ));
    assert_eq!(summaries("author:alice edits"), vec!["alice edits b"]);
    let search = HistoryReader::search();
    let first = read_commits(&search, &repo, 1, 0, Some("alice"), &[], |_| {}).unwrap();
    assert_eq!(first[0].summary, "alice edits b");
    let history = HistoryReader::for_root(repo.workdir());
    let ordinary = read_commits(&history, &repo, 1, 0, None, &[], |_| {}).unwrap();
    assert_eq!(ordinary[0].id, first[0].id);
    let next = read_commits(&search, &repo, 1, 1, Some("alice"), &[], |_| {}).unwrap();
    assert_eq!(next[0].summary, "alice adds a");
    assert!(
        read_commits(&search, &repo, 1, 2, Some("alice"), &[], |_| {})
            .unwrap()
            .is_empty()
    );
    tauri::Resource::close(search.clone());
    assert!(read_commits(&search, &repo, 1, 0, Some("bob"), &[], |_| {})
        .unwrap_err()
        .is_cancelled());
    assert_eq!(
        read_commits(&history, &repo, 1, 1, None, &[], |_| {}).unwrap()[0].summary,
        "bob adds b"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn submodule_status_lines_are_parsed() {
    let text = " 1111111111111111111111111111111111111111 libs/core (v1.0)\n\
                -2222222222222222222222222222222222222222 libs/new folder\n\
                +3333333333333333333333333333333333333333 vendor/x (heads/main)\n";
    let parsed = parse_submodule_status(text, ["libs/core", "libs/new folder", "vendor/x"]);
    assert_eq!(
        parsed,
        vec![
            (
                "clean".into(),
                "1111111111111111111111111111111111111111".into(),
                "libs/core".into()
            ),
            (
                "uninitialized".into(),
                "2222222222222222222222222222222222222222".into(),
                "libs/new folder".into()
            ),
            (
                "modified".into(),
                "3333333333333333333333333333333333333333".into(),
                "vendor/x".into()
            ),
        ]
    );
}

#[test]
fn submodules_are_listed_and_updated() {
    const CHILD_ENV: &str = "REBASERAVEN_SUBMODULE_TEST_CHILD";
    if std::env::var_os(CHILD_ENV).as_deref() != Some(std::ffi::OsStr::new("1")) {
        // Set inherited Git configuration before the child starts so parallel
        // tests cannot observe an incomplete GIT_CONFIG_COUNT/KEY/VALUE tuple.
        let output = crate::platform::background_command(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "git::tests::submodules_are_listed_and_updated",
                "--nocapture",
            ])
            .env(CHILD_ENV, "1")
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "protocol.file.allow")
            .env("GIT_CONFIG_VALUE_0", "always")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "isolated submodule test failed:\n{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }

    let (sub_root, sub) = temp_repo();
    commit_file(&sub, &sub_root, "lib.txt", "lib\n", "lib");
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "a.txt", "a\n", "base");
    run_git_stdout(
        &root,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            &sub_root.to_string_lossy(),
            "libs/sub",
        ],
    )
    .unwrap();
    run_git_stdout(&root, &["commit", "-q", "-m", "add submodule"]).unwrap();

    let listed = list_submodules(&repo).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].path, "libs/sub");
    assert_eq!(listed[0].state, "clean");
    assert!(listed[0].url.is_some());

    run_git_stdout(&root, &["submodule", "deinit", "-q", "--force", "libs/sub"]).unwrap();
    assert_eq!(list_submodules(&repo).unwrap()[0].state, "uninitialized");
    // Require a fresh clone so the update exercises inherited file transport
    // configuration rather than reusing the first checkout's object cache.
    fs::remove_dir_all(repo.path().join("modules/libs/sub")).unwrap();
    update_submodules(&mut repo, &[], |_| {}).unwrap();
    assert_eq!(list_submodules(&repo).unwrap()[0].state, "clean");
    assert!(root.join("libs/sub/lib.txt").is_file());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&sub_root);
}

#[test]
fn worktrees_can_be_added_listed_and_removed() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "a.txt", "a\n", "base");
    let tree = PathBuf::from(format!("{}-wt", root.display()));
    let _ = fs::remove_dir_all(&tree);

    let created = add_worktree(&repo, &tree.to_string_lossy(), None, Some("side"), None).unwrap();
    assert!(Path::new(&created).join("a.txt").is_file());
    let listed = list_worktrees(&repo).unwrap();
    assert_eq!(listed.len(), 2);
    assert!(listed[0].main && listed[0].current);
    assert_eq!(listed[1].branch.as_deref(), Some("side"));
    assert!(!listed[1].current);

    let linked = open_at(Path::new(&created)).unwrap();
    assert!(list_worktrees(&linked).unwrap()[1].current);
    drop(linked);

    assert!(add_worktree(&repo, &tree.to_string_lossy(), None, None, None).is_err());
    remove_worktree(&repo, &listed[1].path, false, &listed[1].fingerprint).unwrap();
    assert_eq!(list_worktrees(&repo).unwrap().len(), 1);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn tags_go_through_git_and_reject_bad_names() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "a.txt", "a\n", "a");
    create_tag(&repo, "v1.0", Some("first release"), None).unwrap();
    create_tag(&repo, "light", None, None).unwrap();
    assert!(create_tag(&repo, "bad name", None, None).is_err());
    assert!(create_tag(&repo, "bad..name", None, None).is_err());
    let kind = run_git_stdout(repo.workdir(), &["cat-file", "-t", "v1.0"]).unwrap();
    assert_eq!(String::from_utf8_lossy(&kind).trim(), "tag");
    let body = run_git_stdout(repo.workdir(), &["cat-file", "-p", "v1.0"]).unwrap();
    let text = String::from_utf8_lossy(&body);
    assert!(
        text.contains("\n\nfirst release\n") || text.trim_end().ends_with("first release"),
        "{text}"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn reusable_message_keeps_multiline_subjects_indentation_trailers_and_utf8() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "value.txt", "base\n", "Initial revision");
    let message = "Resume the work\non the next line\n\nRésumé 🚀\n    keep indentation and trailing spaces  \n\nReviewed-by: Reviewer <reviewer@example.com>\nSigned-off-by: Original <original@example.com>\n";
    run_git_input(
        &root,
        &["commit", "--allow-empty", "--cleanup=verbatim", "--file=-"],
        message.as_bytes(),
    )
    .unwrap();
    let oid = head_id(&repo);
    let index = run_git_stdout(&root, &["write-tree"]).unwrap();
    run_git_stdout(
        &root,
        &["notes", "add", "-m", "Do not include this note", &oid],
    )
    .unwrap();
    config_set_local(&repo, "log.showSignature", "true").unwrap();
    assert_eq!(commit_message(&repo, &oid).unwrap(), message);
    run_git_stdout(&root, &["tag", "-a", "release", "-m", "Tag annotation"]).unwrap();
    let tag = run_git_stdout(&root, &["rev-parse", "refs/tags/release"]).unwrap();
    assert_eq!(
        commit_message(&repo, String::from_utf8_lossy(&tag).trim()).unwrap(),
        message
    );
    assert_eq!(head_id(&repo), oid);
    assert_eq!(run_git_stdout(&root, &["write-tree"]).unwrap(), index);
    assert!(run_git_stdout(&root, &["status", "--porcelain"])
        .unwrap()
        .is_empty());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn bounded_git_reads_distinguish_complete_oversized_failed_and_cancelled_output() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "sample.txt", "12345", "base");
    let reader = ReadProcesses::default();
    let read = |name: &str, size| {
        reader.read_bounded(
            &root,
            &["cat-file", "blob", name],
            size,
            "Could not read blob",
        )
    };
    let exact = read("HEAD:sample.txt", 5).unwrap();
    let oversized = read("HEAD:sample.txt", 4).unwrap();
    let missing = read("HEAD:missing", 5);
    reader.close();
    let cancelled = read("HEAD:sample.txt", 5);
    fs::remove_dir_all(root).unwrap();
    assert_eq!(exact.as_deref(), Some(b"12345".as_slice()));
    assert!(oversized.is_none());
    assert!(missing.is_err());
    assert!(cancelled.unwrap_err().is_cancelled());
}

#[test]
fn reusable_message_rejects_oversized_commits_without_returning_a_prefix() {
    let (root, repo) = temp_repo();
    let message = vec![b'x'; MAX_TEXT_BYTES as usize + 1];
    run_git_input(
        &root,
        &["commit", "--allow-empty", "--cleanup=verbatim", "--file=-"],
        &message,
    )
    .unwrap();
    let error = commit_message(&repo, &head_id(&repo)).unwrap_err();
    fs::remove_dir_all(root).unwrap();
    assert!(error.to_string().contains("too large"));
}

#[test]
fn reusable_message_rejects_options_and_non_commit_objects_and_handles_empty_messages() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "value.txt", "base\n", "Initial revision");
    let blob = run_git_input(&root, &["hash-object", "-w", "--stdin"], b"Not a commit").unwrap();
    let blob = String::from_utf8_lossy(&blob).trim().to_string();
    for invalid in [
        "--all",
        "HEAD",
        "",
        blob.as_str(),
        "1111111111111111111111111111111111111111",
    ] {
        assert!(commit_message(&repo, invalid).is_err(), "{invalid}");
    }
    run_git_input(
        &root,
        &[
            "commit",
            "--allow-empty",
            "--allow-empty-message",
            "--file=-",
        ],
        b"",
    )
    .unwrap();
    assert_eq!(commit_message(&repo, &head_id(&repo)).unwrap(), "");
    fs::remove_dir_all(root).unwrap();
}

fn sha256_repo() -> (tempfile::TempDir, Repository) {
    let root = tempfile::tempdir().unwrap();
    run_git_stdout(root.path(), &["init", "--object-format=sha256"]).unwrap();
    run_git_stdout(root.path(), &["config", "user.name", "Example Author"]).unwrap();
    run_git_stdout(root.path(), &["config", "user.email", "author@example.com"]).unwrap();
    let repo = open_at(root.path()).unwrap();
    (root, repo)
}

#[test]
fn sha256_stash_previews_and_external_diffs_read_the_untracked_parent() {
    let (root, mut repo) = sha256_repo();
    commit_file(&repo, root.path(), "tracked.txt", "base\n", "initial");
    fs::write(root.path().join("tracked.txt"), "edit\n").unwrap();
    fs::write(root.path().join("extra.txt"), "additional\n").unwrap();
    stash_save(&mut repo, "review", true, &[]).unwrap();
    let oid = list_stashes(&repo).unwrap()[0].id.clone();
    let info = commit_info(&repo, &oid).unwrap();
    let extra =
        stash_file_diff(&repo, &oid, "extra.txt", false, &ReadProcesses::default()).unwrap();
    assert!(extra
        .lines
        .iter()
        .any(|row| row.kind == "add" && row.content == "additional"));
    for (path, expected) in [("extra.txt", &info.parents[2]), ("tracked.txt", &oid)] {
        let source = FileSource::Stash {
            oid: oid.clone(),
            path: path.into(),
        };
        let args = difftool_args(&repo, &source).unwrap();
        assert_eq!(&args[3], expected);
        let files = run_git_stdout(
            root.path(),
            &["diff", "--name-only", &args[2], &args[3], "--", path],
        )
        .unwrap();
        assert_eq!(String::from_utf8_lossy(&files).trim(), path);
    }
}

#[test]
fn sha256_external_diff_can_compare_a_root_commit() {
    let (root, repo) = sha256_repo();
    commit_file(&repo, root.path(), "first.txt", "base\n", "initial");
    let source = FileSource::Commit {
        oid: head_id(&repo),
        path: "first.txt".into(),
        old_path: None,
    };
    let args = difftool_args(&repo, &source).unwrap();
    let files = run_git_stdout(
        root.path(),
        &["diff", "--name-only", &args[3], &args[4], "--", "first.txt"],
    )
    .unwrap();
    assert_eq!(String::from_utf8_lossy(&files).trim(), "first.txt");
}

#[test]
fn reusable_message_supports_sha256_commit_ids() {
    let (root, repo) = sha256_repo();
    run_git_input(
        root.path(),
        &["commit", "--allow-empty", "--file=-"],
        b"SHA-256 message\n",
    )
    .unwrap();
    let oid = head_id(&repo);
    assert_eq!(oid.len(), 64);
    assert_eq!(commit_message(&repo, &oid).unwrap(), "SHA-256 message\n");
}

#[test]
fn sha256_history_search_and_file_history_keep_parents() {
    let (root, repo) = sha256_repo();
    commit_file(&repo, root.path(), "file.txt", "first\n", "initial");
    let parent = head_id(&repo);
    commit_file(&repo, root.path(), "file.txt", "second\n", "revision");
    let head = head_id(&repo);
    let hits = commits(&repo, 10, 0, Some("revision"), &[], |_| {}).unwrap();
    assert_eq!(hits.len(), 1);
    let history = FileHistory::open(&repo, "file.txt").unwrap();
    let page = history.page_with_pin(1, 0, Some(&parent)).unwrap();
    assert_eq!(page.pinned.unwrap().id, parent);
    for commit in [&hits[0], &page.commits[0]] {
        assert_eq!(commit.id, head);
        assert_eq!(commit.parents, [parent.as_str()]);
    }
    assert_eq!(history.page(1, 1).unwrap()[0].id, parent);
}

#[test]
fn sha256_blame_skips_worktree_edits_and_reuses_commit_metadata() {
    let (root, repo) = sha256_repo();
    commit_file(&repo, root.path(), "file.txt", "a\nb\nc\n", "initial");
    let head = head_id(&repo);
    fs::write(root.path().join("file.txt"), "a\nchanged\nc\n").unwrap();
    let (_, reader) = FileBlame::preview(&repo, "file.txt").unwrap();
    let hunks = reader.unwrap().read().unwrap();
    assert_eq!(hunks.len(), 2);
    assert_eq!((hunks[0].start, hunks[1].start), (0, 2));
    for hunk in hunks {
        assert_eq!(hunk.count, 1);
        assert_eq!(hunk.commit_id, head);
        assert_eq!(hunk.author, "Example Author");
    }
}

#[test]
fn directory_listing_sorts_folders_first_without_case() {
    let (root, repo) = temp_repo();
    for folder in ["z-folder", "A-folder"] {
        fs::create_dir(root.join(folder)).unwrap();
    }
    for file in ["z-file.txt", "B-file.txt", "a-file.txt"] {
        fs::write(root.join(file), "content\n").unwrap();
    }
    let entries = list_directory(&repo, "").unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        [
            "A-folder",
            "z-folder",
            "a-file.txt",
            "B-file.txt",
            "z-file.txt"
        ]
    );
    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn ignore_queries_treat_leading_colons_as_part_of_the_name() {
    let (root, repo) = temp_repo();
    fs::write(root.join(".gitignore"), ":cache/\n:exact\n*.tmp\n").unwrap();
    let names = [
        ":cache/",
        ":exact",
        ":(unknown)file.tmp",
        "normal.tmp",
        "note.txt",
    ]
    .map(str::to_owned);
    let ignored = ignored_queries(&repo, &names);
    fs::remove_dir_all(root).unwrap();
    assert_eq!(ignored.unwrap(), names[..4].iter().cloned().collect());
}

#[test]
fn directory_listing_grays_ignored_paths_but_not_tracked_ones() {
    let (root, repo) = temp_repo();
    commit_file(
        &repo,
        &root,
        ".gitignore",
        "secret.txt\nbuild/\n*.log\n",
        "ignore",
    );
    commit_file(
        &repo,
        &root,
        "kept.log",
        "tracked\n",
        "track a matching name",
    );
    fs::write(root.join("secret.txt"), "nope\n").unwrap();
    fs::write(root.join("notes.txt"), "yes\n").unwrap();
    fs::write(root.join("debug.log"), "log\n").unwrap();
    fs::create_dir_all(root.join("build")).unwrap();
    fs::write(root.join("build").join("out.txt"), "bin\n").unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src").join("main.txt"), "code\n").unwrap();

    let entries = list_directory(&repo, "").unwrap();
    let ignored = |name: &str| {
        entries
            .iter()
            .find(|entry| entry.name == name)
            .map(|entry| entry.ignored)
    };
    assert_eq!(ignored("secret.txt"), Some(true));
    assert_eq!(ignored("notes.txt"), Some(false));
    assert_eq!(ignored("debug.log"), Some(true));
    assert_eq!(ignored("kept.log"), Some(false));
    assert_eq!(ignored("build"), Some(true));
    assert_eq!(ignored("src"), Some(false));
    assert_eq!(ignored(".gitignore"), Some(false));

    let nested = list_directory(&repo, "build").unwrap();
    assert!(nested.iter().all(|entry| entry.ignored), "{nested:?}");
    let source = list_directory(&repo, "src").unwrap();
    assert!(source.iter().all(|entry| !entry.ignored), "{source:?}");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn ignored_directory_children_stay_ignored_unless_reincluded() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "keep.txt", "base\n", "base");
    fs::write(
        root.join(".gitignore"),
        ".vs\nbuild/\n!build/keep.txt\nsecret/*\n!secret/keep.txt\n",
    )
    .unwrap();
    fs::create_dir_all(root.join(".vs").join("ProjectEvaluation")).unwrap();
    fs::write(
        root.join(".vs").join("ProjectEvaluation").join("data.bin"),
        "x",
    )
    .unwrap();
    fs::create_dir_all(root.join(".vs").join("UE5")).unwrap();
    fs::create_dir_all(root.join("build")).unwrap();
    fs::write(root.join("build").join("out.txt"), "x").unwrap();
    fs::write(root.join("build").join("keep.txt"), "x").unwrap();
    fs::create_dir_all(root.join("secret")).unwrap();
    fs::write(root.join("secret").join("hide.txt"), "x").unwrap();
    fs::write(root.join("secret").join("keep.txt"), "x").unwrap();

    let vs = list_directory(&repo, ".vs").unwrap();
    assert!(vs.iter().all(|entry| entry.ignored), "{vs:?}");
    let evaluation = list_directory(&repo, ".vs/ProjectEvaluation").unwrap();
    assert!(
        evaluation.iter().all(|entry| entry.ignored),
        "{evaluation:?}"
    );
    let build = list_directory(&repo, "build").unwrap();
    let flag = |items: &[DirEntry], name: &str| {
        items
            .iter()
            .find(|entry| entry.name == name)
            .unwrap()
            .ignored
    };
    assert!(flag(&build, "out.txt"));
    assert!(flag(&build, "keep.txt"), "{build:?}");
    let secret = list_directory(&repo, "secret").unwrap();
    assert!(flag(&secret, "hide.txt"));
    assert!(!flag(&secret, "keep.txt"), "{secret:?}");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn unreal_style_ignore_recurses_into_excluded_directories() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "keep.txt", "base\n", "base");
    fs::create_dir_all(root.join(".vs")).unwrap();
    fs::write(root.join(".vs").join("tracked.txt"), "forced\n").unwrap();
    run_git_stdout(repo.workdir(), &["add", "--", ".vs/tracked.txt"]).unwrap();
    fs::write(root.join(".gitignore"), "*\n!*/\n!*.cpp\n.vs\n").unwrap();
    fs::create_dir_all(root.join(".vs").join("ProjectEvaluation")).unwrap();
    fs::write(
        root.join(".vs").join("ProjectEvaluation").join("data.bin"),
        "x",
    )
    .unwrap();
    fs::write(
        root.join(".vs").join("ProjectEvaluation").join("code.cpp"),
        "x",
    )
    .unwrap();
    fs::create_dir_all(root.join(".vs").join("UE5")).unwrap();
    fs::create_dir_all(root.join("Engine")).unwrap();
    fs::write(root.join("Engine").join("Game.cpp"), "code\n").unwrap();
    fs::write(root.join("notes.txt"), "nope\n").unwrap();

    let root_entries = list_directory(&repo, "").unwrap();
    let flag = |items: &[DirEntry], name: &str| {
        items
            .iter()
            .find(|entry| entry.name == name)
            .unwrap()
            .ignored
    };
    assert!(!flag(&root_entries, ".vs"), "{root_entries:?}");
    assert!(!flag(&root_entries, "Engine"), "{root_entries:?}");
    assert!(flag(&root_entries, "notes.txt"));

    let vs = list_directory(&repo, ".vs").unwrap();
    assert!(flag(&vs, "ProjectEvaluation"), "{vs:?}");
    assert!(flag(&vs, "UE5"), "{vs:?}");
    assert!(!flag(&vs, "tracked.txt"), "{vs:?}");
    let evaluation = list_directory(&repo, ".vs/ProjectEvaluation").unwrap();
    assert!(flag(&evaluation, "data.bin"), "{evaluation:?}");
    assert!(flag(&evaluation, "code.cpp"), "{evaluation:?}");
    let engine = list_directory(&repo, "Engine").unwrap();
    assert!(!flag(&engine, "Game.cpp"), "{engine:?}");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn directory_listing_applies_case_insensitive_rules_and_reloads_index_changes() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "Keep.TXT", "tracked\n", "track case");
    config_set_local(&repo, "core.ignorecase", "true").unwrap();
    fs::write(root.join(".gitignore"), "*\n!*/\n!*.cpp\n!ALLOWED.TXT\n").unwrap();
    fs::create_dir_all(root.join("Engine")).unwrap();
    fs::write(root.join("Engine").join("Main.cpp"), "code\n").unwrap();
    fs::write(root.join("allowed.txt"), "included\n").unwrap();
    fs::write(root.join("new.txt"), "new\n").unwrap();
    assert!(ignored_queries(
        &repo,
        &["Keep.TXT".into(), "Engine/".into(), "allowed.txt".into()]
    )
    .unwrap()
    .is_empty());
    assert!(ignored_queries(&repo, &["new.txt".into()])
        .unwrap()
        .contains("new.txt"));
    run_git_stdout(&root, &["add", "-f", "--", "new.txt"]).unwrap();
    assert!(ignored_queries(&repo, &["new.txt".into()])
        .unwrap()
        .is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn snapshot_counts_follow_shallow_boundaries_and_replace_refs_without_moving_tips() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "history.txt", "base\n", "base");
    branch_here(&repo, "tracking");
    run_git_stdout(&root, &["branch", "--set-upstream-to=tracking"]).unwrap();
    commit_file(&repo, &root, "history.txt", "second\n", "second");
    let second = head_id(&repo);
    commit_file(&repo, &root, "history.txt", "tip\n", "tip");
    let tip = head_id(&repo);
    let shallow = repo.commondir().join("shallow");
    let mut check = |ahead, behind| {
        let info = snapshot(&mut repo).unwrap().repo;
        assert_eq!((info.ahead, info.behind), (Some(ahead), Some(behind)));
    };
    check(2, 0);
    fs::write(&shallow, format!("{tip}\n")).unwrap();
    check(1, 1);
    fs::write(&shallow, format!("{second}\n")).unwrap();
    check(2, 1);
    fs::remove_file(shallow).unwrap();
    check(2, 0);
    run_git_stdout(&root, &["replace", "--graft", &tip]).unwrap();
    run_git_stdout(&root, &["pack-refs", "--all"]).unwrap();
    check(1, 1);
    run_git_stdout(&root, &["replace", "-d", &tip]).unwrap();
    check(2, 0);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn snapshots_match_git_for_unborn_tracking_missing_and_detached_heads() {
    let (root, mut repo) = temp_repo();
    let compare = |repo: &mut Repository, tracking: bool| {
        let head = head_oid(repo);
        let branch = symbolic_branch(repo);
        let detached = branch.is_none() && head.is_some();
        let display = if detached {
            Some("HEAD")
        } else {
            branch.as_deref()
        };
        for remote in [false, true] {
            let snapshot = snapshot_with_refs(repo, remote).unwrap();
            assert_eq!(snapshot.repo.head_id, head);
            assert_eq!(snapshot.repo.current_branch.as_deref(), display);
            assert_eq!(snapshot.repo.is_detached, detached);
            assert_eq!(
                snapshot.repo.upstream.as_deref(),
                tracking.then_some("origin/topic")
            );
            assert_eq!(snapshot.repo.ahead, tracking.then_some(1));
            assert_eq!(snapshot.repo.behind, tracking.then_some(0));
            assert_eq!(snapshot.branches.remote_loaded, remote);
        }
    };
    compare(&mut repo, false);
    commit_file(&repo, &root, "base.txt", "base\n", "base");
    let branch = symbolic_branch(&repo).unwrap();
    add_remote(&repo, "origin", "https://example.invalid/project.git").unwrap();
    run_git_stdout(&root, &["update-ref", "refs/remotes/origin/topic", "HEAD"]).unwrap();
    set_branch_upstream(&repo, &branch, Some("origin/topic")).unwrap();
    commit_file(&repo, &root, "local.txt", "local\n", "local");
    compare(&mut repo, true);
    run_git_stdout(&root, &["update-ref", "-d", "refs/remotes/origin/topic"]).unwrap();
    compare(&mut repo, false);
    run_git_stdout(&root, &["switch", "--detach"]).unwrap();
    compare(&mut repo, false);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn deletion_never_falls_back_to_a_same_named_local_branch() {
    let (root, mut repo) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    branch_here(&repo, "origin/topic");
    branch_here(&repo, "review");
    run_git_stdout(
        &root,
        &["branch", "--set-upstream-to=origin/topic", "review"],
    )
    .unwrap();
    let catalog = branches(&repo, true).unwrap();
    let review = catalog.local.iter().find(|b| b.name == "review").unwrap();
    assert_eq!(
        review.upstream_ref.as_deref(),
        Some("refs/heads/origin/topic")
    );
    for invalid in [
        "origin/topic",
        "refs/remotes/origin/topic",
        "refs/tags/topic",
    ] {
        assert!(delete_branch(&mut repo, invalid, false, |_| {}).is_err());
        assert!(ref_exists(&repo, "refs/heads/origin/topic"));
    }
    delete_branch(&mut repo, "refs/heads/review", false, |_| {}).unwrap();
    assert!(ref_exists(&repo, "refs/heads/origin/topic"));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn remote_deletion_targets_the_reviewed_ref_even_when_a_local_name_matches() {
    let (root, mut repo) = temp_repo();
    let (remote, upstream) = temp_repo();
    commit_file(&repo, &root, "file.txt", "base\n", "base");
    run_git_stdout(
        &root,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    )
    .unwrap();
    run_git_stdout(&root, &["push", "origin", "HEAD:refs/heads/topic"]).unwrap();
    branch_here(&repo, "origin/topic");
    delete_branch(&mut repo, "refs/remotes/origin/topic", false, |_| {}).unwrap();
    assert!(ref_exists(&repo, "refs/heads/origin/topic"));
    assert!(!ref_exists(&upstream, "refs/heads/topic"));
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(remote).unwrap();
}

#[test]
fn checkout_uses_the_selected_namespace_for_ambiguous_refs() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "a", "a", "base");
    let base = head_id(&repo);
    run_git_stdout(&root, &["tag", "release"]).unwrap();
    commit_file(&repo, &root, "a", "b", "tip");
    let tip = head_id(&repo);
    run_git_stdout(&root, &["branch", "release"]).unwrap();
    let list = branches(&repo, true).unwrap();
    let tag = &list.tags[0];
    assert_eq!(tag.name, "release");
    checkout_ref(&repo, &format!("refs/tags/{}", tag.name)).unwrap();
    assert_eq!(symbolic_branch(&repo), None);
    assert_eq!(head_id(&repo), base);
    let branch = list
        .local
        .iter()
        .find(|b| b.full_ref == "refs/heads/release")
        .unwrap();
    checkout_ref(&repo, &branch.full_ref).unwrap();
    assert_eq!(symbolic_branch(&repo).as_deref(), Some("release"));
    assert_eq!(head_id(&repo), tip);
    assert!(checkout_ref(&repo, "release").is_err());
    rename_branch(&repo, &branch.name, "renamed").unwrap();
    assert_eq!(head_id(&repo), tip);
    assert_eq!(symbolic_branch(&repo).as_deref(), Some("renamed"));
    assert_eq!(rev_parse(&repo, "refs/tags/release"), Some(base));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn tracking_branch_names_do_not_include_namespace_hints() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "a", "a", "base");
    run_git_stdout(&root, &["remote", "add", "origin", "."]).unwrap();
    run_git_stdout(&root, &["update-ref", "refs/remotes/origin/topic", "HEAD"]).unwrap();
    run_git_stdout(&root, &["tag", "origin/topic"]).unwrap();
    let branch = symbolic_branch(&repo).unwrap();
    set_branch_upstream(&repo, &branch, Some("origin/topic")).unwrap();
    let list = branches(&repo, true).unwrap();
    assert_eq!(list.remote[0].name, "origin/topic");
    assert_eq!(list.local[0].upstream.as_deref(), Some("origin/topic"));
    assert_eq!(
        list.local[0].upstream_ref.as_deref(),
        Some("refs/remotes/origin/topic")
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_closed_diff_reader_does_not_start_another_preview() {
    let (root, repo) = temp_repo();
    let reader = ReadProcesses::default();
    reader.close();
    assert!(
        workdir_diff(&repo, "file.txt", WorkdirSource::Unstaged, false, &reader)
            .unwrap_err()
            .is_cancelled()
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn removed_directories_can_be_distinguished_from_transient_read_errors() {
    let (root, repo) = temp_repo();
    let missing = list_directory(&repo, "removed").unwrap_err();
    assert_eq!(
        serde_json::to_value(missing).unwrap()["code"],
        "folderMissing"
    );
    let denied = AppError::Io(std::io::ErrorKind::PermissionDenied.into());
    assert_eq!(serde_json::to_value(denied).unwrap()["code"], "io");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn diff_preview_keeps_line_endings_separate_from_patch_bytes() {
    let parsed = parse_unified_diff(
        b"@@ -1,2 +1,2 @@\n-old\r\n-no end\n\\ No newline at end of file\n+old\n+new\n",
        "a",
    )
    .unwrap();
    let preview = file_diff_from_parsed(&parsed, "a");
    assert_eq!(preview.lines[1].content, "old");
    assert_eq!(preview.lines[1].crlf, Some(true));
    assert_eq!(preview.lines[2].crlf, None);
    assert_eq!(preview.lines[3].crlf, Some(false));
    assert_eq!(parsed.hunks[0].lines[0].content.as_ref(), b"old\r\n");
}
