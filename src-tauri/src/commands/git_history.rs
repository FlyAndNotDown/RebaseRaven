use super::{progress_sink, with_repo_async};
use crate::diff::FileDiff;
use crate::error::AppResult;
use crate::git::{RebaseCommit, RebaseStep, RemoteProbe, StashDetails, WorkspaceSnapshot};
use crate::{activity, git};
use tauri::AppHandle;

#[tauri::command]
pub(crate) async fn create_tag(
    repo_path: String,
    name: String,
    message: Option<String>,
    target: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::create_tag(repo, &name, message.as_deref(), target.as_deref())?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_tag(repo_path: String, name: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::delete_tag(repo, &name)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn push_tag(
    repo_path: String,
    remote: String,
    name: String,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::push_tag(
                repo,
                &remote,
                &name,
                progress_sink(&app, activity_id.as_deref()),
            )
        })?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_remote_tag(
    repo_path: String,
    remote: String,
    name: String,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::delete_remote_tag(
                repo,
                &remote,
                &name,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn create_branch(
    repo_path: String,
    name: String,
    switch: bool,
    start: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::create_branch(repo, &name, switch, start.as_deref())?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn rename_branch(
    repo_path: String,
    name: String,
    new_name: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::rename_branch(repo, &name, &new_name)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_branch_upstream(
    repo_path: String,
    name: String,
    upstream: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::set_branch_upstream(repo, &name, upstream.as_deref())?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_branch(
    repo_path: String,
    full_ref: String,
    force: Option<bool>,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<WorkspaceSnapshot> {
    let force = force.unwrap_or(false);
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::delete_branch(
                repo,
                &full_ref,
                force,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn revert_commit(repo_path: String, oid: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| git::revert_commit(repo, &oid)).await
}

#[tauri::command]
pub(crate) async fn cherry_pick_commit(
    repo_path: String,
    oid: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| git::cherry_pick_commit(repo, &oid)).await
}

#[tauri::command]
pub(crate) async fn rebase_plan(repo_path: String, onto: String) -> AppResult<Vec<RebaseCommit>> {
    with_repo_async(repo_path, move |repo| git::rebase_plan(repo, &onto)).await
}

#[tauri::command]
pub(crate) async fn rebase_onto(
    repo_path: String,
    onto: String,
    upstream: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::rebase_onto(repo, &onto, upstream.as_deref())
    })
    .await
}

#[tauri::command]
pub(crate) async fn rebase_interactive(
    repo_path: String,
    onto: String,
    steps: Vec<RebaseStep>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::rebase_interactive(repo, &onto, &steps)
    })
    .await
}

#[tauri::command]
pub(crate) async fn rebase_continue(repo_path: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, git::rebase_continue).await
}

#[tauri::command]
pub(crate) async fn rebase_skip(repo_path: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, git::rebase_skip).await
}

#[tauri::command]
pub(crate) async fn rebase_abort(repo_path: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, git::rebase_abort).await
}

#[tauri::command]
pub(crate) async fn merge_ref(repo_path: String, onto: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| git::merge_ref(repo, &onto)).await
}

#[tauri::command]
pub(crate) async fn operation_continue(
    repo_path: String,
    message: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::operation_continue(repo, message.as_deref())
    })
    .await
}

#[tauri::command]
pub(crate) async fn operation_abort(repo_path: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, git::operation_abort).await
}

#[tauri::command]
pub(crate) async fn sparse_checkout_state(
    repo_path: String,
) -> AppResult<git::SparseCheckoutState> {
    with_repo_async(repo_path, move |repo| git::sparse_checkout_state(repo)).await
}

#[tauri::command]
pub(crate) async fn git_lfs_state(repo_path: String) -> AppResult<git::LfsState> {
    with_repo_async(repo_path, move |repo| git::lfs_state(repo)).await
}

