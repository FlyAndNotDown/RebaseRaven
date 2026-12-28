use crate::error::AppResult;
use crate::{blocking, diagnostics, git};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter};

pub(crate) mod git_history;
pub(crate) mod git_repo;
pub(crate) mod perforce;
pub(crate) mod perforce_workspace;
pub(crate) mod settings;
pub(crate) mod system;
pub(crate) mod tools;

fn with_repo<T>(path: &str, f: impl FnOnce(&mut git::Repository) -> AppResult<T>) -> AppResult<T> {
    let path = git::strip_verbatim_prefix(path);
    let mut repo = git::open_at(Path::new(&path))?;
    f(&mut repo)
}

pub(crate) async fn with_repo_async<T, F>(path: String, f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut git::Repository) -> AppResult<T> + Send + 'static,
{
    let started = std::time::Instant::now();
    let result = blocking(move || with_repo(&path, f)).await;
    diagnostics::record_slow_or_failed(diagnostics::Code::GitOperation, started, &result);
    result
}

/// Native object reads only need the selected worktree as their current directory.
pub(crate) async fn with_workdir<T: Send + 'static>(
    path: String,
    read: impl FnOnce(&Path) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    blocking(move || {
        let path = std::path::PathBuf::from(git::strip_verbatim_prefix(&path));
        if path.join(".git").exists() {
            read(&path)
        } else {
            read(git::open_at(&path)?.workdir())
        }
    })
    .await
}

pub(crate) async fn with_repo_diagnostic<T, F>(
    path: String,
    code: diagnostics::Code,
    f: F,
) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut git::Repository) -> AppResult<T> + Send + 'static,
{
    let started = std::time::Instant::now();
    diagnostics::record(code, diagnostics::Status::Started, None);
    let result = blocking(move || with_repo(&path, f)).await;
    diagnostics::record(
        code,
        diagnostics::Status::of(&result),
        Some(started.elapsed()),
    );
    result
}

#[derive(Clone, Serialize)]
#[serde(untagged)]
enum ActivityProgress<'a> {
    Git {
        id: &'a str,
        line: &'a str,
    },
    Perforce {
        id: &'a str,
        line: &'a str,
        progress: Option<u8>,
    },
}

fn progress_sink(app: &AppHandle, activity_id: Option<&str>) -> impl FnMut(&str) + Send + 'static {
    let app = app.clone();
    let activity_id = activity_id.map(str::to_string);
    move |line| {
        if let Some(id) = activity_id.as_deref() {
            let _ = app.emit("activity-progress", ActivityProgress::Git { id, line });
        }
    }
}

fn p4_progress_sink<'a>(
    app: &'a AppHandle,
    activity_id: Option<&'a str>,
) -> impl FnMut(&str, Option<u8>) + 'a {
    move |line, progress| {
        if let Some(id) = activity_id {
            let _ = app.emit(
                "activity-progress",
                ActivityProgress::Perforce { id, line, progress },
            );
        }
    }
}
