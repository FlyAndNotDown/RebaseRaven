use crate::error::{AppError, AppResult};
use crate::persistence::{SaveKind, SaveQueue};
use crate::recents::RecentRepo;
use crate::session::AppSession;
use crate::watch::WatchState;
use crate::{
    activity, apply_window_chrome, askpass, blocking, diagnostics, git, prefs, recents,
    repository_detection, session, terminal, watch,
};
use std::path::Path;
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub(crate) async fn list_recents(app: AppHandle) -> AppResult<Vec<RecentRepo>> {
    blocking(move || recents::load_recents(&app)).await
}

#[tauri::command]
pub(crate) async fn forget_recent(
    path: String,
    vcs: Option<String>,
    app: AppHandle,
) -> AppResult<Vec<RecentRepo>> {
    blocking(move || recents::forget_repo(&app, &path, vcs.as_deref())).await
}

#[tauri::command]
pub(crate) async fn load_session(app: AppHandle) -> AppResult<AppSession> {
    blocking(move || session::load_session(&app)).await
}

#[tauri::command]
pub(crate) async fn get_diagnostic_summary(app: AppHandle) -> AppResult<diagnostics::Summary> {
    blocking(move || diagnostics::summary(&app)).await
}

#[tauri::command]
pub(crate) async fn clear_diagnostic_logs(app: AppHandle) -> AppResult<()> {
    blocking(move || diagnostics::clear(&app)).await
}

#[tauri::command]
pub(crate) async fn export_diagnostic_logs(
    destination: String,
    app: AppHandle,
) -> AppResult<diagnostics::ExportResult> {
    blocking(move || diagnostics::export(&app, Path::new(&destination))).await
}

#[tauri::command]
pub(crate) async fn open_diagnostic_directory(app: AppHandle) -> AppResult<()> {
    blocking(move || diagnostics::open_directory(&app)).await
}

#[tauri::command]
pub(crate) async fn open_diagnostic_issues() -> AppResult<()> {
    blocking(diagnostics::open_issues).await
}

#[tauri::command]
pub(crate) fn save_session(
    session: AppSession,
    app: AppHandle,
    writes: State<'_, SaveQueue>,
) -> AppResult<()> {
    writes.enqueue(SaveKind::Session, move || {
        if session::save_session(&app, session).is_err() {
            diagnostics::record(
                diagnostics::Code::SaveSession,
                diagnostics::Status::Failure,
                None,
            );
        }
    })
}

#[tauri::command]
pub(crate) fn reserve_activity(
    webview: tauri::Webview,
    id: String,
) -> AppResult<tauri::ResourceId> {
    Ok(webview
        .resources_table()
        .add(activity::Reservation::new(id)?))
}

#[tauri::command]
pub(crate) fn cancel_activity(id: String) -> bool {
    activity::cancel_activity(&id)
}

#[tauri::command]
pub(crate) fn answer_askpass(id: u64, answer: Option<String>) -> AppResult<()> {
    askpass::answer(id, answer)
}

#[tauri::command]
pub(crate) async fn detect_repository(
    path: String,
) -> AppResult<repository_detection::RepoDetection> {
    blocking(move || repository_detection::detect_repository(&path)).await
}

#[tauri::command]
pub(crate) async fn open_in_terminal(path: String, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let prefs = prefs::load_prefs(&app)?;
        terminal::open_in_terminal(&path, &prefs.terminal_id)
    })
    .await
}

#[tauri::command]
pub(crate) fn sync_watches(
    paths: Vec<String>,
    app: AppHandle,
    state: State<WatchState>,
) -> AppResult<()> {
    git::retain_log_streams(&paths);
    watch::sync_watches(&app, &state, paths)
}

#[tauri::command]
pub(crate) fn sync_window_chrome(theme: String, app: AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::msg("main window missing"))?;
    apply_window_chrome(&window, theme != "light");
    Ok(())
}
