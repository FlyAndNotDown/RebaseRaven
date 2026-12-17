use crate::error::{AppError, AppResult};
use crate::fsutil::{existing_dir, path_depth, strip_verbatim_prefix};
use crate::p4::{self, P4Connection};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RepoDetection {
    Git {
        path: String,
    },
    Perforce {
        connection: P4Connection,
    },
    Ambiguous {
        path: String,
        git_path: String,
        connection: P4Connection,
    },
    None {
        path: String,
    },
}

pub fn detect_repository(path: &str) -> AppResult<RepoDetection> {
    let start = existing_dir(path)?;
    let git = git_root(&start)?;
    let p4 = match p4::probe_workspace(&start) {
        Ok(value) => value,
        Err(AppError::P4Missing) if git.is_some() => None,
        Err(err) => return Err(err),
    };
    let selected = start.to_string_lossy().into_owned();
    match (git, p4) {
        (Some(git_path), Some(connection)) => {
            Ok(pick_closer(&start, selected, git_path, connection))
        }
        (Some(git_path), None) => Ok(RepoDetection::Git { path: git_path }),
        (None, Some(connection)) => Ok(RepoDetection::Perforce { connection }),
        (None, None) => Ok(RepoDetection::None { path: selected }),
    }
}

pub(crate) fn pick_closer(
    start: &Path,
    selected: String,
    git_path: String,
    connection: P4Connection,
) -> RepoDetection {
    let git_depth = path_depth(Path::new(&git_path), start);
    let p4_depth = path_depth(Path::new(&connection.root), start);
    match (git_depth, p4_depth) {
        (Some(git_depth), Some(p4_depth)) if git_depth < p4_depth => {
            RepoDetection::Git { path: git_path }
        }
        (Some(git_depth), Some(p4_depth)) if p4_depth < git_depth => {
            RepoDetection::Perforce { connection }
        }
        (Some(_), Some(_)) => RepoDetection::Ambiguous {
            path: selected,
            git_path,
            connection,
        },
        (Some(_), None) => RepoDetection::Git { path: git_path },
        (None, Some(_)) => RepoDetection::Perforce { connection },
        (None, None) => RepoDetection::None { path: selected },
    }
}

fn git_root(start: &Path) -> AppResult<Option<String>> {
    let found = crate::git::open_for_detection(start)
        .map(|repo| strip_verbatim_prefix(&repo.workdir().to_string_lossy()));
    git_root_result(start, found)
}

fn git_root_result(start: &Path, found: AppResult<String>) -> AppResult<Option<String>> {
    match found {
        Ok(root) => Ok(Some(root)),
        Err(AppError::GitMissing) => Ok(find_git_dir(start)),
        Err(err)
            if err
                .to_string()
                .starts_with("fatal: not a git repository (or any of the parent directories):")
                || err.to_string().starts_with(
                    "fatal: not a git repository (or any parent up to mount point ",
                ) =>
        {
            Ok(None)
        }
        Err(err) => Err(err),
    }
}

fn find_git_dir(start: &Path) -> Option<String> {
    let mut current = Some(start);
    while let Some(dir) = current {
        let marker = dir.join(".git");
        if marker.is_dir() || marker.is_file() {
            return Some(dir.to_string_lossy().into_owned());
        }
        current = dir.parent();
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn git_discovery_only_treats_absent_repositories_as_an_optional_match() {
        let temporary = tempfile::tempdir().unwrap();
        assert!(git_root_result(
            temporary.path(),
            Err(AppError::msg(
                "fatal: not a git repository (or any of the parent directories): .git"
            ))
        )
        .unwrap()
        .is_none());
        assert!(git_root_result(
            temporary.path(),
            Err(AppError::msg("fatal: not a git repository (or any parent up to mount point /)\nStopping at filesystem boundary.")),
        ).unwrap().is_none());
        for message in [
            "Bare repositories are not supported yet",
            "fatal: bad config line 1",
            "fatal: not a git repository: /work/missing.git",
            "fatal: detected dubious ownership in repository",
            "Could not start Git",
        ] {
            let error = git_root_result(temporary.path(), Err(AppError::msg(message))).unwrap_err();
            assert_eq!(error.to_string(), message);
        }
        fs::write(
            temporary.path().join(".git"),
            "gitdir: /work/shared.git/worktrees/example\n",
        )
        .unwrap();
        assert_eq!(
            git_root_result(temporary.path(), Err(AppError::GitMissing))
                .unwrap()
                .unwrap(),
            temporary.path().to_string_lossy()
        );
    }
}
