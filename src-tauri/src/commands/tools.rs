use super::{with_repo, with_repo_async};
use crate::error::AppResult;
use crate::git::WorkspaceSnapshot;
use crate::terminal::TerminalOption;
use crate::{blocking, editor, error, file_tools, git, platform, prefs, terminal};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub(crate) async fn open_in_file_manager(path: String) -> AppResult<()> {
    blocking(move || git::open_in_file_manager(&path)).await
}

#[tauri::command]
pub(crate) async fn open_mailto(email: String) -> AppResult<()> {
    blocking(move || editor::open_mailto(&email)).await
}

#[tauri::command]
pub(crate) async fn open_external_url(url: String) -> AppResult<()> {
    blocking(move || platform::open_url(&url)).await
}

#[tauri::command]
pub(crate) async fn reveal_in_file_manager(path: String) -> AppResult<()> {
    blocking(move || git::reveal_in_file_manager(&path)).await
}

#[tauri::command]
pub(crate) async fn ignore_patterns(
    repo_path: String,
    patterns: Vec<String>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::ignore_patterns(repo, &patterns)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_terminals() -> AppResult<Vec<TerminalOption>> {
    blocking(|| Ok(terminal::list_terminals())).await
}

#[tauri::command]
pub(crate) async fn list_editors() -> AppResult<Vec<editor::EditorOption>> {
    blocking(|| Ok(editor::list_editors())).await
}

#[tauri::command]
pub(crate) async fn open_in_editor(
    path: String,
    line: Option<u32>,
    app: AppHandle,
) -> AppResult<()> {
    blocking(move || {
        let prefs = prefs::load_prefs(&app)?;
        editor::open_in_editor(&path, line, &prefs.editor_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn open_git_file_in_editor(
    repo_path: String,
    source: git::FileSource,
    line: Option<u32>,
    app: AppHandle,
    files: State<'_, file_tools::ExternalFiles>,
) -> AppResult<()> {
    let files = files.inner().clone();
    with_repo_async(repo_path, move |repo| {
        let path = git::editor_file(repo, &source, &files)?;
        let prefs = prefs::load_prefs(&app)?;
        file_tools::open_editor(&path, line, &prefs.editor_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn open_diff_document(
    source: file_tools::DocumentSource,
    line: Option<u32>,
    external_diff: bool,
    app: AppHandle,
    files: State<'_, file_tools::ExternalFiles>,
) -> AppResult<()> {
    let files = files.inner().clone();
    blocking(move || {
        let pair = source.files(file_tools::FILE_LIMIT)?;
        let prefs = prefs::load_prefs(&app)?;
        if external_diff {
            file_tools::external_diff(pair, Some(&prefs.p4_diff_tool), move |message| {
                let _ = app.emit(
                    "tool-error",
                    ToolError {
                        message: error::redact_credentials(&message),
                    },
                );
            })
        } else {
            let path = files.editor(&pair)?;
            file_tools::open_editor(&path, line, &prefs.editor_id)
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_tool_config(repo_path: Option<String>) -> AppResult<git::ToolConfig> {
    blocking(move || match repo_path {
        Some(path) => with_repo(&path, |repo| Ok(git::read_tool_config(Some(repo)))),
        None => Ok(git::read_tool_config(None)),
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_tool_config(config: git::ToolConfig) -> AppResult<git::ToolConfig> {
    blocking(move || git::write_tool_config(&config)).await
}

#[tauri::command]
pub(crate) async fn list_gui_tools() -> AppResult<Vec<git::GuiToolOption>> {
    blocking(|| Ok(git::list_gui_tools())).await
}

#[tauri::command]
pub(crate) async fn gui_tool_found(value: String) -> AppResult<bool> {
    blocking(move || Ok(git::gui_tool_found(&value))).await
}

#[derive(Clone, Serialize)]
struct ToolError {
    message: String,
}

#[tauri::command]
pub(crate) async fn open_difftool(
    repo_path: String,
    source: git::FileSource,
    app: AppHandle,
) -> AppResult<()> {
    with_repo_async(repo_path, move |repo| {
        git::launch_difftool(repo, &source, move |message| {
            let _ = app.emit(
                "tool-error",
                ToolError {
                    message: error::redact_credentials(&message),
                },
            );
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn run_mergetool(repo_path: String, path: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| git::run_mergetool(repo, &path)).await
}
