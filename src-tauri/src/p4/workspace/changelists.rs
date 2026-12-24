use super::{
    change_spec, env_for, require_description, require_numbered, run_ok, workspace_file_spec,
    P4Changelist, P4Connection, P4Env,
};
use crate::error::{AppError, AppResult};
use crate::p4::cli::run_file_action;
use crate::p4::parse::{
    blank_change_spec, created_change_id, set_description, spec_field, valid_client_name,
};

pub fn save_change(
    connection: &P4Connection,
    change_id: &str,
    description: &str,
) -> AppResult<String> {
    require_description(description)?;
    let env = env_for(connection);
    let (spec, fix_statuses) = change_spec(&env, change_id)?;
    let spec = set_description(&spec, description);
    let args: &[&str] = if fix_statuses {
        &["change", "-s", "-i"]
    } else {
        &["change", "-i"]
    };
    let output = run_ok(&env, args, Some(&spec))?;
    Ok(created_change_id(&output).unwrap_or_else(|| change_id.to_string()))
}

pub fn new_change(connection: &P4Connection, description: &str) -> AppResult<String> {
    require_description(description)?;
    let env = env_for(connection);
    let spec = blank_change_spec(&connection.client, &connection.user, description);
    let output = run_ok(&env, &["change", "-i"], Some(&spec))?;
    created_change_id(&output).ok_or_else(|| AppError::msg(output.trim().to_string()))
}

pub fn delete_change(connection: &P4Connection, change_id: &str) -> AppResult<()> {
    let env = env_for(connection);
    delete_change_with(connection, change_id, |args| run_ok(&env, args, None))
}

pub(super) fn delete_change_with(
    connection: &P4Connection,
    change_id: &str,
    mut run: impl FnMut(&[&str]) -> AppResult<String>,
) -> AppResult<()> {
    let id = require_numbered(change_id)?;
    if id.parse::<i64>().unwrap_or(0) <= 0 {
        return Err(AppError::msg("Choose a numbered changelist."));
    }
    let spec = run(&["change", "-o", &id])?;
    crate::p4::review::verify_pending_owner(connection, &spec)?;
    if !spec_field(&spec, "Stream").is_empty() {
        return Err(AppError::msg(
            "Submit or revert the opened stream definition first.",
        ));
    }
    // The server atomically refuses a changelist with opened files or a shelf.
    run(&["change", "-d", &id])?;
    Ok(())
}

pub fn reopen(connection: &P4Connection, change_id: &str, files: &[String]) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let env = env_for(connection);
    let mut args = vec!["reopen".to_string(), "-c".into(), change_id.into()];
    args.extend(
        files
            .iter()
            .map(|path| workspace_file_spec(&connection.root, path)),
    );
    run_file_action(&env, &args, files.len())
}

pub fn revert(connection: &P4Connection, files: &[String], wipe: &[String]) -> AppResult<()> {
    if files.is_empty() && wipe.is_empty() {
        return Err(AppError::msg("Choose a file to revert."));
    }
    let env = env_for(connection);
    revert_with(&env, files, false)?;
    revert_with(&env, wipe, true)?;
    Ok(())
}

fn revert_with(env: &P4Env, files: &[String], wipe: bool) -> AppResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut args = vec!["revert".to_string()];
    if wipe {
        args.push("-w".into());
    }
    args.extend(
        files
            .iter()
            .map(|path| workspace_file_spec(&env.cwd.to_string_lossy(), path)),
    );
    run_file_action(env, &args, files.len())
}

pub fn revert_unchanged(
    connection: &P4Connection,
    change_id: Option<&str>,
    paths: &[String],
) -> AppResult<()> {
    let env = env_for(connection);
    let args = revert_unchanged_args(connection, change_id, paths)?;
    run_file_action(&env, &args, paths.len())
}

pub(super) fn revert_unchanged_args(
    connection: &P4Connection,
    change_id: Option<&str>,
    paths: &[String],
) -> AppResult<Vec<String>> {
    let mut args = vec!["revert".into(), "-a".into()];
    if let Some(change) = change_id {
        let id = if change == "default" {
            change.to_string()
        } else {
            require_numbered(change)?
        };
        args.extend(["-c".into(), id]);
    }
    if paths.is_empty() {
        if !valid_client_name(&connection.client) {
            return Err(AppError::msg("Choose a workspace."));
        }
        args.push(format!("//{}/...", connection.client));
    } else {
        if paths.iter().any(|path| path.trim().is_empty()) {
            return Err(AppError::msg("Choose files to revert."));
        }
        args.extend(
            paths
                .iter()
                .map(|path| workspace_file_spec(&connection.root, path)),
        );
    }
    Ok(args)
}

pub(super) fn validate_shelf_submission(
    connection: &P4Connection,
    change: &P4Changelist,
) -> AppResult<()> {
    if change.user != connection.user
        || change.client != connection.client
        || change.status != "pending"
        || !change.shelved
    {
        return Err(AppError::msg(
            "Choose your own pending shelved changelist in this workspace.",
        ));
    }
    if change.files.iter().any(|file| !file.shelved) || change.stream.is_some() {
        return Err(AppError::msg(
            "Move or revert the opened changes in this changelist before submitting its shelf.",
        ));
    }
    Ok(())
}

pub fn shelve(connection: &P4Connection, change_id: &str, files: &[String]) -> AppResult<()> {
    let id = require_numbered(change_id)?;
    let env = env_for(connection);
    let mut args = vec!["shelve".to_string(), "-f".into(), "-c".into(), id];
    args.extend(
        files
            .iter()
            .map(|path| workspace_file_spec(&connection.root, path)),
    );
    run_file_action(&env, &args, files.len())
}

pub fn delete_shelf(connection: &P4Connection, change_id: &str) -> AppResult<()> {
    let id = require_numbered(change_id)?;
    let env = env_for(connection);
    run_ok(&env, &["shelve", "-d", "-c", &id], None)?;
    Ok(())
}
