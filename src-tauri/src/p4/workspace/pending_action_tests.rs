use super::changelists::{revert_unchanged_args, validate_shelf_submission};
use super::*;
fn connection() -> P4Connection {
    P4Connection {
        root: String::new(),
        port: String::new(),
        user: "alice".into(),
        client: "alice-main".into(),
        charset: String::new(),
        stream: None,
        server: String::new(),
    }
}
#[test]
fn unchanged_revert_keeps_the_requested_scope() {
    let connection = connection();
    assert_eq!(
        revert_unchanged_args(&connection, Some("42"), &[]).unwrap(),
        ["revert", "-a", "-c", "42", "//alice-main/..."]
    );
    assert_eq!(
        revert_unchanged_args(
            &connection,
            Some("default"),
            &["//depot/main/app.ts".into()]
        )
        .unwrap(),
        ["revert", "-a", "-c", "default", "//depot/main/app.ts"]
    );
    assert_eq!(
        revert_unchanged_args(&connection, None, &["//depot/main/app.ts".into()]).unwrap(),
        ["revert", "-a", "//depot/main/app.ts"]
    );
    assert!(revert_unchanged_args(&connection, Some("-a"), &[]).is_err());
    assert!(revert_unchanged_args(&connection, None, &[String::new()]).is_err());
}
#[test]
fn shelf_submission_rejects_opened_or_foreign_changes() {
    let connection = connection();
    let mut change = P4Changelist {
        id: "42".into(),
        user: "alice".into(),
        client: "alice-main".into(),
        status: "pending".into(),
        description: "Update navigation".into(),
        time: 0,
        shelved: true,
        files: Vec::new(),
        stream: None,
        shelved_stream: None,
    };
    assert!(validate_shelf_submission(&connection, &change).is_ok());
    change.stream = Some(P4StreamChange {
        path: "//project/main".into(),
        base_change: "40".into(),
    });
    assert!(validate_shelf_submission(&connection, &change).is_err());
    change.stream = None;
    change.files.push(P4File {
        depot_path: "//project/main/app.ts".into(),
        local_path: String::new(),
        action: "edit".into(),
        rev: "1".into(),
        digest: String::new(),
        file_size: String::new(),
        shelved: true,
        binary: false,
        status: String::new(),
        detail: String::new(),
    });
    assert!(validate_shelf_submission(&connection, &change).is_ok());
    change.files[0].shelved = false;
    assert!(validate_shelf_submission(&connection, &change).is_err());
    change.files.clear();
    change.user = "bob".into();
    assert!(validate_shelf_submission(&connection, &change).is_err());
    change.user = "alice".into();
    change.shelved = false;
    assert!(validate_shelf_submission(&connection, &change).is_err());
}

#[test]
fn numbered_changes_require_positive_ids_before_invoking_the_cli() {
    for invalid in ["", "default", "-1", "0", "42...", "1 2"] {
        assert!(require_numbered(invalid).is_err());
    }
    assert_eq!(require_numbered(" 42 ").unwrap(), "42");
}
