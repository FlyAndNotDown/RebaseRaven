//! Server-wide shelf discovery and restoration into a workspace.

mod restore;
use super::parse::{indexed_groups, ztag_records, ZtagRecord};
use super::review::{allow_empty, number, run};
use super::workspace::{
    annotate_pending, change_from_record, file_name_sort_key, files_from_groups, P4ChangePage,
    P4Changelist, P4Connection,
};
use crate::error::{AppError, AppResult};
pub use restore::{preview_unshelve, restore_shelf, P4UnshelveRequest};

pub fn list_shelves(
    connection: &P4Connection,
    user: &str,
    client: &str,
    before: Option<u64>,
    loaded: usize,
) -> AppResult<P4ChangePage> {
    list_shelves_with(user, client, before, loaded, &mut |args| {
        run(connection, args)
    })
}

/// A deep scan includes shelves already returned on earlier pages. Skip their
/// standard "change first" records without building maps for the discarded
/// fields. Leave other formats to the regular tagged parser and cursor check.
fn shelf_suffix(output: &str, before: Option<u64>) -> (usize, &str) {
    const HEADER: &str = "... change ";
    let Some(cursor) = before.filter(|_| output.starts_with(HEADER)) else {
        return (0, output);
    };
    let mut remaining = output;
    let mut skipped = 0;
    for line in output.split_inclusive('\n') {
        if let Some(value) = line.strip_prefix(HEADER) {
            if !value
                .trim_end_matches(['\r', '\n'])
                .parse::<u64>()
                .is_ok_and(|id| id >= cursor)
            {
                break;
            }
            skipped += 1;
        } else if line.starts_with("... ... ") {
            return (0, output);
        }
        remaining = &remaining[line.len()..];
    }
    (skipped, remaining)
}

fn list_shelves_with(
    user: &str,
    client: &str,
    before: Option<u64>,
    loaded: usize,
    run: &mut impl FnMut(&[&str]) -> AppResult<String>,
) -> AppResult<P4ChangePage> {
    // The client keeps the extra rows for its next 50-row pages. The count
    // only sizes the first scan. Concurrent shelf changes can shift offsets,
    // so the changelist number remains the exclusive cursor.
    const MAX_SCAN: usize = 100_000;
    let loaded = if before.is_some() {
        loaded.min(MAX_SCAN)
    } else {
        0
    };
    let batch = loaded.clamp(50, 500);
    let mut limit = (loaded + batch + 1).min(MAX_SCAN);
    if [user, client]
        .iter()
        .any(|value| value.starts_with('-') || value.chars().any(char::is_whitespace))
    {
        return Err(AppError::msg("Choose a Perforce user or workspace name."));
    }
    if before.is_some_and(|id| id <= 1) {
        return Ok(P4ChangePage {
            changes: Vec::new(),
            has_more: false,
            scanned_through: None,
        });
    }
    loop {
        let count = limit.to_string();
        let mut args = vec!["-ztag", "changes", "-s", "shelved", "-L", "-m", &count];
        if !user.trim().is_empty() {
            args.extend(["-u", user.trim()]);
        }
        if !client.trim().is_empty() {
            args.extend(["-c", client.trim()]);
        }
        // File revision ranges only select submitted changes. Shelf pagination
        // scans metadata and filters by the changelist id instead.
        let output = allow_empty(run(&args))?;
        let (mut rows, remaining) = shelf_suffix(&output, before);
        let mut changes = Vec::new();
        for record in ztag_records(remaining) {
            let Some(value) = record.get("change") else {
                continue;
            };
            rows += 1;
            let Ok(change) = value.parse::<i64>() else {
                continue;
            };
            if change <= 0 || before.is_some_and(|id| change as u64 >= id) {
                continue;
            }
            changes.push(change_from_record(&record, Vec::new(), true));
            if changes.len() > batch {
                break;
            }
        }
        if changes.len() > batch || rows < limit {
            let has_more = changes.len() > batch;
            changes.truncate(batch);
            let scanned_through = changes.last().and_then(|change| change.id.parse().ok());
            return Ok(P4ChangePage {
                changes,
                has_more,
                scanned_through,
            });
        }
        if limit >= MAX_SCAN {
            return Err(AppError::msg(
                "Too many shelves. Filter by user or workspace, or open a changelist by number.",
            ));
        }
        limit = (limit * 2).min(MAX_SCAN);
    }
}

