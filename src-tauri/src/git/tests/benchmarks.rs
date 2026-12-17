//! Opt-in workloads for comparing local builds. Setup is outside the timed sections.
use super::*;
use std::fmt::Write;
use std::time::Instant;

#[test]
#[ignore = "imports 100,000 local commits"]
fn bench_file_history_walk() {
    let (root, repo) = temp_repo();
    let mut input = String::new();
    for index in 0..100_000 {
        let path = if index < 98_000 {
            "before.txt"
        } else {
            "after.txt"
        };
        writeln!(input, "commit refs/heads/history\ncommitter Example <dev@example.invalid> {} +0000\ndata 4\nedit", 1_600_000_000 + index).unwrap();
        if index == 98_000 {
            input.push_str("R before.txt after.txt\n");
        } else {
            writeln!(input, "M 100644 inline {path}\ndata 6\n{index:06}").unwrap();
        }
        input.push('\n');
    }
    input.push_str("done\n");
    run_git_input(
        &root,
        &["fast-import", "--quiet", "--done"],
        input.as_bytes(),
    )
    .unwrap();
    run_git_stdout(&root, &["symbolic-ref", "HEAD", "refs/heads/history"]).unwrap();
    let start = Instant::now();
    let history = FileHistory::open(&repo, "after.txt").unwrap();
    let mut ids = HashSet::new();
    for page in 0..50 {
        let items = history.page(80, page * 80).unwrap();
        assert_eq!(items.len(), 80);
        for item in items {
            let expected = if page < 25 { "after.txt" } else { "before.txt" };
            assert_eq!(item.path.as_deref(), Some(expected));
            assert!(ids.insert(item.id));
        }
        if matches!(page, 0 | 9 | 49) {
            println!("{} file revisions: {:?}", ids.len(), start.elapsed());
        }
    }
    tauri::Resource::close(history);
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "builds a 100,000-entry index"]
fn bench_large_index() {
    let (root, repo) = temp_repo();
    let blob = run_git_input(&root, &["hash-object", "-w", "--stdin"], b"sample").unwrap();
    let oid = std::str::from_utf8(&blob).unwrap().trim();
    let mut input = String::new();
    for index in 0..100_000 {
        writeln!(
            input,
            "100644 {oid}\tsrc/{:03}/module-{index:06}.txt",
            index / 1000
        )
        .unwrap();
    }
    run_git_input(&root, &["update-index", "--index-info"], input.as_bytes()).unwrap();
    let search = FileSearchIndex::new(repo);
    let start = Instant::now();
    assert_eq!(search.page("module-099999", 1).unwrap().hits.len(), 1);
    println!("100k index, cold last hit: {:?}", start.elapsed());
    let start = Instant::now();
    assert!(search.page("no-such-file", 2).unwrap().hits.is_empty());
    println!("100k index, warm miss: {:?}", start.elapsed());
    drop(search);

    let changes = (0..10_000)
        .map(|n| format!(" M src/file-{n}.txt\0"))
        .collect::<String>();
    let start = Instant::now();
    let status = parse_porcelain(changes.as_bytes()).unwrap();
    println!("10k status rows: {:?}", start.elapsed());
    assert_eq!(status.unstaged.len(), 10_000);
    fs::remove_dir_all(root).unwrap();
}
