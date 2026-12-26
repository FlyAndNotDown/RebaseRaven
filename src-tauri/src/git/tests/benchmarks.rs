//! Opt-in workloads for comparing local builds. Setup is outside the timed sections.
use super::*;
use std::fmt::Write;
use std::time::Instant;

#[test]
#[ignore = "reads effective Git identity and tool settings"]
fn bench_repository_config_queries() {
    let (root, repo) = temp_repo();
    for (key, value) in [
        ("diff.guitool", ""),
        ("diff.tool", "rebaseraven-diff"),
        (
            "difftool.rebaseraven-diff.cmd",
            "compare \"$LOCAL\" \"$REMOTE\"",
        ),
        ("merge.guitool", ""),
        ("merge.tool", "review"),
    ] {
        config_set_local(&repo, key, value).unwrap();
    }
    for _ in 0..9 {
        let start = Instant::now();
        assert!(identity_configured(&repo));
        let identity = start.elapsed();
        let start = Instant::now();
        let tools = read_tool_config(Some(&repo));
        println!("Identity {identity:?}, tools {:?}", start.elapsed());
        assert_eq!(tools.diff_tool, "compare");
        assert_eq!(tools.merge_tool, "review");
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "pages through a repository with 10,000 tags"]
fn bench_history_ref_pages() {
    let (root, repo) = temp_repo();
    let mut input = String::new();
    for index in 1..=2000 {
        writeln!(input, "commit refs/heads/history\nmark :{index}\ncommitter Example <dev@example.invalid> {} +0000\ndata 4\nedit\n", 1_600_000_000 + index).unwrap();
        for tag in 0..5 {
            writeln!(
                input,
                "reset refs/tags/release-{index}-{tag}\nfrom :{index}\n"
            )
            .unwrap();
        }
    }
    input.push_str("done\n");
    run_git_input(
        &root,
        &["fast-import", "--quiet", "--done"],
        input.as_bytes(),
    )
    .unwrap();
    run_git_stdout(&root, &["symbolic-ref", "HEAD", "refs/heads/history"]).unwrap();
    run_git_stdout(&root, &["pack-refs", "--all"]).unwrap();
    for _ in 0..5 {
        let reader = HistoryReader::search();
        let page = |skip| read_commits(&reader, &repo, 80, skip, None, &[], |_| {}).unwrap();
        let start = Instant::now();
        assert_eq!(page(0).len(), 80);
        let first = start.elapsed();
        let start = Instant::now();
        for index in 1..25 {
            let items = page(index * 80);
            assert_eq!(items.len(), 80);
            assert!(items
                .iter()
                .all(|item| item.refs.len() == 5 && item.on_current_branch));
        }
        println!(
            "10k tags: first page {first:?}, 24 following pages {:?}",
            start.elapsed()
        );
        tauri::Resource::close(reader);
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "filters 100,000 synthetic history rows"]
fn bench_history_text_search() {
    let labels = HashMap::new();
    let mut rows = String::new();
    for index in 0..100_000 {
        let subject = if index % 1000 == 0 {
            "Release notes"
        } else {
            "Update documentation"
        };
        writeln!(rows, "{index:040x}\0{index:07x}\0{subject}\0Example Author\0author@example.invalid\x001700000000\0{index:040x}").unwrap();
    }
    for (needle, expected) in [(None, 100_000), (Some("release"), 100)] {
        let start = Instant::now();
        let count = rows
            .lines()
            .filter_map(|line| parse_log_row(line.as_bytes(), needle, &labels))
            .count();
        println!("100k history rows, {count} matches: {:?}", start.elapsed());
        assert_eq!(count, expected);
    }
}

#[test]
#[ignore = "parses 100,000 lines of porcelain blame output"]
fn bench_blame_runs() {
    let ids = ["1".repeat(40), "2".repeat(40)];
    for run in [1, 1000] {
        let mut input = String::new();
        for line in 0..100_000 {
            let id = &ids[(line / run) % ids.len()];
            let number = line + 1;
            write!(input, "{id} {number} {number}").unwrap();
            if line % run == 0 {
                write!(input, " {run}").unwrap();
            }
            input.push('\n');
            if line == 0 || line == run {
                input.push_str("author Example\nauthor-time 100\nfilename sample.txt\n");
            }
            input.push_str("\tsample line\n");
        }
        let start = Instant::now();
        let hunks = parse_blame_porcelain(input.as_bytes(), "sample.txt").unwrap();
        println!("100k blame lines in runs of {run}: {:?}", start.elapsed());
        assert_eq!(hunks.len(), 100_000 / run);
        assert!(hunks
            .iter()
            .all(|h| h.count as usize == run && h.author == "Example"));
    }
}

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
    for _ in 0..5 {
        history.expire(Duration::ZERO);
        let start = Instant::now();
        let page = history.page(80, 40_000).unwrap();
        let replay = start.elapsed();
        let start = Instant::now();
        let next = history.page(80, 40_100).unwrap();
        println!(
            "Replay 40k revisions: {replay:?}, skip 20 more: {:?}",
            start.elapsed()
        );
        for (items, offset) in [(page, 40_000), (next, 40_100)] {
            assert_eq!(items.len(), 80);
            assert_eq!(items[0].timestamp, 1_600_099_999 - offset);
            assert!(items
                .iter()
                .all(|item| item.path.as_deref() == Some("before.txt")));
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
    let search = FileSearchIndex::new(repo.clone());
    let start = Instant::now();
    assert_eq!(search.page("module-099999", 1).unwrap().hits.len(), 1);
    println!("100k index, cold last hit: {:?}", start.elapsed());
    let start = Instant::now();
    assert!(search.page("no-such-file", 2).unwrap().hits.is_empty());
    println!("100k index, warm miss: {:?}", start.elapsed());
    let start = Instant::now();
    let directories = search.page("SRC", 3).unwrap();
    println!("100k index, shared directory: {:?}", start.elapsed());
    assert_eq!(directories.hits.len(), 1);
    assert!(directories.hits[0].dir && !directories.truncated);
    assert_eq!(directories.hits[0].path, "src");
    drop(search);

    run_git_stdout(&root, &["commit", "-q", "-m", "Initial import"]).unwrap();
    let id = head_id(&repo);

    for _ in 0..5 {
        let start = Instant::now();
        let row = pinned_commit(&repo, &id, &ReadProcesses::default()).unwrap();
        let elapsed = start.elapsed();
        assert_eq!(row.id, id);
        assert_eq!(row.summary, "Initial import");
        println!(
            "Pinned revision: {elapsed:?}, payload: {} bytes",
            serde_json::to_vec(&row).unwrap().len()
        );
    }

    let changes = (0..10_000)
        .map(|n| format!(" M src/file-{n}.txt\0"))
        .collect::<String>();
    let start = Instant::now();
    let status = parse_porcelain(changes.as_bytes()).unwrap();
    println!("10k status rows: {:?}", start.elapsed());
    assert_eq!(status.unstaged.len(), 10_000);
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "classifies search results across 2,000 separate folders"]
fn bench_file_kinds() {
    let (root, repo) = temp_repo();
    commit_file(&repo, &root, "README", "project", "base");
    let tip = head_id(&repo);
    let blob = run_git_input(&root, &["hash-object", "-w", "--stdin"], b"sample").unwrap();
    let id = std::str::from_utf8(&blob).unwrap().trim();
    let mut input = String::new();
    let mut paths = Vec::new();
    for index in 0..2000 {
        let path = format!("src/packages/module-{index:04}/example.bin");
        let (mode, oid) = if index % 100 == 0 {
            ("160000", tip.as_str())
        } else {
            ("100644", id)
        };
        writeln!(input, "{mode} {oid}\t{path}").unwrap();
        paths.push(path);
    }
    run_git_input(&root, &["update-index", "--index-info"], input.as_bytes()).unwrap();
    fs::write(root.join(".gitattributes"), "*.bin filter=lfs\n").unwrap();
    let paths: Vec<_> = paths.iter().map(|path| (path.as_str(), false)).collect();
    for _ in 0..5 {
        let start = Instant::now();
        let kinds = files::file_kinds(&repo, &paths, &|| Ok(())).unwrap();
        println!("2,000 folders: {:?}", start.elapsed());
        assert_eq!(kinds.len(), paths.len());
        for (index, &(path, _)) in paths.iter().enumerate() {
            let expected = if index % 100 == 0 {
                GitFileKind::Submodule
            } else {
                GitFileKind::Lfs
            };
            assert_eq!(kinds[path], expected);
        }
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "opens a synthetic working tree and reads real Git diffs"]
fn bench_workspace_reads() {
    let (root, repo) = temp_repo();
    let large = (0..10_000)
        .map(|i| format!("line {i}\n"))
        .collect::<String>();
    commit_file(&repo, &root, "large.txt", &large, "Add sample lines");
    fs::write(root.join("large.txt"), large.replace("line", "edited")).unwrap();
    for i in 0..1000 {
        fs::write(root.join(format!("item-{i}.txt")), "sample\n").unwrap();
    }
    let start = Instant::now();
    let mut opened = open_at(&root).unwrap();
    let initial = snapshot(&mut opened).unwrap();
    println!("Open and snapshot 1,001 changes: {:?}", start.elapsed());
    assert_eq!(initial.status.unstaged.len(), 1001);

    let start = Instant::now();
    let preview = workdir_diff(
        &opened,
        "large.txt",
        WorkdirSource::Unstaged,
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    println!(
        "10k edited lines: {:?}, {} preview lines, truncated={}",
        start.elapsed(),
        preview.diff.lines.len(),
        preview.diff.truncated
    );
    assert!(!preview.diff.lines.is_empty());

    let start = Instant::now();
    for i in 0..20 {
        let path = format!("item-{i}.txt");
        let preview = workdir_diff(
            &opened,
            &path,
            WorkdirSource::Untracked,
            false,
            &ReadProcesses::default(),
        )
        .unwrap();
        assert_eq!(preview.diff.path, path);
        assert!(!preview.diff.lines.is_empty());
    }
    println!("20 sequential file previews: {:?}", start.elapsed());

    fs::write(root.join("short.txt"), "x\n".repeat(500_000)).unwrap();
    let start = Instant::now();
    let preview = workdir_diff(
        &opened,
        "short.txt",
        WorkdirSource::Untracked,
        false,
        &ReadProcesses::default(),
    )
    .unwrap();
    println!("500k short untracked lines: {:?}", start.elapsed());
    assert!(preview.diff.truncated);
    assert_eq!(preview.diff.lines.len(), MAX_DIFF_LINES);
    fs::remove_dir_all(root).unwrap();
}