fn shelf_record(connection: &P4Connection, change: &str) -> AppResult<(String, P4Changelist)> {
    let id = number(change)?;
    let output = run(connection, &["-ztag", "describe", "-S", "-s", &id])?;
    let record = shelf_metadata(&output, &id)?;
    let files = files_from_groups(connection, &indexed_groups(&record), true);
    // Never submit an entire shelf after a partial decode of its indexed fields.
    if record
        .keys()
        .filter(|key| {
            key.strip_prefix("depotFile")
                .is_some_and(|suffix| suffix.bytes().all(|c| c.is_ascii_digit()))
        })
        .count()
        != files.len()
    {
        return Err(AppError::msg("Could not read the complete shelf."));
    }
    if files.is_empty() && !record.contains_key("stream") {
        return Err(AppError::msg("This changelist has no shelved files."));
    }
    Ok((output, change_from_record(&record, files, true)))
}

fn shelf_metadata(output: &str, id: &str) -> AppResult<ZtagRecord> {
    // describe was given one id. A second record can also mean a repeated
    // field split that shelf in two, hiding files from review.
    let mut records = ztag_records(output);
    let record = records.next().unwrap_or_default();
    if record.get("change").map(String::as_str) != Some(id) || records.next().is_some() {
        return Err(AppError::msg("Could not read the complete shelf."));
    }
    Ok(record)
}

pub fn shelf_detail(connection: &P4Connection, change: &str) -> AppResult<P4Changelist> {
    shelf_record(connection, change).map(|(_, detail)| detail)
}

