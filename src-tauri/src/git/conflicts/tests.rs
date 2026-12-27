use super::*;

fn fixture(paths: &[&str]) -> (tempfile::TempDir, Repository) {
    staged_fixture(
        paths,
        &[(2, "100644", b"current\n"), (3, "100644", b"incoming\n")],
    )
}

fn staged_fixture(paths: &[&str], stages: &[(u8, &str, &[u8])]) -> (tempfile::TempDir, Repository) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    run_git_stdout(root, &["init", "-q"]).unwrap();
    run_git_stdout(root, &["config", "core.autocrlf", "false"]).unwrap();
    write_stages(root, paths, stages);
    let repo = open_at(root).unwrap();
    (temp, repo)
}

fn write_stages(root: &Path, paths: &[&str], stages: &[(u8, &str, &[u8])]) {
    let mut entries = String::new();
    for &(stage, mode, bytes) in stages {
        let oid = run_git_input(root, &["hash-object", "-w", "--stdin"], bytes).unwrap();
        let oid = std::str::from_utf8(&oid).unwrap().trim();
        for path in paths {
            entries.push_str(&format!("{mode} {oid} {stage}\t{path}\0"));
        }
    }
    run_git_input(
        root,
        &["update-index", "-z", "--index-info"],
        entries.as_bytes(),
    )
    .unwrap();
}

#[test]
fn conflict_previews_never_turn_invalid_or_binary_data_into_editable_text() {
    let (root, repo) = fixture(&["file"]);
    for bytes in [
        b"<<<<<<< HEAD\nbad \xff\n=======\nright\n>>>>>>> topic\n".as_slice(),
        b"<<<<<<< HEAD\nbad \0\n=======\nright\n>>>>>>> topic\n",
        b"\x80",
    ] {
        fs::write(root.path().join("file"), bytes).unwrap();
        let view = conflict_view(&repo, "file").unwrap();
        assert!(view.binary && view.text.is_empty() && view.fingerprint.is_none());
    }
}

#[test]
fn a_non_text_stage_is_not_mistaken_for_a_deletion() {
    let oversized = vec![b'x'; MAX_TEXT_BYTES as usize + 1];
    for (mode, bytes) in [
        ("100644", b"bad\0bytes".as_slice()),
        ("100644", b"bad\xffbytes"),
        ("100644", oversized.as_slice()),
        ("120000", b"link-target"),
    ] {
        let (_root, repo) =
            staged_fixture(&["file"], &[(2, "100644", b"current\n"), (3, mode, bytes)]);
        let view = conflict_view(&repo, "file").unwrap();
        assert!(view.binary && view.text.is_empty());
    }
}

#[test]
fn a_deleted_side_still_has_an_editable_empty_section() {
    let (_root, repo) = staged_fixture(&["file"], &[(3, "100644", b"only incoming")]);
    let view = conflict_view(&repo, "file").unwrap();
    assert!(!view.binary);
    assert_eq!(
        view.text,
        "<<<<<<< Current\n=======\nonly incoming\n>>>>>>> Incoming\n"
    );
}

#[test]
fn an_index_link_stays_non_editable_even_with_a_regular_worktree_copy() {
    let (root, mut repo) = staged_fixture(
        &["file"],
        &[(2, "120000", b"target"), (3, "120000", b"other")],
    );
    let text = "<<<<<<< HEAD\ntarget\n=======\nother\n>>>>>>> topic\n";
    let path = root.path().join("file");
    fs::write(&path, text).unwrap();
    assert!(conflict_view(&repo, "file").unwrap().binary);
    assert!(save_conflict(&mut repo, "file", "ambiguous", "").is_err());
    assert!(resolve_conflict(&mut repo, "file", "both").is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), text);
}

#[test]
fn both_sides_of_a_missing_worktree_copy_come_from_the_selected_index_entries() {
    let (_root, repo) = fixture(&["entry"]);
    let view = conflict_view(&repo, "entry").unwrap();
    assert_eq!(
        view.text,
        "<<<<<<< Current\ncurrent\n=======\nincoming\n>>>>>>> Incoming\n"
    );
    assert!(!view.binary);
}

#[test]
fn oversized_worktree_conflicts_never_offer_truncated_text() {
    let (root, repo) = fixture(&["file"]);
    let path = root.path().join("file");
    fs::write(&path, "<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> side\n").unwrap();
    let mut bytes = fs::read(&path).unwrap();
    bytes.resize(MAX_TEXT_BYTES as usize, b'x');
    fs::write(&path, &bytes).unwrap();
    let view = conflict_view(&repo, "file").unwrap();
    assert_eq!(view.text.as_bytes(), bytes);
    bytes.push(b'!');
    fs::write(&path, bytes).unwrap();
    let view = conflict_view(&repo, "file").unwrap();
    assert!(view.binary && view.text.is_empty());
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
    assert!(save_conflict(&mut repo, "link", "edited\n", "").is_err());
    assert!(resolve_conflict(&mut repo, "link", "both").is_err());
    assert_eq!(fs::read_to_string(target).unwrap(), contents);
    ensure_conflicted(&repo, "link").unwrap();
}

