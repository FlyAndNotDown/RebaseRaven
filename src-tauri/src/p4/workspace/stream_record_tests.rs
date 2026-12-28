use super::*;
#[test]
fn stream_records_are_kept_separate_from_file_records() {
    let row = parse_ztag(
        "... stream //project/dev\n... haveChange 40\n... action edit\n... change default\n",
    )
    .remove(0);
    let stream = stream_from_record(&row).unwrap();
    assert_eq!(stream.path, "//project/dev");
    assert_eq!(stream.base_change, "40");
    assert!(files_from_groups(
        &P4Connection {
            root: String::new(),
            port: String::new(),
            user: String::new(),
            client: String::new(),
            charset: String::new(),
            stream: None,
            server: String::new()
        },
        &indexed_groups(&row),
        false
    )
    .is_empty());
    let file = parse_ztag("... depotFile //project/dev/readme.md\n... rev 3\n").remove(0);
    assert!(stream_from_record(&file).is_none());
}
#[test]
fn shelf_and_submitted_metadata_expose_streams_without_inventing_files() {
    let row = parse_ztag(
        "... change 42\n... stream //project/dev\n... streamHaveChange 40\n... status submitted\n",
    )
    .remove(0);
    let shelf = change_from_record(&row, Vec::new(), true);
    assert!(shelf.stream.is_none());
    assert_eq!(shelf.shelved_stream.unwrap().base_change, "40");
    assert!(shelf.files.is_empty());
    let submitted = change_from_record(&row, Vec::new(), false);
    assert!(submitted.shelved_stream.is_none());
    assert_eq!(submitted.stream.unwrap().path, "//project/dev");
    assert!(submitted.files.is_empty());
}
