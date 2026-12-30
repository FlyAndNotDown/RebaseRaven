use super::p4_progress_sink;
use crate::error::AppResult;
use crate::{activity, blocking, diagnostics, p4};
use p4::saved_login::{Account, Logins};
use tauri::AppHandle;

#[tauri::command]
pub(crate) async fn p4_submit(
    connection: p4::P4Connection,
    change_id: String,
    description: String,
    selection: p4::P4SubmitSelection,
) -> AppResult<()> {
    blocking(move || p4::submit(&connection, &change_id, &description, &selection)).await
}

#[tauri::command]
pub(crate) async fn p4_save_change(
    connection: p4::P4Connection,
    change_id: String,
    description: String,
) -> AppResult<String> {
    blocking(move || p4::save_change(&connection, &change_id, &description)).await
}

#[tauri::command]
pub(crate) async fn p4_new_change(
    connection: p4::P4Connection,
    description: String,
) -> AppResult<String> {
    blocking(move || p4::new_change(&connection, &description)).await
}

#[tauri::command]
pub(crate) async fn p4_delete_change(
    connection: p4::P4Connection,
    change_id: String,
) -> AppResult<()> {
    blocking(move || p4::delete_change(&connection, &change_id)).await
}

#[tauri::command]
pub(crate) async fn p4_move_file(
    connection: p4::P4Connection,
    source: String,
    destination: String,
) -> AppResult<()> {
    blocking(move || p4::move_file(&connection, &source, &destination)).await
}

#[tauri::command]
pub(crate) async fn p4_reopen(
    connection: p4::P4Connection,
    change_id: String,
    files: Vec<String>,
) -> AppResult<()> {
    blocking(move || p4::reopen(&connection, &change_id, &files)).await
}

#[tauri::command]
pub(crate) async fn p4_revert(
    connection: p4::P4Connection,
    files: Vec<p4::P4RevertFile>,
    delete_added: bool,
) -> AppResult<()> {
    blocking(move || p4::revert(&connection, files, delete_added)).await
}

#[tauri::command]
pub(crate) async fn p4_revert_unchanged(
    connection: p4::P4Connection,
    change_id: Option<String>,
    paths: Vec<String>,
) -> AppResult<()> {
    blocking(move || p4::revert_unchanged(&connection, change_id.as_deref(), &paths)).await
}

#[tauri::command]
pub(crate) async fn p4_resolve_view(
    connection: p4::P4Connection,
    path: String,
    ignore_whitespace: Option<bool>,
) -> AppResult<p4::P4ResolveView> {
    blocking(move || p4::resolve_view(&connection, &path, ignore_whitespace.unwrap_or(false))).await
}