#[test]
fn external_edits_after_a_conflict_preview_are_never_staged_or_overwritten() {
    let (root, mut repo) = fixture(&["file"]);
    let path = root.path().join("file");
    let original = "<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic\n";
    fs::write(&path, original).unwrap();
    let view = conflict_view(&repo, "file").unwrap();
    assert_eq!(view.text, original);
    let edited = original.replace("left", "edit");
    fs::write(&path, &edited).unwrap();
    assert!(matches!(
        save_conflict(&mut repo, "file", "left\n", &view.fingerprint.unwrap()),
        Err(AppError::StaleReview(_))
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), edited);
    ensure_conflicted(&repo, "file").unwrap();
}

#[test]
fn a_new_worktree_copy_invalidates_a_preview_built_from_index_stages() {
    let (root, mut repo) = fixture(&["file"]);
    let view = conflict_view(&repo, "file").unwrap();
    assert!(!view.binary);
    let path = root.path().join("file");
    fs::write(&path, "").unwrap();
    assert!(matches!(
        save_conflict(&mut repo, "file", "outdated\n", &view.fingerprint.unwrap()),
        Err(AppError::StaleReview(_))
    ));
    assert_eq!(fs::read(&path).unwrap(), b"");
    ensure_conflicted(&repo, "file").unwrap();
}

#[test]
fn an_unchanged_marker_file_cannot_approve_new_index_versions_or_modes() {
    let (root, mut repo) = fixture(&["file"]);
    let path = root.path().join("file");
    let original = "<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic\n";
    fs::write(&path, original).unwrap();
    for stage in [
        (1, "100644", b"base\n".as_slice()),
        (2, "100644", b"changed\n"),
        (3, "100755", b"incoming\n"),
    ] {
        let view = conflict_view(&repo, "file").unwrap();
        assert_eq!(view.text, original);
        write_stages(root.path(), &["file"], &[stage]);
        assert!(matches!(
            save_conflict(&mut repo, "file", "left\n", &view.fingerprint.unwrap()),
            Err(AppError::StaleReview(_))
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        ensure_conflicted(&repo, "file").unwrap();
    }
}

#[test]
fn a_review_is_specific_to_one_path_and_ignores_unrelated_conflicts() {
    let (root, mut repo) = fixture(&["one", "two"]);
    let view = conflict_view(&repo, "one").unwrap();
    let fingerprint = view.fingerprint.unwrap();
    assert!(matches!(
        save_conflict(&mut repo, "two", "wrong file\n", &fingerprint),
        Err(AppError::StaleReview(_))
    ));
    assert!(!root.path().join("two").exists());
    write_stages(root.path(), &["two"], &[(3, "100644", b"changed\n")]);
    save_conflict(&mut repo, "one", "approved\n", &fingerprint).unwrap();
    assert_eq!(
        run_git_stdout(root.path(), &["show", ":one"]).unwrap(),
        b"approved\n"
    );
    ensure_conflicted(&repo, "two").unwrap();
}

#[test]
fn a_missing_file_can_be_recreated_only_at_its_exact_path() {
    let file = "sub/removed.txt";
    let (root, mut repo) = fixture(&[file]);
    let fingerprint = conflict_view(&repo, file).unwrap().fingerprint.unwrap();
    for invalid in [
        "",
        "/sub/removed.txt",
        "sub/removed.txt/",
        "sub/../removed.txt",
        "sub",
    ] {
        assert!(save_conflict(&mut repo, invalid, "mistake", &fingerprint).is_err());
    }
    assert!(!root.path().join("sub").exists());
    let text = "text with >>>>>>> inline\n";
    save_conflict(&mut repo, file, text, &fingerprint).unwrap();
    assert_eq!(fs::read_to_string(root.path().join(file)).unwrap(), text);
    assert_eq!(
        run_git_stdout(root.path(), &["show", ":sub/removed.txt"]).unwrap(),
        text.as_bytes()
    );
    assert!(save_conflict(&mut repo, file, "stale", &fingerprint).is_err());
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
    assert!(save_conflict(&mut repo, "folder/file", "resolved\n", "").is_err());
    assert_eq!(
        fs::read_to_string(other.join("file")).unwrap(),
        "unchanged\n"
    );
}
