mod activity;
mod askpass;
mod avatars;
mod command_io;
mod commands;
mod diagnostics;
mod diff;
mod editor;
mod error;
mod file_tools;
mod fsutil;
mod git;
mod locate;
mod network;
mod p4;
mod persistence;
mod platform;
mod prefs;
mod recents;
mod repository_detection;
mod session;
mod sshkeys;
mod terminal;
mod updater;
mod watch;
mod window_state;

use std::sync::Once;

#[cfg(not(windows))]
use tauri::image::Image;
use tauri::webview::PageLoadEvent;
use tauri::Manager;

#[cfg(not(windows))]
const APP_ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

use error::{AppError, AppResult};
use persistence::SaveQueue;
use watch::WatchState;

/// Synchronous commands run on the main thread, so anything that touches the
/// disk or spawns processes goes through here instead.
async fn blocking<T, F>(f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|err| AppError::msg(err.to_string()))?
}

/// Runs the askpass helper mode when git or ssh launched this executable for a
/// credential prompt.
pub fn askpass_client() -> Option<i32> {
    askpass::run_client()
}

fn apply_window_chrome(window: &tauri::WebviewWindow, dark: bool) {
    let _ = window.set_theme(Some(if dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    }));
    #[cfg(windows)]
    apply_caption_color(window, dark);
}

#[cfg(windows)]
fn apply_caption_color(window: &tauri::WebviewWindow, dark: bool) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    // COLORREF 0x00BBGGRR matching --background in index.css
    let caption: u32 = if dark { 0x00_17_17_17 } else { 0x00_FB_FB_FB };
    let text: u32 = if dark { 0x00_FF_FF_FF } else { 0x00_00_00_00 };
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;
    unsafe {
        let handle = hwnd.0;
        dwm_set_color(handle, DWMWA_CAPTION_COLOR, caption);
        dwm_set_color(handle, DWMWA_BORDER_COLOR, caption);
        dwm_set_color(handle, DWMWA_TEXT_COLOR, text);
    }
}

#[cfg(windows)]
unsafe fn dwm_set_color(hwnd: *mut std::ffi::c_void, attr: u32, color: u32) {
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut std::ffi::c_void,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }
    unsafe {
        DwmSetWindowAttribute(hwnd, attr, (&color as *const u32).cast(), 4);
    }
}

#[cfg(target_os = "macos")]
fn macos_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
    // Close Window is omitted. Command-W closes the repository tab.
    let app_menu = Submenu::with_items(
        app,
        "RebaseRaven",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])
}

fn reveal_main_window(show: impl FnOnce()) {
    static ONCE: Once = Once::new();
    ONCE.call_once(show);
}

/// WebView2 opens its own find, print, and reload UI for Ctrl+F, Ctrl+P, F5,
/// and the other browser accelerators. Those never reach the page, so the
/// setting has to be turned off on the webview itself.
#[cfg(windows)]
fn silence_browser_shortcuts(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;
    let _ = window.with_webview(|webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let Ok(settings) = core.Settings() else {
            return;
        };
        let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() else {
            return;
        };
        let _ = settings.SetAreBrowserAcceleratorKeysEnabled(false);
    });
}

