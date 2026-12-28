use super::{progress_sink, with_repo, with_repo_async, with_repo_diagnostic};
use crate::error::AppResult;
use crate::git::WorkspaceSnapshot;
use crate::{activity, avatars, blocking, diagnostics, git, prefs, recents};
use tauri::AppHandle;

#[tauri::command]
pub(crate) async fn initialize_repository(path: String, branch: String) -> AppResult<String> {
    blocking(move || git::initialize_repository(&path, &branch)).await
}

#[tauri::command]
pub(crate) async fn get_author_avatar(
    email: String,
    provider: prefs::AvatarProvider,
    repo_path: String,
    app: AppHandle,
) -> AppResult<Option<String>> {
    let (prefs, selected) = blocking(move || {
        let prefs = prefs::load_prefs(&app)?;
        let remotes = if prefs.git_avatar_provider == prefs::GitAvatarProvider::Auto {
            with_repo(&repo_path, |repo| git::list_remotes(repo))?
        } else {
            Vec::new()
        };
        let provider = avatars::provider_for_remotes(prefs.git_avatar_provider, &remotes);
        Ok((prefs, provider))
    })
    .await?;
    if selected != provider {
        return Ok(None);
    }
    Ok(avatars::lookup(prefs, selected, email).await)
}

#[tauri::command]
pub(crate) async fn clone_repository(
    url: String,
    destination: String,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<String> {
    blocking(move || {
        activity::with_cancel(activity_id.as_deref(), || {
            git::clone_repository(
                &url,
                &destination,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn open_repository(path: String, app: AppHandle) -> AppResult<WorkspaceSnapshot> {
    let started = std::time::Instant::now();
    diagnostics::record(
        diagnostics::Code::GitOpen,
        diagnostics::Status::Started,
        None,
    );
    let result = blocking(move || {
        let mut repo = git::discover(&path)?;
        let snapshot = git::snapshot(&mut repo)?;
        recents::remember_repo(&app, &snapshot.repo.path, &snapshot.repo.name, "git")?;
        Ok(snapshot)
    })
    .await;
    diagnostics::record(
        diagnostics::Code::GitOpen,
        diagnostics::Status::of(&result),
        Some(started.elapsed()),
    );
    result
}

#[tauri::command]
pub(crate) async fn refresh_workspace(
    repo_path: String,
    include_remote: Option<bool>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_diagnostic(repo_path, diagnostics::Code::GitSnapshot, move |repo| {
        git::snapshot_with_refs(repo, include_remote.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub(crate) async fn refresh_git_status(repo_path: String) -> AppResult<git::StatusSnapshot> {
    with_repo_async(repo_path, |repo| git::status_snapshot(repo)).await
}

#[tauri::command]
pub(crate) async fn get_git_repository_settings(
    repo_path: String,
) -> AppResult<git::GitRepositorySettings> {
    with_repo_async(repo_path, |repo| git::repository_settings(repo)).await
}

#[tauri::command]
pub(crate) async fn set_git_repository_settings(
    repo_path: String,
    changes: Vec<git::GitRepositoryChange>,
    fingerprint: String,
) -> AppResult<git::GitRepositorySettings> {
    with_repo_async(repo_path, move |repo| {
        git::set_repository_settings(repo, &changes, &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn stage_paths(
    repo_path: String,
    paths: Vec<String>,
) -> AppResult<git::StatusSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::stage_paths(repo, &paths)?;
        git::status_snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn unstage_paths(
    repo_path: String,
    paths: Vec<String>,
) -> AppResult<git::StatusSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::unstage_paths(repo, &paths)?;
        git::status_snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn apply_lines(
    repo_path: String,
    path: String,
    staged: bool,
    action: String,
    lines: Vec<git::LineRef>,
    fingerprint: String,
) -> AppResult<git::StatusSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::apply_lines(repo, &path, staged, &action, &lines, &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn discard_paths(
    repo_path: String,
    expected: git::ReviewedChanges,
) -> AppResult<git::StatusSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::discard_reviewed(repo, &expected)?;
        git::status_snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn commit_changes(
    repo_path: String,
    message: String,
    amend: Option<bool>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::commit(repo, &message, amend.unwrap_or(false))?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_submodules(repo_path: String) -> AppResult<Vec<git::SubmoduleInfo>> {
    with_repo_async(repo_path, |repo| git::list_submodules(repo)).await
}

#[tauri::command]
pub(crate) async fn submodule_catalog(repo_path: String) -> AppResult<git::SubmoduleCatalog> {
    with_repo_async(repo_path, |repo| git::submodule_catalog(repo)).await
}

#[tauri::command]
pub(crate) async fn submodule_settings(
    repo_path: String,
    path: String,
) -> AppResult<git::SubmoduleSettings> {
    with_repo_async(repo_path, move |repo| git::submodule_settings(repo, &path)).await
}

#[tauri::command]
pub(crate) async fn add_submodule(
    repo_path: String,
    request: git::SubmoduleAdd,
    fingerprint: String,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::add_submodule(
                repo,
                &request,
                &fingerprint,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn edit_submodule(
    repo_path: String,
    path: String,
    url: String,
    branch: Option<String>,
    fingerprint: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::edit_submodule(repo, &path, &url, branch.as_deref(), &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_submodules(
    repo_path: String,
    paths: Vec<String>,
    recursive: bool,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::sync_submodules(repo, &paths, recursive)
    })
    .await
}

#[tauri::command]
pub(crate) async fn preview_submodule_removal(
    repo_path: String,
    path: String,
    kind: git::SubmoduleRemovalKind,
    force: bool,
) -> AppResult<git::SubmoduleRemovalPreview> {
    with_repo_async(repo_path, move |repo| {
        git::preview_submodule_removal(repo, &path, &kind, force)
    })
    .await
}

#[tauri::command]
pub(crate) async fn remove_submodule(
    repo_path: String,
    path: String,
    kind: git::SubmoduleRemovalKind,
    force: bool,
    fingerprint: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::remove_submodule(repo, &path, &kind, force, &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_submodules(
    repo_path: String,
    paths: Option<Vec<String>>,
    activity_id: Option<String>,
    options: Option<git::SubmoduleUpdateOptions>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            if options.is_some() {
                git::update_submodules_with_options(
                    repo,
                    paths.as_deref().unwrap_or(&[]),
                    options.as_ref(),
                    progress_sink(&app, activity_id.as_deref()),
                )
            } else {
                git::update_submodules(
                    repo,
                    paths.as_deref().unwrap_or(&[]),
                    progress_sink(&app, activity_id.as_deref()),
                )
            }
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_worktrees(repo_path: String) -> AppResult<Vec<git::WorktreeInfo>> {
    with_repo_async(repo_path, |repo| git::list_worktrees(repo)).await
}

#[tauri::command]
pub(crate) async fn preview_worktree_change(
    repo_path: String,
    request: git::WorktreeRequest,
) -> AppResult<git::WorktreePreview> {
    with_repo_async(repo_path, move |repo| {
        git::preview_worktree_change(repo, &request)
    })
    .await
}

#[tauri::command]
pub(crate) async fn change_worktree(
    app: AppHandle,
    repo_path: String,
    request: git::WorktreeRequest,
    fingerprint: String,
) -> AppResult<git::WorktreeChange> {
    let result = with_repo_async(repo_path, move |repo| {
        git::change_worktree(repo, &request, &fingerprint)
    })
    .await?;
    if let (Some(previous), Some(path)) = (&result.previous_path, &result.path) {
        if let Err(error) = recents::relocate_repo(&app, previous, path) {
            log::warn!("Could not update recent repositories after relocating a worktree: {error}");
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn add_worktree(
    repo_path: String,
    path: String,
    branch: Option<String>,
    new_branch: Option<String>,
    start: Option<String>,
) -> AppResult<String> {
    with_repo_async(repo_path, move |repo| {
        git::add_worktree(
            repo,
            &path,
            branch.as_deref(),
            new_branch.as_deref(),
            start.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn remove_worktree(
    repo_path: String,
    path: String,
    force: Option<bool>,
    fingerprint: String,
) -> AppResult<()> {
    with_repo_async(repo_path, move |repo| {
        git::remove_worktree(repo, &path, force.unwrap_or(false), &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn prune_worktrees(repo_path: String) -> AppResult<()> {
    with_repo_async(repo_path, |repo| git::prune_worktrees(repo)).await
}

#[tauri::command]
pub(crate) async fn head_reflog(
    repo_path: String,
    limit: Option<usize>,
) -> AppResult<Vec<git::ReflogEntry>> {
    with_repo_async(repo_path, move |repo| {
        git::head_reflog(repo, limit.unwrap_or(200))
    })
    .await
}

#[tauri::command]
pub(crate) async fn undo_last_commit(
    repo_path: String,
    expected: git::ReviewedHead,
) -> AppResult<git::UndoneCommit> {
    with_repo_async(repo_path, move |repo| {
        git::undo_last_commit(repo, &expected)
    })
    .await
}

#[tauri::command]
pub(crate) async fn checkout_detached(
    repo_path: String,
    oid: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::checkout_detached(repo, &oid)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn checkout_branch(
    repo_path: String,
    full_ref: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::checkout_ref(repo, &full_ref)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn fetch_remote(
    repo_path: String,
    activity_id: Option<String>,
    remote: Option<String>,
    all: Option<bool>,
    prune: Option<bool>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::fetch_remote(
                repo,
                remote.as_deref(),
                all.unwrap_or(false),
                prune.unwrap_or(false),
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn fetch_in_background(
    repo_path: String,
    activity_id: String,
    prune: bool,
    app: AppHandle,
) -> AppResult<git::WorkspaceRefs> {
    with_repo_async(repo_path, move |repo| {
        git::with_background(true, || {
            activity::with_cancel(Some(&activity_id), || {
                git::fetch_refs(
                    repo,
                    None,
                    true,
                    prune,
                    progress_sink(&app, Some(&activity_id)),
                )?;
                activity::check_cancelled()?;
                git::workspace_refs(repo)
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn pull_remote(
    repo_path: String,
    remote: Option<String>,
    rebase: Option<bool>,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    let rebase = rebase.unwrap_or(false);
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::pull_remote(
                repo,
                remote.as_deref(),
                rebase,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn push_remote(
    repo_path: String,
    remote: Option<String>,
    force: Option<bool>,
    set_upstream: Option<bool>,
    expected_branch: Option<String>,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    let force = force.unwrap_or(false);
    let set_upstream = set_upstream.unwrap_or(false);
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::push_remote(
                repo,
                remote.as_deref(),
                force,
                set_upstream,
                expected_branch.as_deref(),
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}