#[tauri::command]
pub(crate) async fn git_lfs_action(
    repo_path: String,
    action: git::LfsAction,
    fingerprint: String,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<git::LfsOutcome> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::lfs_action(
                repo,
                &action,
                &fingerprint,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn preview_sparse_checkout(
    repo_path: String,
    request: git::SparseCheckoutRequest,
    fingerprint: String,
) -> AppResult<git::SparseCheckoutPreview> {
    with_repo_async(repo_path, move |repo| {
        git::preview_sparse_checkout(repo, &request, &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn apply_sparse_checkout(
    repo_path: String,
    request: git::SparseCheckoutRequest,
    fingerprint: String,
    allow_ignored_removal: bool,
    activity_id: Option<String>,
    app: AppHandle,
) -> AppResult<git::SparseCheckoutOutcome> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || {
            git::apply_sparse_checkout(
                repo,
                &request,
                &fingerprint,
                allow_ignored_removal,
                progress_sink(&app, activity_id.as_deref()),
            )
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn resolve_conflict(
    repo_path: String,
    path: String,
    side: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::resolve_conflict(repo, &path, &side)
    })
    .await
}

#[tauri::command]
pub(crate) async fn conflict_view(repo_path: String, path: String) -> AppResult<git::ConflictView> {
    with_repo_async(repo_path, move |repo| git::conflict_view(repo, &path)).await
}

#[tauri::command]
pub(crate) async fn save_conflict(
    repo_path: String,
    path: String,
    text: String,
    fingerprint: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::save_conflict(repo, &path, &text, &fingerprint)
    })
    .await
}

#[tauri::command]
pub(crate) async fn reset_to_commit(
    repo_path: String,
    oid: String,
    mode: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::reset_to_commit(repo, &oid, &mode)
    })
    .await
}

#[tauri::command]
pub(crate) async fn write_commit_patch(
    repo_path: String,
    oid: String,
    dest: String,
) -> AppResult<()> {
    with_repo_async(repo_path, move |repo| {
        git::write_commit_patch(repo, &oid, &dest)
    })
    .await
}

#[tauri::command]
pub(crate) async fn apply_patch(
    repo_path: String,
    patch_path: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| git::apply_patch(repo, &patch_path)).await
}

#[tauri::command]
pub(crate) async fn add_remote(
    repo_path: String,
    name: String,
    url: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::add_remote(repo, &name, &url)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn probe_remote_url(
    repo_path: String,
    url: String,
    activity_id: Option<String>,
) -> AppResult<RemoteProbe> {
    with_repo_async(repo_path, move |repo| {
        activity::with_cancel(activity_id.as_deref(), || git::probe_remote_url(repo, &url))
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_remote_url(
    repo_path: String,
    name: String,
    url: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::set_remote_url(repo, &name, &url)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn remote_push_settings(
    repo_path: String,
    name: String,
) -> AppResult<git::RemotePushSettings> {
    with_repo_async(repo_path, move |repo| {
        git::remote_push_settings(repo, &name)
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_remote_push_urls(
    repo_path: String,
    name: String,
    urls: Vec<String>,
    fingerprint: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::set_remote_push_urls(repo, &name, &urls, &fingerprint)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn rename_remote(
    repo_path: String,
    name: String,
    new_name: String,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::rename_remote(repo, &name, &new_name)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_remote(repo_path: String, name: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::delete_remote(repo, &name)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn stash_save(
    repo_path: String,
    message: String,
    include_untracked: bool,
    paths: Option<Vec<String>>,
) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::stash_save(
            repo,
            &message,
            include_untracked,
            paths.as_deref().unwrap_or(&[]),
        )?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn stash_apply(repo_path: String, id: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::stash_apply(repo, &id)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn stash_pop(repo_path: String, id: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::stash_pop(repo, &id)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn stash_drop(repo_path: String, id: String) -> AppResult<WorkspaceSnapshot> {
    with_repo_async(repo_path, move |repo| {
        git::stash_drop(repo, &id)?;
        git::snapshot(repo)
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_stash_details(repo_path: String, oid: String) -> AppResult<StashDetails> {
    with_repo_async(repo_path, move |repo| git::stash_details(repo, &oid)).await
}

#[tauri::command]
pub(crate) async fn get_stash_diff(
    repo_path: String,
    oid: String,
    path: String,
    ignore_whitespace: Option<bool>,
) -> AppResult<FileDiff> {
    let ignore_whitespace = ignore_whitespace.unwrap_or(false);
    with_repo_async(repo_path, move |repo| {
        git::stash_file_diff(repo, &oid, &path, ignore_whitespace)
    })
    .await
}