#[cfg(not(windows))]
fn silence_browser_shortcuts(_window: &tauri::WebviewWindow) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    platform::configure_main_webview(context.config_mut());
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(WatchState::default())
        .manage(file_tools::ExternalFiles::default())
        .manage(updater::UpdateManager::default());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu);
    builder
        .on_page_load(|webview, payload| {
            if payload.event() != PageLoadEvent::Finished || payload.url().scheme() == "about" {
                return;
            }
            let window = webview.window();
            reveal_main_window(|| {
                diagnostics::record(
                    diagnostics::Code::UiReady,
                    diagnostics::Status::Success,
                    None,
                );
                let _ = window.show();
                let _ = window.set_focus();
                let _ = webview.set_focus();
            });
        })
        .setup(|app| {
            app.manage(SaveQueue::start()?);
            let _ = diagnostics::initialize(app.handle());
            if let Ok(prefs) = prefs::load_prefs(app.handle()) {
                git::set_git_executable(&prefs.git_path);
                p4::set_p4_executable(&prefs.p4_path);
            }
            askpass::start(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                apply_window_chrome(&window, true);
                #[cfg(not(windows))]
                if let Ok(icon) = Image::from_bytes(APP_ICON_PNG) {
                    let _ = window.set_icon(icon);
                }
                window_state::restore(&window, app.handle());
                window_state::watch(&window, app.handle());
                #[cfg(target_os = "macos")]
                platform::watch_main_titlebar(&window);
                silence_browser_shortcuts(&window);
                // The page normally reveals the window. This covers a load that never finishes.
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(12));
                    if let Some(window) = app_handle.get_webview_window("main") {
                        reveal_main_window(|| {
                            let _ = window.show();
                            let _ = window.set_focus();
                            let webview: &tauri::Webview = window.as_ref();
                            let _ = webview.set_focus();
                        });
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::git_repo::initialize_repository,
            commands::git_repo::get_author_avatar,
            commands::system::get_diagnostic_summary,
            commands::system::clear_diagnostic_logs,
            commands::system::export_diagnostic_logs,
            commands::system::open_diagnostic_directory,
            commands::system::open_diagnostic_issues,
            updater::get_update_state,
            updater::check_for_update,
            updater::install_update,
            updater::restart_after_update,
            commands::system::list_recents,
            commands::system::forget_recent,
            commands::system::load_session,
            commands::system::save_session,
            commands::git_repo::clone_repository,
            commands::system::reserve_activity,
            commands::system::cancel_activity,
            commands::system::answer_askpass,
            commands::git_repo::open_repository,
            commands::git_repo::refresh_workspace,
            commands::git_repo::refresh_git_status,
            git::browse_commands::open_git_history_search,
            git::browse_commands::get_commits,
            git::browse_commands::get_branches,
            git::browse_commands::open_git_diff,
            git::browse_commands::get_workdir_diff,
            git::browse_commands::get_commit_details,
            git::browse_commands::get_commit_message,
            commands::git_repo::get_git_repository_settings,
            commands::git_repo::set_git_repository_settings,
            git::browse_commands::list_directory,
            git::browse_commands::open_git_file_search,
            git::browse_commands::search_files,
            git::browse_commands::read_file,
            git::browse_commands::file_blame,
            git::browse_commands::open_git_file_history,
            git::browse_commands::file_commits,
            git::browse_commands::get_commit_diff,
            git::browse_commands::compare_revisions,
            git::browse_commands::compare_file_diff,
            git::browse_commands::get_image_pair,
            commands::git_repo::stage_paths,
            commands::git_repo::unstage_paths,
            commands::git_repo::discard_paths,
            commands::git_repo::apply_lines,
            commands::git_repo::commit_changes,
            commands::git_repo::checkout_branch,
            commands::git_repo::checkout_detached,
            commands::git_repo::head_reflog,
            commands::git_repo::undo_last_commit,
            commands::git_repo::list_submodules,
            commands::git_repo::submodule_catalog,
            commands::git_repo::submodule_settings,
            commands::git_repo::add_submodule,
            commands::git_repo::edit_submodule,
            commands::git_repo::sync_submodules,
            commands::git_repo::preview_submodule_removal,
            commands::git_repo::remove_submodule,
            commands::git_repo::update_submodules,
            commands::git_repo::list_worktrees,
            commands::git_repo::preview_worktree_change,
            commands::git_repo::change_worktree,
            commands::git_repo::add_worktree,
            commands::git_repo::remove_worktree,
            commands::git_repo::prune_worktrees,
            commands::git_repo::fetch_remote,
            commands::git_repo::fetch_in_background,
            commands::git_repo::pull_remote,
            commands::git_repo::push_remote,
            commands::git_history::create_branch,
            commands::git_history::rename_branch,
            commands::git_history::set_branch_upstream,
            commands::git_history::create_tag,
            commands::git_history::delete_tag,
            commands::git_history::push_tag,
            commands::git_history::delete_remote_tag,
            commands::git_history::delete_branch,
            commands::git_history::revert_commit,
            commands::git_history::cherry_pick_commit,
            commands::git_history::rebase_plan,
            commands::git_history::rebase_onto,
            commands::git_history::rebase_interactive,
            commands::git_history::rebase_continue,
            commands::git_history::rebase_skip,
            commands::git_history::rebase_abort,
            commands::git_history::merge_ref,
            commands::git_history::operation_continue,
            commands::git_history::operation_abort,
            commands::git_history::sparse_checkout_state,
            commands::git_history::git_lfs_state,
            commands::git_history::git_lfs_action,
            commands::git_history::preview_sparse_checkout,
            commands::git_history::apply_sparse_checkout,
            commands::git_history::resolve_conflict,
            commands::git_history::conflict_view,
            commands::git_history::save_conflict,
            commands::git_history::reset_to_commit,
            commands::git_history::write_commit_patch,
            commands::git_history::apply_patch,
            commands::git_history::add_remote,
            commands::git_history::probe_remote_url,
            commands::git_history::set_remote_url,
            commands::git_history::rename_remote,
            commands::git_history::remote_push_settings,
            commands::git_history::set_remote_push_urls,
            commands::git_history::delete_remote,
            commands::git_history::stash_save,
            commands::git_history::stash_apply,
            commands::git_history::stash_pop,
            commands::git_history::stash_drop,
            commands::git_history::get_stash_details,
            commands::git_history::get_stash_diff,
            commands::settings::get_git_identity,
            commands::settings::set_git_identity,
            commands::tools::open_in_file_manager,
            commands::tools::open_mailto,
            commands::tools::open_external_url,
            commands::tools::reveal_in_file_manager,
            commands::tools::ignore_patterns,
            commands::tools::list_terminals,
            commands::tools::list_editors,
            commands::tools::open_in_editor,
            commands::tools::open_git_file_in_editor,
            commands::tools::open_diff_document,
            commands::tools::get_tool_config,
            commands::tools::set_tool_config,
            commands::tools::list_gui_tools,
            commands::tools::gui_tool_found,
            commands::tools::open_difftool,
            commands::tools::run_mergetool,
            commands::settings::git_executables,
            commands::settings::check_git_executable,
            commands::system::detect_repository,
            commands::perforce::p4_open,
            commands::perforce::p4_refresh_pending,
            commands::perforce::p4_pending_files,
            commands::perforce::p4_submitted,
            commands::perforce::p4_list_users,
            commands::perforce::p4_list_clients,
            commands::perforce::p4_describe,
            commands::perforce::p4_opened_diff,
            p4::shelves_commands::p4_shelf_diff,
            commands::perforce::p4_revision_diff,
            commands::perforce::p4_filelog,
            commands::perforce::p4_path_history,
            commands::perforce::p4_compare_files,
            commands::perforce::p4_annotate,
            commands::perforce::p4_image_pair,
            commands::perforce::p4_locate,
            commands::perforce::p4_list_dir,
            commands::perforce::p4_list_depot,
            commands::perforce::p4_listing_status,
            commands::perforce::p4_search_depot,
            commands::perforce::p4_cancel_depot_search,
            commands::perforce::p4_open_workspace_search,
            commands::perforce::p4_search_files,
            commands::perforce::p4_search_submitted,
            commands::perforce::p4_save_workspace,
            commands::perforce::p4_workspace_settings,
            commands::perforce::p4_preview_integration,
            commands::perforce::p4_apply_integration,
            commands::perforce::p4_stream_work,
            commands::perforce::p4_preview_stream_work,
            commands::perforce::p4_apply_stream_work,
            commands::perforce::p4_stream_change_diff,
            commands::perforce::p4_list_specs,
            commands::perforce::p4_new_stream_spec,
            commands::perforce::p4_read_stream_spec,
            commands::perforce::p4_save_stream_spec,
            commands::perforce::p4_delete_stream_spec,
            commands::perforce::p4_read_spec,
            commands::perforce::p4_save_spec,
            commands::perforce::p4_delete_spec,
            commands::perforce::p4_label_files,
            commands::perforce::p4_preview_label_tag,
            commands::perforce::p4_apply_label_tag,
            commands::perforce::p4_apply_switch,
            commands::perforce_workspace::p4_submit,
            commands::perforce_workspace::p4_save_change,
            commands::perforce_workspace::p4_new_change,
            commands::perforce_workspace::p4_delete_change,
            commands::perforce_workspace::p4_move_file,
            commands::perforce_workspace::p4_reopen,
            commands::perforce_workspace::p4_revert,
            commands::perforce_workspace::p4_revert_unchanged,
            p4::shelves_commands::p4_submit_shelf,
            p4::shelves_commands::p4_shelve,
            p4::shelves_commands::p4_delete_shelf,
            commands::perforce_workspace::p4_resolve_view,
            commands::perforce_workspace::p4_manual_resolve_view,
            commands::perforce_workspace::p4_manual_resolve_apply,
            commands::perforce_workspace::p4_manual_resolve_external,
            commands::perforce_workspace::p4_resolve_accept,
            commands::perforce_workspace::p4_get_revision,
            commands::perforce_workspace::p4_revision_targets,
            commands::perforce_workspace::p4_sync,
            commands::perforce_workspace::p4_preview_reconcile,
            commands::perforce_workspace::p4_preview_clean,
            commands::perforce_workspace::p4_apply_clean,
            commands::perforce_workspace::p4_apply_reconcile,
            commands::perforce_workspace::p4_file_action,
            commands::perforce_workspace::p4_preview_integrate,
            p4::shelves_commands::p4_list_shelves,
            p4::shelves_commands::p4_shelf_detail,
            p4::shelves_commands::p4_preview_unshelve,
            p4::shelves_commands::p4_restore_shelf,
            commands::perforce_workspace::p4_preview_stream,
            commands::perforce_workspace::p4_apply_stream,
            commands::perforce_workspace::p4_apply_integrate,
            commands::perforce_workspace::p4_preview_undo,
            commands::perforce_workspace::p4_apply_undo,
            commands::perforce_workspace::p4_login,
            commands::perforce_workspace::p4_check_connection,
            commands::perforce_workspace::p4_list_streams,
            commands::perforce_workspace::p4_list_depot_dirs,
            commands::perforce_workspace::p4_prepare_client,
            commands::perforce_workspace::p4_create_workspace,
            commands::settings::p4_executables,
            commands::settings::check_p4_executable,
            commands::settings::list_ssh_keys,
            commands::settings::preview_ssh_key,
            commands::settings::generate_ssh_key,
            commands::settings::import_ssh_key,
            commands::settings::delete_ssh_key,
            commands::settings::get_prefs,
            commands::settings::set_prefs,
            commands::settings::save_panel_layouts,
            commands::system::open_in_terminal,
            commands::system::sync_watches,
            commands::system::sync_window_chrome
        ])
        .build(context)
        .expect("error while building RebaseRaven")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<SaveQueue>().finish();
                app.state::<file_tools::ExternalFiles>().clear();
            }
        });
}