#[tauri::command]
pub(crate) async fn p4_resolve_accept(
    connection: p4::P4Connection,
    path: String,
    mode: String,
) -> AppResult<()> {
    blocking(move || {
        let started = std::time::Instant::now();
        let result = p4::resolve_accept(&connection, &path, &mode);
        diagnostics::record_slow_or_failed(diagnostics::Code::PerforceResolve, started, &result);
        result
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_manual_resolve_view(
    connection: p4::P4Connection,
    path: String,
) -> AppResult<p4::P4ManualResolve> {
    blocking(move || p4::manual_resolve_view(&connection, &path)).await
}

#[tauri::command]
pub(crate) async fn p4_manual_resolve_external(
    connection: p4::P4Connection,
    path: String,
    text: String,
    fingerprint: String,
    tool: String,
) -> AppResult<String> {
    blocking(move || p4::manual_resolve_external(&connection, &path, &text, &fingerprint, &tool))
        .await
}

#[tauri::command]
pub(crate) async fn p4_manual_resolve_apply(
    connection: p4::P4Connection,
    path: String,
    text: String,
    fingerprint: String,
) -> AppResult<()> {
    blocking(move || p4::manual_resolve_apply(&connection, &path, &text, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_revision_targets(
    connection: p4::P4Connection,
    change_id: String,
) -> AppResult<Vec<String>> {
    blocking(move || p4::revision_targets(&connection, &change_id)).await
}

#[tauri::command]
pub(crate) async fn p4_get_revision(
    connection: p4::P4Connection,
    request: p4::P4GetRevision,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<p4::RevisionOutput> {
    blocking(move || {
        activity::with_cancel(activity_id.as_deref(), || {
            p4::get_revision(
                &connection,
                &request,
                p4_progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_sync(
    connection: p4::P4Connection,
    paths: Vec<String>,
    activity_id: Option<String>,
    auto_resolve: bool,
    app: AppHandle,
) -> AppResult<p4::P4SyncResult> {
    let started = std::time::Instant::now();
    let result = blocking(move || {
        activity::with_cancel(activity_id.as_deref(), || {
            p4::sync(
                &connection,
                &paths,
                auto_resolve,
                p4_progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await;
    let status = match &result {
        Ok(sync)
            if sync.output.failed
                || sync
                    .auto_resolve
                    .as_ref()
                    .is_some_and(|resolve| resolve.failed) =>
        {
            diagnostics::Status::Failure
        }
        _ => diagnostics::Status::of(&result),
    };
    diagnostics::record(
        diagnostics::Code::PerforceGetLatest,
        status,
        Some(started.elapsed()),
    );
    result
}

#[tauri::command]
pub(crate) async fn p4_preview_reconcile(
    connection: p4::P4Connection,
    scopes: Vec<String>,
    activity_id: String,
    folder: tauri::ipc::Channel<String>,
) -> AppResult<p4::P4ReconcilePreview> {
    blocking(move || {
        activity::with_cancel(Some(&activity_id), || {
            p4::preview_reconcile(&connection, &scopes, |dir| {
                let _ = folder.send(dir.to_string_lossy().into_owned());
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_preview_clean(
    connection: p4::P4Connection,
    request: p4::P4CleanRequest,
    activity_id: String,
    folder: tauri::ipc::Channel<String>,
) -> AppResult<p4::P4CleanPreview> {
    blocking(move || {
        activity::with_cancel(Some(&activity_id), || {
            p4::preview_clean(&connection, &request, |dir| {
                let _ = folder.send(dir.to_string_lossy().into_owned());
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_apply_clean(
    connection: p4::P4Connection,
    request: p4::P4CleanRequest,
    files: Vec<p4::FileApproval>,
    fingerprint: String,
) -> AppResult<String> {
    blocking(move || p4::apply_clean(&connection, &request, &files, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_reconcile(
    connection: p4::P4Connection,
    files: Vec<p4::FileApproval>,
    change_id: String,
    fingerprint: String,
    scopes: Vec<String>,
) -> AppResult<String> {
    blocking(move || p4::apply_reconcile(&connection, &files, &change_id, &fingerprint, &scopes))
        .await
}

#[tauri::command]
pub(crate) async fn p4_preview_stream(
    connection: p4::P4Connection,
    request: p4::P4StreamRequest,
) -> AppResult<p4::P4StreamPreview> {
    blocking(move || p4::preview_stream(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_stream(
    connection: p4::P4Connection,
    request: p4::P4StreamRequest,
    fingerprint: String,
) -> AppResult<String> {
    blocking(move || p4::apply_stream(&connection, &request, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_preview_integrate(
    connection: p4::P4Connection,
    request: p4::P4IntegrateRequest,
) -> AppResult<p4::P4OperationPreview> {
    blocking(move || p4::preview_integrate(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_integrate(
    connection: p4::P4Connection,
    request: p4::P4IntegrateRequest,
    fingerprint: String,
) -> AppResult<String> {
    blocking(move || p4::apply_integrate(&connection, &request, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_preview_undo(
    connection: p4::P4Connection,
    request: p4::P4UndoRequest,
) -> AppResult<p4::P4OperationPreview> {
    blocking(move || p4::preview_undo(&connection, &request)).await
}

#[tauri::command]
pub(crate) async fn p4_apply_undo(
    connection: p4::P4Connection,
    request: p4::P4UndoRequest,
    fingerprint: String,
) -> AppResult<String> {
    blocking(move || p4::apply_undo(&connection, &request, &fingerprint)).await
}

#[tauri::command]
pub(crate) async fn p4_file_action(
    connection: p4::P4Connection,
    action: String,
    paths: Vec<String>,
    change_id: Option<String>,
) -> AppResult<()> {
    blocking(move || p4::file_action(&connection, &action, &paths, change_id.as_deref())).await
}

#[tauri::command]
pub(crate) async fn p4_login(connection: p4::P4Connection, password: String) -> AppResult<()> {
    let password = zeroize::Zeroizing::new(password);
    blocking(move || p4::login(&connection, &password)).await
}

#[tauri::command]
pub(crate) async fn p4_remember_login(app: AppHandle, auth: p4::P4Auth) -> AppResult<bool> {
    blocking(move || Logins::new(&app)?.remember(auth)).await
}

#[tauri::command]
pub(crate) async fn p4_try_saved_login(
    app: AppHandle,
    account: Account,
    charset: String,
) -> AppResult<bool> {
    blocking(move || match Logins::new(&app) {
        Ok(logins) => logins.try_login(account, &charset),
        Err(_) => Ok(false),
    })
    .await
}

#[tauri::command]
pub(crate) async fn p4_saved_logins(app: AppHandle) -> AppResult<Vec<Account>> {
    blocking(move || Logins::new(&app)?.list()).await
}

#[tauri::command]
pub(crate) async fn p4_forget_login(app: AppHandle, account: Account) -> AppResult<()> {
    blocking(move || Logins::new(&app)?.forget(&account)).await
}

#[tauri::command]
pub(crate) async fn p4_check_connection(auth: p4::P4Auth) -> AppResult<p4::P4CheckedConnection> {
    blocking(move || p4::check_connection(&auth)).await
}

#[tauri::command]
pub(crate) async fn p4_list_streams(auth: p4::P4Auth) -> AppResult<Vec<p4::P4StreamOption>> {
    blocking(move || p4::list_streams(&auth)).await
}

#[tauri::command]
pub(crate) async fn p4_list_depot_dirs(
    auth: p4::P4Auth,
    path: String,
) -> AppResult<Vec<p4::P4DepotEntry>> {
    blocking(move || p4::list_depot_dirs(&auth, &path)).await
}

#[tauri::command]
pub(crate) async fn p4_prepare_client(auth: p4::P4Auth, client: String) -> AppResult<String> {
    blocking(move || p4::prepare_client(&auth, &client)).await
}

#[tauri::command]
pub(crate) async fn p4_create_workspace(
    request: p4::P4CreateRequest,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<p4::P4Connection> {
    blocking(move || p4::create_workspace(request, p4_progress_sink(&app, activity_id.as_deref())))
        .await
}