pub fn pending_shelf_detail(connection: &P4Connection, change: &str) -> AppResult<P4Changelist> {
    let mut detail = shelf_detail(connection, change)?;
    detail
        .files
        .sort_by_cached_key(|file| file_name_sort_key(&file.depot_path));
    annotate_pending(connection, std::slice::from_mut(&mut detail), |_, _| {});
    Ok(detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_incomplete_or_ambiguous_shelf_descriptions() {
        let valid = "... change 42\n... depotFile0 //project/a\n... action0 edit\n";
        assert_eq!(
            shelf_metadata(valid, "42").unwrap()["depotFile0"],
            "//project/a"
        );
        assert!(shelf_metadata(valid, "43").is_err());
        assert!(shelf_metadata("... depotFile0 //project/a\n", "42").is_err());
        assert!(shelf_metadata(&format!("{valid}... depotFile0 //project/b\n"), "42").is_err());
        assert!(shelf_metadata(&format!("{valid}... change 43\n"), "42").is_err());
        assert!(shelf_metadata("", "42").is_err());
    }

    #[test]
    fn only_numbered_shelves_can_advance_the_page_cursor() {
        let output = "... change invalid\n... change 42\n... change 0\n... change \n";
        for before in [None, Some(80)] {
            let page = list_shelves_with("", "", before, 0, &mut |_| Ok(output.into())).unwrap();
            assert_eq!(page.changes.len(), 1);
            assert_eq!(page.changes[0].id, "42");
            assert_eq!(page.scanned_through, Some(42));
        }
    }

    #[test]
    fn pages_shelves_by_metadata_without_submitted_file_revision_ranges() {
        let mut limits = Vec::new();
        let page = list_shelves_with("alice", "workstation", Some(60), 50, &mut |args| {
            assert!(!args.iter().any(|arg| arg.starts_with("//")));
            assert!(args.windows(2).any(|pair| pair == ["-u", "alice"]));
            assert!(args.windows(2).any(|pair| pair == ["-c", "workstation"]));
            let limit = args[args.iter().position(|arg| *arg == "-m").unwrap() + 1].parse::<usize>().unwrap();
            limits.push(limit);
            Ok((1..=120).rev().take(limit).map(|id| format!("... change {id}\n... user alice\n... client dev-pc\n... status pending\n\n")).collect())
        }).unwrap();
        assert_eq!(limits, [101, 202]);
        assert_eq!(page.changes.len(), 50);
        assert_eq!(page.changes.first().unwrap().id, "59");
        assert_eq!(page.scanned_through, Some(10));
        assert!(page.has_more);
    }

    #[test]
    fn shelf_pagination_uses_actual_ids_and_preserves_multiline_descriptions() {
        for text in [
            "... change 105\r\n... desc text ... change 8\r\n... change 97\r\n... desc one\r\n  two",
            "... user alice\n... change 105\n... user bob\n... change 97\n... desc one\ntwo",
            "... change 105\n... ... change 97\n... desc one\ntwo",
        ] {
            let page = list_shelves_with("", "", Some(100), 50, &mut |_| Ok(text.into())).unwrap();
            assert_eq!(page.changes.len(), 1);
            assert_eq!(page.changes[0].id, "97");
            assert_eq!(page.changes[0].description, "one\ntwo");
            assert_eq!(page.scanned_through, Some(97));
            assert!(!page.has_more);
        }
    }

    #[test]
    fn deep_scan_uses_the_known_prefix_once_and_caps_the_returned_batch() {
        let mut calls = 0;
        let page = list_shelves_with("", "", Some(5001), 5000, &mut |args| {
            calls += 1;
            assert_eq!(args.last(), Some(&"5501"));
            Ok((4500..=10000)
                .rev()
                .map(|id| format!("... change {id}\n"))
                .collect())
        })
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(page.changes.len(), 500);
        assert_eq!(page.changes[0].id, "5000");
        assert_eq!(page.scanned_through, Some(4501));
        assert!(page.has_more);
    }

    #[test]
    fn returns_the_last_page_and_propagates_permission_errors() {
        let page = list_shelves_with("", "", Some(3), 0, &mut |_| {
            Ok("... change 8\n\n... change 2\n\n".into())
        })
        .unwrap();
        assert_eq!(page.changes.len(), 1);
        assert!(!page.has_more);
        assert!(
            list_shelves_with("", "", None, 0, &mut |_| Err(AppError::msg(
                "Permission denied"
            )))
            .is_err()
        );
    }

    #[test]
    #[ignore = "scans synthetic shelf metadata without a server"]
    fn bench_shelf_pages() {
        let records = (1..=10_000).rev().map(|id|
            format!("... change {id}\n... user alice\n... client sample\n... desc Update file {id}\n\n")
        ).collect::<Vec<_>>();
        let mut before = None;
        let mut loaded = 0;
        let mut calls = 0;
        let mut rows = 0;
        let start = std::time::Instant::now();
        while loaded < 5000 {
            let page = list_shelves_with("", "", before, loaded, &mut |args| {
                let limit = args.last().unwrap().parse::<usize>().unwrap();
                calls += 1;
                rows += limit;
                Ok(records[..limit].concat())
            })
            .unwrap();
            assert!(page.has_more && !page.changes.is_empty());
            for item in &page.changes {
                assert_eq!(item.id, (10_000 - loaded).to_string());
                loaded += 1;
            }
            before = page.scanned_through.map(|id| id as u64);
        }
        println!("First 5k shelves: {calls} scans, {rows} requested rows, {loaded} including read-ahead in {:?}", start.elapsed());
        assert!(calls <= 14 && rows < 32_000);
    }

    #[test]
    fn rejects_invalid_shelf_filters_before_running_a_command() {
        for (user, client) in [
            ("-alice", ""),
            ("", "-workspace"),
            ("a b", ""),
            ("", "a\nb"),
        ] {
            assert!(list_shelves_with(user, client, None, 0, &mut |_| {
                panic!("Invalid filters must not reach Perforce")
            })
            .is_err());
        }
    }
}
