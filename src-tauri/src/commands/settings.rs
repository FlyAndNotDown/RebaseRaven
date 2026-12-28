use crate::error::AppResult;
use crate::git::GitIdentity;
use crate::persistence::{SaveKind, SaveQueue};
use crate::prefs::AppPrefs;
use crate::{avatars, blocking, diagnostics, git, p4, prefs, sshkeys};
use serde::Serialize;
use tauri::{AppHandle, State};

#[tauri::command]
pub(crate) async fn get_git_identity() -> AppResult<GitIdentity> {
    blocking(git::read_git_identity).await
}

#[tauri::command]
pub(crate) async fn set_git_identity(identity: GitIdentity) -> AppResult<GitIdentity> {
    blocking(move || {
        git::write_git_identity(&identity.name, &identity.email)?;
        git::read_git_identity()
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitExecutables {
    path_git: Option<String>,
    active: Option<String>,
}

#[tauri::command]
pub(crate) async fn git_executables() -> AppResult<GitExecutables> {
    blocking(|| {
        Ok(GitExecutables {
            path_git: git::git_on_path(),
            active: git::active_git(),
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn check_git_executable(path: String) -> AppResult<()> {
    blocking(move || git::check_git_executable(&path)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct P4Executables {
    path_p4: Option<String>,
    active: Option<String>,
}

#[tauri::command]
pub(crate) async fn p4_executables() -> AppResult<P4Executables> {
    blocking(|| {
        Ok(P4Executables {
            path_p4: p4::p4_on_path(),
            active: p4::active_p4(),
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn check_p4_executable(path: String) -> AppResult<()> {
    blocking(move || p4::check_p4_executable(&path)).await
}

#[tauri::command]
pub(crate) async fn list_ssh_keys() -> AppResult<sshkeys::SshKeyList> {
    blocking(sshkeys::list).await
}

#[tauri::command]
pub(crate) async fn preview_ssh_key(path: String) -> AppResult<sshkeys::SshKeyPreview> {
    blocking(move || sshkeys::preview(&path)).await
}

#[tauri::command]
pub(crate) async fn generate_ssh_key(
    name: String,
    algorithm: String,
    comment: String,
    passphrase: String,
) -> AppResult<sshkeys::SshKeyInfo> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    blocking(move || sshkeys::generate(&name, &algorithm, &comment, &passphrase)).await
}

#[tauri::command]
pub(crate) async fn import_ssh_key(
    path: String,
    passphrase: String,
) -> AppResult<sshkeys::SshKeyInfo> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    blocking(move || sshkeys::import(&path, &passphrase)).await
}

#[tauri::command]
pub(crate) async fn delete_ssh_key(name: String) -> AppResult<()> {
    blocking(move || sshkeys::delete(&name)).await
}

#[tauri::command]
pub(crate) async fn get_prefs(app: AppHandle) -> AppResult<AppPrefs> {
    blocking(move || prefs::load_prefs(&app)).await
}

#[tauri::command]
pub(crate) fn set_prefs(
    prefs: AppPrefs,
    app: AppHandle,
    writes: State<'_, SaveQueue>,
    completed: tauri::ipc::Channel<AppResult<AppPrefs>>,
) -> AppResult<()> {
    writes.enqueue(SaveKind::Preferences, move || {
        let _ = completed.send(apply_prefs(prefs, &app));
    })
}

#[tauri::command]
pub(crate) fn save_panel_layouts(
    layouts: prefs::PanelLayouts,
    app: AppHandle,
    writes: State<'_, SaveQueue>,
) -> AppResult<()> {
    writes.enqueue(SaveKind::Layout, move || {
        let result = prefs::load_prefs(&app).and_then(|mut prefs| {
            prefs.panel_layouts = layouts;
            prefs::save_prefs(&app, prefs)
        });
        if result.is_err() {
            diagnostics::record(
                diagnostics::Code::SaveLayout,
                diagnostics::Status::Failure,
                None,
            );
        }
    })
}

fn apply_prefs(mut prefs: AppPrefs, app: &AppHandle) -> AppResult<AppPrefs> {
    let extras = std::mem::take(&mut prefs.extra_git_paths);
    let (git_path, extra_git_paths) = git::prepare_git_prefs(&prefs.git_path, extras)?;
    prefs.git_path = git_path;
    prefs.extra_git_paths = extra_git_paths;
    let p4_extras = std::mem::take(&mut prefs.extra_p4_paths);
    let (p4_path, extra_p4_paths) = p4::prepare_p4_prefs(&prefs.p4_path, p4_extras)?;
    prefs.p4_path = p4_path;
    prefs.extra_p4_paths = extra_p4_paths;
    prefs.p4_port = clean_setting(&prefs.p4_port);
    prefs.p4_user = clean_setting(&prefs.p4_user);
    prefs.p4_charset = p4::normalize_charset(&prefs.p4_charset);
    let saved = prefs::save_prefs(app, prefs)?;
    avatars::preferences_changed(&saved);
    git::set_git_executable(&saved.git_path);
    p4::set_p4_executable(&saved.p4_path);
    Ok(saved)
}

fn clean_setting(value: &str) -> String {
    value
        .trim()
        .chars()
        .filter(|ch| *ch != '\n' && *ch != '\r')
        .collect()
}
