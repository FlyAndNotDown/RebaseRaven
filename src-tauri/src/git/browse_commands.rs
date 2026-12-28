//! Tauri adapters for repository history, file browsing and diff previews.
use std::path::Path;
use tauri::Manager;

use super::{BlameHunk, BranchList, CommitDetails, CommitFile, CommitSummary, DirEntry, FileText};
use crate::{
    blocking,
    commands::{with_repo_async, with_repo_diagnostic, with_workdir},
    diagnostics, diff,
    error::{AppError, AppResult},
    git,
};

#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum HistoryFilter {
    Text(String),
    Search {
        query: String,
        rid: tauri::ResourceId,
    },
}

#[tauri::command]
pub(crate) fn open_git_history_search(webview: tauri::Webview) -> tauri::ResourceId {
    webview
        .resources_table()
        .add_arc(git::HistoryReader::search())
}

#[tauri::command]
pub(crate) async fn get_commits(
    repo_path: String,
    limit: Option<usize>,
    skip: Option<usize>,
    query: Option<HistoryFilter>,
    rev: Option<Vec<String>>,
    preview: Option<tauri::ipc::JavaScriptChannelId>,
    webview: tauri::Webview,
) -> AppResult<Vec<CommitSummary>> {
    let (query, reader) = match query {
        Some(HistoryFilter::Search { query, rid }) => {
            let reader = webview
                .resources_table()
                .get::<git::HistoryReader>(rid)
                .map_err(|_| AppError::cancelled())?;
            (Some(query), Some(reader))
        }
        Some(HistoryFilter::Text(query)) => (Some(query), None),
        None => (None, None),
    };
    let preview = preview.map(|id| id.channel_on(webview));
    with_repo_diagnostic(repo_path, diagnostics::Code::GitHistory, move |repo| {
        let reader = reader.unwrap_or_else(|| git::HistoryReader::for_root(repo.workdir()));
        git::read_commits(
            &reader,
            repo,
            limit.unwrap_or(80),
            skip.unwrap_or(0),
            query.as_deref(),
            rev.as_deref().unwrap_or(&[]),
            |event| {
                if let Some(channel) = &preview {
                    let _ = channel.send(event);
                }
            },
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_branches(repo_path: String) -> AppResult<BranchList> {
    with_repo_diagnostic(repo_path, diagnostics::Code::GitMetadata, move |repo| {
        git::branches(repo, true)
    })
    .await
}

impl tauri::Resource for super::ReadProcesses {
    fn close(self: std::sync::Arc<Self>) {
        super::ReadProcesses::close(&self);
    }
}

#[tauri::command]
pub(crate) fn open_git_reader(webview: tauri::Webview) -> tauri::ResourceId {
    webview
        .resources_table()
        .add(super::ReadProcesses::default())
}

fn git_reader(
    webview: &tauri::Webview,
    rid: tauri::ResourceId,
) -> AppResult<std::sync::Arc<super::ReadProcesses>> {
    webview
        .resources_table()
        .get::<super::ReadProcesses>(rid)
        .map_err(|_| AppError::cancelled())
}

#[tauri::command]
pub(crate) async fn rebase_plan(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
    repo_path: String,
    onto: String,
) -> AppResult<Vec<git::RebaseCommit>> {
    let processes = git_reader(&webview, rid)?;
    with_repo_async(repo_path, move |repo| {
        git::rebase_plan(repo, &onto, &processes)
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_git_diff(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
    repo_path: String,
    source: git::FileSource,
    ignore_whitespace: bool,
    untracked_hint: Option<bool>,
) -> AppResult<git::GitDiff> {
    use git::FileSource;
    let processes = git_reader(&webview, rid)?;
    let diff = match source {
        FileSource::Workdir { path, staged } => {
            let source = git::WorkdirSource::from_status(staged, untracked_hint.unwrap_or(false));
            return with_repo_async(repo_path, move |repo| {
                git::workdir_diff(repo, &path, source, ignore_whitespace, &processes)
            })
            .await;
        }
        FileSource::Commit { oid, path, .. } => {
            with_workdir(repo_path, move |root| {
                git::commit_file_diff(root, &oid, &path, ignore_whitespace, &processes)
            })
            .await?
        }
        FileSource::Compare {
            base,
            head,
            path,
            old_path,
        } => {
            with_repo_async(repo_path, move |repo| {
                git::compare_file_diff(
                    repo,
                    &base,
                    &head,
                    &path,
                    old_path.as_deref(),
                    ignore_whitespace,
                    &processes,
                )
            })
            .await?
        }
        FileSource::Stash { oid, path } => {
            with_repo_async(repo_path, move |repo| {
                git::stash_file_diff(repo, &oid, &path, ignore_whitespace, &processes)
            })
            .await?
        }
    };
    Ok(git::GitDiff {
        diff,
        fingerprint: None,
    })
}

#[tauri::command]
pub(crate) async fn list_directory(repo_path: String, path: String) -> AppResult<Vec<DirEntry>> {
    with_repo_async(repo_path, move |repo| git::list_directory(repo, &path)).await
}

#[tauri::command]
pub(crate) async fn open_git_file_search(
    webview: tauri::Webview,
    repo_path: String,
) -> AppResult<tauri::ResourceId> {
    let repo = blocking(move || git::open_at(Path::new(&repo_path))).await?;
    Ok(webview
        .resources_table()
        .add(git::FileSearchIndex::new(repo)))
}

#[tauri::command]
pub(crate) async fn search_files(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
    query: String,
    generation: u32,
    resume: Option<git::FileSearchResume>,
) -> AppResult<git::FileSearch> {
    let index = webview
        .resources_table()
        .get::<git::FileSearchIndex>(rid)
        .map_err(|_| AppError::cancelled())?;
    blocking(move || index.read_page(&query, generation, resume)).await
}

#[tauri::command]
pub(crate) async fn read_file(
    webview: tauri::Webview,
    repo_path: String,
    path: String,
) -> AppResult<(FileText, Option<tauri::ResourceId>)> {
    let (file, blame) =
        with_repo_async(repo_path, move |repo| git::FileBlame::preview(repo, &path)).await?;
    Ok((
        file,
        blame.map(|reader| webview.resources_table().add(reader)),
    ))
}

#[tauri::command]
pub(crate) async fn open_diff_blame(
    webview: tauri::Webview,
    repo_path: String,
    source: git::FileSource,
    before: bool,
) -> AppResult<Option<tauri::ResourceId>> {
    let reader = with_repo_async(repo_path, move |repo| {
        git::FileBlame::diff_side(repo, source, before)
    })
    .await?;
    Ok(reader.map(|reader| webview.resources_table().add(reader)))
}

#[tauri::command]
pub(crate) async fn file_blame(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
) -> AppResult<Vec<BlameHunk>> {
    let reader = webview
        .resources_table()
        .get::<git::FileBlame>(rid)
        .map_err(|_| AppError::cancelled())?;
    blocking(move || reader.read()).await
}

#[tauri::command]
pub(crate) async fn open_git_file_history(
    webview: tauri::Webview,
    repo_path: String,
    path: String,
) -> AppResult<tauri::ResourceId> {
    let history =
        with_repo_async(repo_path, move |repo| git::FileHistory::open(repo, &path)).await?;
    Ok(webview.resources_table().add_arc(history))
}

#[tauri::command]
pub(crate) async fn file_commits(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
    limit: usize,
    skip: usize,
    pin: Option<String>,
) -> AppResult<super::file_history::FileHistoryPage> {
    let history = webview
        .resources_table()
        .get::<git::FileHistory>(rid)
        .map_err(|_| AppError::cancelled())?;
    blocking(move || history.page_with_pin(limit, skip, pin.as_deref())).await
}

#[tauri::command]
pub(crate) async fn get_commit_details(repo_path: String, oid: String) -> AppResult<CommitDetails> {
    with_workdir(repo_path, move |root| git::commit_details(root, &oid)).await
}

#[tauri::command]
pub(crate) async fn get_commit_message(repo_path: String, oid: String) -> AppResult<String> {
    with_repo_async(repo_path, move |repo| git::commit_message(repo, &oid)).await
}

#[tauri::command]
pub(crate) async fn get_image_pair(
    repo_path: String,
    source: git::FileSource,
) -> AppResult<diff::ImagePair> {
    with_repo_async(repo_path, move |repo| git::image_pair(repo, &source)).await
}

#[tauri::command]
pub(crate) async fn compare_revisions(
    repo_path: String,
    base: String,
    head: String,
) -> AppResult<Vec<CommitFile>> {
    with_repo_async(repo_path, move |repo| {
        git::compare_files(repo, &base, &head)
    })
    .await
}
