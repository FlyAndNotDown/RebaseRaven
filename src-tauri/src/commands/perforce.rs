use super::p4_progress_sink;
use crate::error::{AppError, AppResult};
use crate::{blocking, diff, p4, recents};
use tauri::{AppHandle, Manager};

/// Keep the cancellation scope on the worker thread that runs the Perforce commands.
async fn cancellable_read<T: Send + 'static>(
    activity_id: String,
    read: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    blocking(move || crate::activity::with_cancel(Some(&activity_id), read)).await
}

#[tauri::command]
pub(crate) async fn p4_open(
    path: String,
    preview: Option<tauri::ipc::JavaScriptChannelId>,
    webview: tauri::Webview,
    app: AppHandle,
) -> AppResult<p4::P4Open> {
    let preview = preview.map(|id| id.channel_on(webview));
    blocking(move || {
        let opened = p4::open_workspace(&path, |connection, pending| {
            if let Some(channel) = preview {
                let _ = channel.send(p4::P4Open::Ready {
                    connection: connection.clone(),
                    pending: pending.to_vec(),
                });
            }
        })?;
        if let p4::P4Open::Ready { connection, .. } = &opened {
            let name = if connection.client.is_empty() {
                connection.root.clone()
            } else {
                connection.client.clone()
            };
            recents::remember_repo(&app, &connection.root, &name, "perforce")?;
        }
        Ok(opened)
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_refresh_pending(
    connection: p4::P4Connection,
    fresh: bool,
    app: AppHandle,
    activity_id: Option<String>,
    preview: Option<tauri::ipc::JavaScriptChannelId>,
    webview: tauri::Webview,
) -> AppResult<Vec<p4::P4Changelist>> {
    let preview = preview.map(|id| id.channel_on(webview));
    blocking(move || {
        p4::refresh_pending(
            &connection,
            fresh,
            |pending| {
                if let Some(channel) = preview {
                    let _ = channel.send(pending.to_vec());
                }
            },
            p4_progress_sink(&app, activity_id.as_deref()),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_pending_files(
    connection: p4::P4Connection,
    paths: Vec<String>,
) -> AppResult<Vec<p4::OpenedFile>> {
    blocking(move || p4::pending_files(&connection, &paths)).await
}

#[tauri::command]
pub(crate) async fn p4_submitted(
    connection: p4::P4Connection,
    user: Option<String>,
    client: Option<String>,
    limit: Option<usize>,
    before: Option<i64>,
) -> AppResult<p4::P4ChangePage> {
    blocking(move || {
        p4::submitted(
            &connection,
            user.as_deref().unwrap_or(""),
            client.as_deref().unwrap_or(""),
            limit.unwrap_or(50),
            before,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_list_users(connection: p4::P4Connection) -> AppResult<Vec<String>> {
    blocking(move || p4::list_users(&connection)).await
}

#[tauri::command]
pub(crate) async fn p4_list_clients(
    connection: p4::P4Connection,
    user: String,
) -> AppResult<Vec<String>> {
    blocking(move || p4::list_user_clients(&connection, &user)).await
}

#[tauri::command]
pub(crate) async fn p4_describe(
    connection: p4::P4Connection,
    change_id: String,
) -> AppResult<p4::P4Describe> {
    blocking(move || p4::describe(&connection, &change_id)).await
}

#[tauri::command]
pub(crate) async fn p4_opened_diff(
    connection: p4::P4Connection,
    path: String,
    ignore_whitespace: Option<bool>,
    activity_id: String,
) -> AppResult<p4::P4OpenedDiff> {
    cancellable_read(activity_id, move || {
        p4::opened_diff(&connection, &path, ignore_whitespace.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_revision_diff(
    connection: p4::P4Connection,
    depot_path: String,
    rev: String,
    ignore_whitespace: Option<bool>,
    activity_id: String,
) -> AppResult<diff::FileDiff> {
    cancellable_read(activity_id, move || {
        p4::revision_diff(
            &connection,
            &depot_path,
            &rev,
            ignore_whitespace.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_image_pair(
    connection: p4::P4Connection,
    source: p4::P4FileSource,
) -> AppResult<diff::ImagePair> {
    blocking(move || p4::image_pair(&connection, &source)).await
}

#[tauri::command]
pub(crate) async fn p4_annotate(
    connection: p4::P4Connection,
    depot_path: String,
    revision: String,
    activity_id: String,
) -> AppResult<Vec<p4::P4BlameLine>> {
    cancellable_read(activity_id, move || {
        p4::annotate(&connection, &depot_path, &revision)
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_compare_files(
    connection: p4::P4Connection,
    request: p4::P4CompareRequest,
    ignore_whitespace: Option<bool>,
) -> AppResult<p4::P4Comparison> {
    blocking(move || p4::compare_files(&connection, &request, ignore_whitespace.unwrap_or(false)))
        .await
}

#[tauri::command]
pub(crate) async fn p4_path_history(
    connection: p4::P4Connection,
    path: String,
    request: p4::P4PathHistoryRequest,
) -> AppResult<p4::P4ChangePage> {
    blocking(move || p4::path_history(&connection, &path, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_filelog(
    connection: p4::P4Connection,
    path: String,
    cursor: Option<p4::P4HistoryCursor>,
    activity_id: String,
) -> AppResult<p4::P4RevisionPage> {
    cancellable_read(activity_id, move || {
        p4::filelog(&connection, &path, cursor.as_ref())
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_locate(
    connection: p4::P4Connection,
    path: String,
) -> AppResult<p4::P4Location> {
    blocking(move || p4::locate(&connection, &path)).await
}

#[tauri::command]
pub(crate) async fn p4_list_dir(
    connection: p4::P4Connection,
    relative: String,
    preview: Option<tauri::ipc::JavaScriptChannelId>,
    webview: tauri::Webview,
) -> AppResult<Vec<p4::P4DirEntry>> {
    let preview = preview.map(|id| id.channel_on(webview));
    blocking(move || {
        p4::list_dir(&connection, &relative, |entries| {
            if let Some(channel) = preview {
                let _ = channel.send(entries.to_vec());
            }
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_list_depot(
    connection: p4::P4Connection,
    path: String,
) -> AppResult<Vec<p4::P4DirEntry>> {
    blocking(move || p4::list_depot(&connection, &path)).await
}

#[tauri::command]
pub(crate) async fn p4_listing_status(
    connection: p4::P4Connection,
    directory: String,
    depot: bool,
) -> AppResult<Vec<p4::P4EntryStatus>> {
    blocking(move || p4::listing_status(&connection, &directory, depot)).await
}

#[tauri::command]
pub(crate) async fn p4_search_depot(
    connection: p4::P4Connection,
    query: String,
    activity_id: String,
) -> AppResult<p4::P4FileSearch> {
    cancellable_read(activity_id, move || p4::search_depot(&connection, &query)).await
}

#[tauri::command]
pub(crate) fn p4_open_workspace_search(
    webview: tauri::Webview,
    connection: p4::P4Connection,
    query: String,
) -> tauri::ResourceId {
    webview
        .resources_table()
        .add(p4::WorkspaceSearch::new(connection, &query))
}

#[tauri::command]
pub(crate) async fn p4_search_files(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
    names: tauri::ipc::Channel<p4::P4FileSearch>,
) -> AppResult<p4::P4FileSearch> {
    let search = webview
        .resources_table()
        .get::<p4::WorkspaceSearch>(rid)
        .map_err(|_| AppError::cancelled())?;
    blocking(move || {
        search.page(|page| {
            let _ = names.send(page.clone());
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_search_submitted(
    connection: p4::P4Connection,
    user: Option<String>,
    client: Option<String>,
    query: String,
    before: Option<i64>,
    match_limit: Option<usize>,
    scan_limit: Option<usize>,
) -> AppResult<p4::P4ChangePage> {
    blocking(move || {
        p4::search_submitted(
            &connection,
            user.as_deref().unwrap_or(""),
            client.as_deref().unwrap_or(""),
            &query,
            before,
            match_limit.unwrap_or(40),
            scan_limit.unwrap_or(400),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_preview_integration(
    connection: p4::P4Connection,
    request: p4::P4IntegrationRequest,
) -> AppResult<p4::P4IntegrationPreview> {
    blocking(move || p4::preview_integration(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_integration(
    connection: p4::P4Connection,
    request: p4::P4IntegrationRequest,
    fingerprint: String,
) -> AppResult<String> {
    blocking(move || p4::apply_integration(&connection, &request, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_new_stream_spec(
    connection: p4::P4Connection,
    setup: p4::P4StreamSetup,
) -> AppResult<p4::P4StreamSpec> {
    blocking(move || p4::new_stream_spec(&connection, &setup)).await
}

#[tauri::command]
pub(crate) async fn p4_read_stream_spec(
    connection: p4::P4Connection,
    path: String,
) -> AppResult<p4::P4StreamSpec> {
    blocking(move || p4::read_stream_spec(&connection, &path)).await
}

#[tauri::command]
pub(crate) async fn p4_save_stream_spec(
    connection: p4::P4Connection,
    edit: p4::P4StreamSpecEdit,
    fingerprint: Option<String>,
) -> AppResult<p4::P4StreamSpec> {
    blocking(move || p4::save_stream_spec(&connection, &edit, fingerprint.as_deref())).await
}

#[tauri::command]
pub(crate) async fn p4_delete_stream_spec(
    connection: p4::P4Connection,
    path: String,
    fingerprint: String,
) -> AppResult<()> {
    blocking(move || p4::delete_stream_spec(&connection, &path, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_stream_work(connection: p4::P4Connection) -> AppResult<p4::P4StreamWork> {
    blocking(move || p4::stream_work(&connection)).await
}

#[tauri::command]
pub(crate) async fn p4_preview_stream_work(
    connection: p4::P4Connection,
    request: p4::P4StreamWorkRequest,
) -> AppResult<p4::P4StreamWorkPreview> {
    blocking(move || p4::preview_stream_work(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_stream_work(
    connection: p4::P4Connection,
    request: p4::P4StreamWorkRequest,
    fingerprint: String,
) -> AppResult<p4::P4StreamWork> {
    blocking(move || p4::apply_stream_work(&connection, &request, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_stream_change_diff(
    connection: p4::P4Connection,
    request: p4::P4StreamDiffRequest,
    ignore_whitespace: Option<bool>,
) -> AppResult<diff::FileDiff> {
    blocking(move || {
        p4::stream_change_diff(&connection, &request, ignore_whitespace.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_list_specs(
    connection: p4::P4Connection,
    kind: p4::P4SpecKind,
    query: String,
    owner: String,
) -> AppResult<p4::P4SpecPage> {
    blocking(move || p4::list_specs(&connection, kind, &query, &owner)).await
}

#[tauri::command]
pub(crate) async fn p4_read_spec(
    connection: p4::P4Connection,
    kind: p4::P4SpecKind,
    name: String,
) -> AppResult<p4::P4Spec> {
    blocking(move || p4::read_spec(&connection, kind, &name)).await
}

#[tauri::command]
pub(crate) async fn p4_save_spec(
    connection: p4::P4Connection,
    edit: p4::P4SpecEdit,
    fingerprint: Option<String>,
) -> AppResult<p4::P4Spec> {
    blocking(move || p4::save_spec(&connection, &edit, fingerprint.as_deref())).await
}

#[tauri::command]
pub(crate) async fn p4_delete_spec(
    connection: p4::P4Connection,
    kind: p4::P4SpecKind,
    name: String,
    fingerprint: String,
) -> AppResult<()> {
    blocking(move || p4::delete_spec(&connection, kind, &name, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_label_files(
    connection: p4::P4Connection,
    name: String,
) -> AppResult<p4::P4LabelFiles> {
    blocking(move || p4::label_files(&connection, &name)).await
}

#[tauri::command]
pub(crate) async fn p4_preview_label_tag(
    connection: p4::P4Connection,
    request: p4::P4LabelTagRequest,
) -> AppResult<p4::P4LabelTagPreview> {
    blocking(move || p4::preview_label_tag(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_label_tag(
    connection: p4::P4Connection,
    request: p4::P4LabelTagRequest,
    fingerprint: String,
) -> AppResult<String> {
    blocking(move || p4::apply_label_tag(&connection, &request, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_switch(
    connection: p4::P4Connection,
    request: p4::P4SwitchRequest,
) -> AppResult<p4::P4Connection> {
    blocking(move || p4::apply_switch(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_workspace_settings(
    connection: p4::P4Connection,
) -> AppResult<p4::P4WorkspaceSettings> {
    blocking(move || p4::workspace_settings(&connection)).await
}

#[tauri::command]
pub(crate) async fn p4_save_workspace(
    connection: p4::P4Connection,
    edit: p4::P4WorkspaceEdit,
    fingerprint: String,
) -> AppResult<p4::P4Connection> {
    blocking(move || p4::save_workspace(&connection, &edit, &fingerprint)).await
}

#[cfg(test)]
mod tests {
    use super::cancellable_read;
    use crate::activity::{cancel_activity, check_cancelled, Reservation};
    use tauri::async_runtime::block_on;

    #[test]
    fn queued_perforce_reads_honor_cancellation_before_dispatch() {
        let id = "queued-file-history";
        let _reservation = Reservation::new(id.into()).unwrap();
        assert!(cancel_activity(id));
        let result = block_on(cancellable_read::<()>(id.into(), || {
            panic!("unexpected read")
        }));
        assert!(result.unwrap_err().is_cancelled());
    }

    #[test]
    fn perforce_read_cancellation_follows_only_the_reserved_worker() {
        let id = "active-file-history";
        let other = "next-file-history";
        let _active = Reservation::new(id.into()).unwrap();
        let _next = Reservation::new(other.into()).unwrap();
        let result = block_on(cancellable_read(id.into(), move || {
            assert!(cancel_activity(id));
            check_cancelled()
        }));
        assert!(result.unwrap_err().is_cancelled());
        block_on(cancellable_read(other.into(), check_cancelled)).unwrap();
    }
}
