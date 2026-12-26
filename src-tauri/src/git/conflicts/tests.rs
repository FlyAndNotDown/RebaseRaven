use super::*;

fn fixture(paths: &[&str]) -> (tempfile::TempDir, Repository) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    run_git_stdout(root, &["init", "-q"]).unwrap();
    run_git_stdout(root, &["config", "core.autocrlf", "false"]).unwrap();
    let mut entries = String::new();
    for (stage, text) in [(2, "current\n"), (3, "incoming\n")] {
        let oid = run_git_input(root, &["hash-object", "-w", "--stdin"], text.as_bytes()).unwrap();
        let oid = std::str::from_utf8(&oid).unwrap().trim();
        for path in paths {
            entries.push_str(&format!("100644 {oid} {stage}\t{path}\0"));
        }
    }
    run_git_input(
        root,
        &["update-index", "-z", "--index-info"],
        entries.as_bytes(),
    )
    .unwrap();
    let repo = open_at(root).unwrap();
    (temp, repo)
}

#[test]
fn a_directory_of_conflicts_is_not_a_single_conflicted_file() {
    let (root, mut repo) = fixture(&["folder/a", "folder/b"]);
    assert!(resolve_conflict(&mut repo, "folder", "ours").is_err());
    assert!(!root.path().join("folder").exists());
    for file in ["folder/a", "folder/b"] {
        ensure_conflicted(&repo, file).unwrap();
    }
}

#[test]
fn an_exact_conflict_path_keeps_literal_characters_and_only_stages_that_file() {
    let file = if cfg!(unix) {
        "item[1]\tmore\nlines"
    } else {
        "item[1]"
    };
    let (root, mut repo) = fixture(&[file, "item1"]);
    resolve_conflict(&mut repo, file, "theirs").unwrap();
    assert_eq!(fs::read(root.path().join(file)).unwrap(), b"incoming\n");
    assert!(ensure_conflicted(&repo, file).is_err());
    ensure_conflicted(&repo, "item1").unwrap();
}

#[cfg(unix)]
#[test]
fn text_resolutions_do_not_follow_a_link_to_another_file() {
    let (root, mut repo) = fixture(&["link"]);
    let target = root.path().join("other");
    let contents = "<<<<<<< HEAD\ncurrent\n=======\nincoming\n>>>>>>> next\n";
    fs::write(&target, contents).unwrap();
    std::os::unix::fs::symlink("other", root.path().join("link")).unwrap();
    let view = conflict_view(&repo, "link").unwrap();
    assert!(view.binary && view.text.is_empty());
    assert!(save_conflict(&mut repo, "link", "edited\n").is_err());
    assert!(resolve_conflict(&mut repo, "link", "both").is_err());
    assert_eq!(fs::read_to_string(target).unwrap(), contents);
    ensure_conflicted(&repo, "link").unwrap();
}

#[test]
fn a_missing_file_can_be_recreated_only_at_its_exact_path() {
    let file = "sub/removed.txt";
    let (root, mut repo) = fixture(&[file]);
    for invalid in [
        "",
        "/sub/removed.txt",
        "sub/removed.txt/",
        "sub/../removed.txt",
        "sub",
    ] {
        assert!(save_conflict(&mut repo, invalid, "mistake").is_err());
    }
    assert!(!root.path().join("sub").exists());
    let text = "text with >>>>>>> inline\n";
    save_conflict(&mut repo, file, text).unwrap();
    assert_eq!(fs::read_to_string(root.path().join(file)).unwrap(), text);
    assert_eq!(
        run_git_stdout(root.path(), &["show", ":sub/removed.txt"]).unwrap(),
        text.as_bytes()
    );
    assert!(save_conflict(&mut repo, file, "stale").is_err());
    assert_eq!(fs::read_to_string(root.path().join(file)).unwrap(), text);
}

#[test]
fn resolving_both_replaces_only_the_selected_entry_and_keeps_the_file_mode() {
    let (root, mut repo) = fixture(&["selected"]);
    let selected = root.path().join("selected");
    let alias = root.path().join("other");
    let original = "start\n<<<<<<< HEAD\ncurrent\n=======\n>>>>>>> end\ntail\n";
    fs::write(&selected, original).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&selected, fs::Permissions::from_mode(0o750)).unwrap();
    }
    let mode = fs::metadata(&selected).unwrap().permissions();
    fs::hard_link(&selected, &alias).unwrap();
    resolve_conflict(&mut repo, "selected", "both").unwrap();
    assert_eq!(fs::read_to_string(alias).unwrap(), original);
    assert_eq!(
        fs::read_to_string(&selected).unwrap(),
        "start\ncurrent\ntail\n"
    );
    assert_eq!(fs::metadata(&selected).unwrap().permissions(), mode);
    assert!(ensure_conflicted(&repo, "selected").is_err());
}

#[cfg(unix)]
#[test]
fn conflict_text_never_passes_through_a_linked_directory() {
    let (root, mut repo) = fixture(&["folder/file"]);
    let other = root.path().join("other");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("file"), "unchanged\n").unwrap();
    std::os::unix::fs::symlink("other", root.path().join("folder")).unwrap();
    assert!(conflict_view(&repo, "folder/file").unwrap().binary);
    assert!(save_conflict(&mut repo, "folder/file", "resolved\n").is_err());
    assert_eq!(
        fs::read_to_string(other.join("file")).unwrap(),
        "unchanged\n"
    );
}
