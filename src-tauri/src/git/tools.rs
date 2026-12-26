use super::*;

/// Ask Git for the empty tree in this repository's object format. Omitting
/// -w keeps this a read-only operation.
fn empty_tree(repo: &Repository) -> AppResult<String> {
    let bytes = run_git_input(
        repo.workdir(),
        &["hash-object", "-t", "tree", "--stdin"],
        &[],
    )?;
    let text = String::from_utf8_lossy(&bytes);
    let id = text.trim();
    if !is_full_oid(id) {
        return Err(AppError::msg("Could not determine the empty tree"));
    }
    Ok(id.to_owned())
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolConfig {
    pub diff_tool: String,
    pub merge_tool: String,
}

const CUSTOM_DIFF: &str = "rebaseraven-diff";
const CUSTOM_MERGE: &str = "rebaseraven-merge";

struct ToolSettings {
    primary: Vec<u8>,
    fallback: Vec<u8>,
}

struct ToolChoice {
    value: String,
    gui: bool,
}

impl ToolSettings {
    fn read(repo: Option<&Repository>) -> Self {
        let read = |scope: Config<'_>| {
            scope.matching(
                &[],
                r"^((diff|merge)\.(guitool|tool)|difftool\.rebaseraven-diff\.cmd|mergetool\.rebaseraven-merge\.cmd)$",
            ).unwrap_or_default()
        };
        match repo {
            // Git resolves local overrides and includes for a repository.
            Some(repo) => Self {
                primary: read(Config::Repository(repo)),
                fallback: Vec::new(),
            },
            // Settings outside a repository fall back per key, including when
            // the global config explicitly leaves a tool name blank.
            None => Self {
                primary: read(Config::Global),
                fallback: read(Config::System),
            },
        }
    }

    fn get(&self, key: &str) -> Option<String> {
        config::text(&self.primary, key).or_else(|| config::text(&self.fallback, key))
    }

    fn select(&self, kind: &str) -> ToolChoice {
        let preferred = self.get(&format!("{kind}.guitool"));
        let gui = preferred.is_some();
        let name = preferred
            .or_else(|| self.get(&format!("{kind}.tool")))
            .unwrap_or_default();
        let custom = if kind == "diff" {
            CUSTOM_DIFF
        } else {
            CUSTOM_MERGE
        };
        let value = if name == custom {
            self.get(&format!("{kind}tool.{custom}.cmd"))
                .as_deref()
                .and_then(path_from_cmd)
                .unwrap_or(name)
        } else {
            name
        };
        ToolChoice { value, gui }
    }
}

/// Report custom tools by executable path and named tools by Git's identifier.
pub fn read_tool_config(repo: Option<&Repository>) -> ToolConfig {
    let tools = ToolSettings::read(repo);
    ToolConfig {
        diff_tool: tools.select("diff").value,
        merge_tool: tools.select("merge").value,
    }
}

fn path_from_cmd(cmd: &str) -> Option<String> {
    let mut chars = cmd.trim_start().chars().peekable();
    let mut word = String::new();
    let mut quote = None;
    while let Some(ch) = chars.next() {
        match (quote, ch) {
            (Some('\''), '\'') | (Some('"'), '"') => quote = None,
            (Some('\''), _) => word.push(ch),
            (Some('"'), '$' | '`') => return None,
            (Some('"'), '\\') => {
                if chars
                    .peek()
                    .is_some_and(|next| matches!(next, '$' | '`' | '"' | '\\'))
                {
                    word.push(chars.next()?);
                } else {
                    word.push(ch);
                }
            }
            (Some('"'), _) => word.push(ch),
            (None, '\'' | '"') => quote = Some(ch),
            (None, '\\') => word.push(chars.next()?),
            (None, ch) if ch.is_whitespace() => break,
            (None, '$' | '`' | ';' | '|' | '&' | '<' | '>' | '(' | ')') => return None,
            (None, _) => word.push(ch),
            _ => return None,
        }
    }
    (quote.is_none() && !word.is_empty()).then_some(word)
}

fn looks_like_path(value: &str) -> bool {
    value.contains('\\') || value.contains('/') || Path::new(value).is_file()
}

fn tool_value(value: &str) -> &str {
    let value = value.trim();
    value
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .unwrap_or(value)
}

/// Saves the tools to the global Git config. Choosing an editor that git does
/// not know adds the command it needs unless one is already set. A tool found
/// only as an application bundle gets that executable path, because the short
/// name would not be on `PATH`.
pub fn write_tool_config(config: &ToolConfig) -> AppResult<ToolConfig> {
    let target = Config::Global;
    assign_tool(target, "diff", &config.diff_tool)?;
    assign_tool(target, "merge", &config.merge_tool)?;
    for id in ["vscode", "cursor"] {
        if config.diff_tool.trim() != id && config.merge_tool.trim() != id {
            continue;
        }
        let Some((diff_cmd, merge_cmd)) = launch_commands(id) else {
            continue;
        };
        if config.diff_tool.trim() == id && target.get(&format!("difftool.{id}.cmd")).is_none() {
            target.set(&format!("difftool.{id}.cmd"), &diff_cmd)?;
        }
        if config.merge_tool.trim() == id && target.get(&format!("mergetool.{id}.cmd")).is_none() {
            target.set(&format!("mergetool.{id}.cmd"), &merge_cmd)?;
            target.set(&format!("mergetool.{id}.trustExitCode"), "true")?;
        }
    }
    Ok(read_tool_config(None))
}

fn launch_commands(id: &str) -> Option<(String, String)> {
    if !matches!(id, "vscode" | "cursor") {
        return None;
    }
    let program = crate::editor::editor_program(id)?;
    Some((
        format!("{program} --wait --diff \"$LOCAL\" \"$REMOTE\""),
        format!("{program} --wait --merge \"$REMOTE\" \"$LOCAL\" \"$BASE\" \"$MERGED\""),
    ))
}

fn quote_git_program(path: &Path) -> String {
    let path = path.to_string_lossy();
    let path = if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.into_owned()
    };
    crate::locate::quote_shell(&path)
}

/// Writes one tool. A filesystem path becomes a private tool name plus the command
/// git needs to launch that executable; a bare name is stored as git expects it.
fn assign_tool(target: Config<'_>, kind: &str, value: &str) -> AppResult<()> {
    let value = tool_value(value);
    let key = format!("{kind}.tool");
    target.unset(&format!("{kind}.guitool"))?;
    if value.is_empty() {
        target.unset(&key)?;
        return Ok(());
    }
    if !looks_like_path(value) {
        target.set(&key, value)?;
        configure_builtin_tool(target, kind, value)?;
        return Ok(());
    }
    let name = if kind == "diff" {
        CUSTOM_DIFF
    } else {
        CUSTOM_MERGE
    };
    let args = if kind == "diff" {
        r#""$LOCAL" "$REMOTE""#
    } else {
        r#""$BASE" "$LOCAL" "$REMOTE" "$MERGED""#
    };
    target.set(&key, name)?;
    target.set(
        &format!("{kind}tool.{name}.cmd"),
        &format!("{} {args}", quote_git_program(Path::new(value))),
    )?;
    if kind == "merge" {
        target.set(&format!("mergetool.{name}.trustExitCode"), "true")?;
    }
    Ok(())
}

/// Let Git adapt known tools to their installed version and platform. Only
/// bind the executable location; arbitrary user-provided commands remain intact.
fn configure_builtin_tool(target: Config<'_>, kind: &str, id: &str) -> AppResult<()> {
    if matches!(id, "vscode" | "cursor") {
        return Ok(());
    }
    let Some(tool) = GUI_TOOLS.iter().find(|tool| tool.id == id) else {
        return Ok(());
    };
    let path_key = format!("{kind}tool.{id}.path");
    let cmd_key = format!("{kind}tool.{id}.cmd");
    let legacy_program = target.get(&cmd_key).and_then(|command| {
        let program = path_from_cmd(&command)?;
        let args = legacy_tool_args(id, kind)?;
        (Path::new(&program).is_absolute()
            && (command == format!("{} {args}", quote_git_program(Path::new(&program)))
                || command == format!("\"{program}\" {args}")))
        .then_some(program)
    });
    if target.get(&path_key).is_none() {
        if let Some(program) = legacy_program.as_deref() {
            target.set(&path_key, program)?;
        } else if let Some(program) =
            gui_tool_path(tool).or_else(|| tool.commands.iter().find_map(|name| which(name)))
        {
            target.set(&path_key, &program.to_string_lossy())?;
        }
    }
    if legacy_program.is_some() {
        target.unset(&cmd_key)?;
    }
    Ok(())
}

fn legacy_tool_args(id: &str, kind: &str) -> Option<&'static str> {
    match (id, kind) {
        ("araxis", "diff") => Some("-wait \"$LOCAL\" \"$REMOTE\""),
        ("araxis", "merge") => {
            Some("-wait -merge -3 -a1 \"$BASE\" \"$LOCAL\" \"$REMOTE\" \"$MERGED\"")
        }
        ("bc" | "meld" | "p4merge", "diff") => Some("\"$LOCAL\" \"$REMOTE\""),
        ("bc", "merge") => Some("\"$LOCAL\" \"$REMOTE\" \"$BASE\" \"$MERGED\""),
        ("kdiff3", "diff") => Some("--auto \"$LOCAL\" \"$REMOTE\""),
        ("kdiff3", "merge") => Some("--auto \"$BASE\" \"$LOCAL\" \"$REMOTE\" -o \"$MERGED\""),
        ("meld", "merge") => Some("\"$LOCAL\" \"$BASE\" \"$REMOTE\" --output \"$MERGED\""),
        ("p4merge", "merge") => Some("\"$BASE\" \"$LOCAL\" \"$REMOTE\" \"$MERGED\""),
        ("smerge", "diff") => Some("diff --wait \"$LOCAL\" \"$REMOTE\""),
        ("smerge", "merge") => Some("mergetool \"$BASE\" \"$LOCAL\" \"$REMOTE\" -o \"$MERGED\""),
        _ => None,
    }
}

struct GuiTool {
    /// Git's built-in difftool/mergetool name, or `vscode` which we configure ourselves.
    id: &'static str,
    name: &'static str,
    commands: &'static [&'static str],
    windows_paths: &'static [&'static str],
    mac_paths: &'static [&'static str],
    linux_paths: &'static [&'static str],
    windows_only: bool,
}

const GUI_TOOLS: &[GuiTool] = &[
    GuiTool {
        id: "vscode",
        name: "Visual Studio Code",
        commands: &["code"],
        windows_paths: &[
            r"%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe",
            r"%ProgramFiles%\Microsoft VS Code\Code.exe",
        ],
        mac_paths: &[
            "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
            "~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
        ],
        linux_paths: &["/usr/share/code/bin/code", "/snap/bin/code"],
        windows_only: false,
    },
    GuiTool {
        id: "cursor",
        name: "Cursor",
        commands: &["cursor"],
        windows_paths: &[r"%LOCALAPPDATA%\Programs\cursor\Cursor.exe"],
        mac_paths: &[
            "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
            "~/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
        ],
        linux_paths: &["/usr/share/cursor/bin/cursor", "/snap/bin/cursor"],
        windows_only: false,
    },
    GuiTool {
        id: "bc",
        name: "Beyond Compare",
        commands: &["BCompare", "bcomp", "bcompare"],
        windows_paths: &[
            r"%ProgramFiles%\Beyond Compare 5\BCompare.exe",
            r"%ProgramFiles%\Beyond Compare 4\BCompare.exe",
            r"%ProgramFiles%\Beyond Compare 3\BComp.exe",
        ],
        mac_paths: &["/Applications/Beyond Compare.app/Contents/MacOS/BCompare"],
        linux_paths: &["/usr/bin/bcompare"],
        windows_only: false,
    },
    GuiTool {
        id: "kdiff3",
        name: "KDiff3",
        commands: &["kdiff3"],
        windows_paths: &[
            r"%ProgramFiles%\KDiff3\kdiff3.exe",
            r"%LOCALAPPDATA%\Programs\KDiff3\kdiff3.exe",
        ],
        mac_paths: &["/Applications/kdiff3.app/Contents/MacOS/kdiff3"],
        linux_paths: &["/usr/bin/kdiff3"],
        windows_only: false,
    },
    GuiTool {
        id: "meld",
        name: "Meld",
        commands: &["meld"],
        windows_paths: &[
            r"%ProgramFiles%\Meld\Meld.exe",
            r"%LOCALAPPDATA%\Programs\Meld\Meld.exe",
        ],
        mac_paths: &["/Applications/Meld.app/Contents/MacOS/Meld"],
        linux_paths: &["/usr/bin/meld"],
        windows_only: false,
    },
    GuiTool {
        id: "p4merge",
        name: "P4Merge",
        commands: &["p4merge"],
        windows_paths: &[r"%ProgramFiles%\Perforce\p4merge.exe"],
        mac_paths: &[
            "/Applications/p4merge.app/Contents/Resources/bin/p4merge",
            "/Applications/p4merge.app/Contents/MacOS/p4merge",
        ],
        linux_paths: &["/opt/p4v/bin/p4merge", "/usr/bin/p4merge"],
        windows_only: false,
    },
    GuiTool {
        id: "winmerge",
        name: "WinMerge",
        commands: &["WinMergeU"],
        windows_paths: &[r"%ProgramFiles%\WinMerge\WinMergeU.exe"],
        mac_paths: &[],
        linux_paths: &[],
        windows_only: true,
    },
    GuiTool {
        id: "tortoisemerge",
        name: "Tortoise Merge",
        commands: &["TortoiseGitMerge"],
        windows_paths: &[
            r"%ProgramFiles%\TortoiseGit\bin\TortoiseGitMerge.exe",
            r"%ProgramFiles%\TortoiseSVN\bin\TortoiseMerge.exe",
        ],
        mac_paths: &[],
        linux_paths: &[],
        windows_only: true,
    },
    GuiTool {
        id: "smerge",
        name: "Sublime Merge",
        commands: &["smerge"],
        windows_paths: &[r"%ProgramFiles%\Sublime Merge\smerge.exe"],
        mac_paths: &["/Applications/Sublime Merge.app/Contents/SharedSupport/bin/smerge"],
        linux_paths: &["/opt/sublime_merge/smerge", "/usr/bin/smerge"],
        windows_only: false,
    },
    GuiTool {
        id: "araxis",
        name: "Araxis Merge",
        commands: &["compare"],
        windows_paths: &[r"%ProgramFiles%\Araxis\Araxis Merge\Compare.exe"],
        mac_paths: &["/Applications/Araxis Merge.app/Contents/Utilities/compare"],
        linux_paths: &[],
        windows_only: false,
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuiToolOption {
    pub id: String,
    pub name: String,
    pub installed: bool,
}

fn gui_tool_path(tool: &GuiTool) -> Option<PathBuf> {
    let templates: &[&str] = if cfg!(windows) {
        tool.windows_paths
    } else if cfg!(target_os = "macos") {
        tool.mac_paths
    } else {
        tool.linux_paths
    };
    templates
        .iter()
        .filter_map(|template| crate::locate::expand_path(template))
        .find(|path| crate::locate::is_executable(path))
}

fn gui_tool_installed(tool: &GuiTool) -> bool {
    if tool.windows_only && !cfg!(windows) {
        return false;
    }
    gui_tool_path(tool).is_some() || tool.commands.iter().any(|command| which(command).is_some())
}

pub fn list_gui_tools() -> Vec<GuiToolOption> {
    GUI_TOOLS
        .iter()
        .filter(|tool| cfg!(windows) || !tool.windows_only)
        .map(|tool| GuiToolOption {
            id: tool.id.to_string(),
            name: tool.name.to_string(),
            installed: gui_tool_installed(tool),
        })
        .collect()
}

/// True when `value` is empty, a known installed tool, a command on PATH, or an existing file.
pub fn gui_tool_found(value: &str) -> bool {
    let value = tool_value(value);
    if value.is_empty() {
        return true;
    }
    if let Some(tool) = GUI_TOOLS.iter().find(|tool| tool.id == value) {
        return gui_tool_installed(tool);
    }
    if crate::locate::is_executable(Path::new(value)) {
        return true;
    }
    if !looks_like_path(value) {
        return crate::editor::which(value).is_some();
    }
    false
}

/// The `git difftool` arguments that show `source` the way the diff view does.
pub(super) fn difftool_args(repo: &Repository, source: &FileSource) -> AppResult<Vec<String>> {
    let mut args = vec!["difftool".to_string(), "--no-prompt".to_string()];
    let mut paths = Vec::new();
    match source {
        FileSource::Workdir { path, staged } => {
            if *staged {
                args.push("--cached".to_string());
            }
            paths.push(safe_repo_path(path)?);
        }
        FileSource::Commit {
            oid,
            path,
            old_path,
        } => {
            let commit = peel_commit(repo, oid)?;
            let parent = match commit.parents.first() {
                Some(id) => id.clone(),
                None => empty_tree(repo)?,
            };
            args.extend(["-M".to_string(), parent, commit.id]);
            paths.extend(
                old_path
                    .iter()
                    .map(|old| safe_repo_path(old))
                    .collect::<AppResult<Vec<_>>>()?,
            );
            paths.push(safe_repo_path(path)?);
        }
        FileSource::Compare {
            base,
            head,
            path,
            old_path,
        } => {
            let (base, head) = repo::comparison_commits(repo, base, head)?;
            args.extend(["-M".to_string(), base, head]);
            paths.extend(
                old_path
                    .iter()
                    .map(|old| safe_repo_path(old))
                    .collect::<AppResult<Vec<_>>>()?,
            );
            paths.push(safe_repo_path(path)?);
        }
        FileSource::Stash { oid, path } => {
            let path = safe_repo_path(path)?;
            let stash = peel_commit(repo, oid)?;
            if let Some(untracked) = stash
                .parents
                .get(2)
                .filter(|parent| object_exists(repo, &format!("{parent}:{path}")))
            {
                args.extend([empty_tree(repo)?, untracked.clone()]);
            } else {
                let parent = stash
                    .parents
                    .into_iter()
                    .next()
                    .ok_or_else(|| AppError::msg("Commit has no such parent"))?;
                args.extend([parent, stash.id]);
            }
            paths.push(path);
        }
    }
    args.push("--".to_string());
    paths.dedup();
    args.extend(paths);
    Ok(args)
}

/// Starts the configured diff tool and returns at once; the tool stays open
/// for as long as the user likes, and `on_error` hears if git fails.
pub fn launch_difftool(
    repo: &Repository,
    source: &FileSource,
    on_error: impl FnOnce(String) + Send + 'static,
) -> AppResult<()> {
    if let FileSource::Workdir {
        path,
        staged: false,
    } = source
    {
        let rel = safe_repo_path(path)?;
        if !object_exists(repo, &format!(":0:{rel}")) {
            let file = ensure_inside_workdir(repo, &rel)?;
            if file.is_file() {
                if fs::metadata(&file)?.len() > crate::file_tools::FILE_LIMIT as u64 {
                    return Err(AppError::msg(
                        "External file previews are limited to 64 MiB.",
                    ));
                }
                return crate::file_tools::external_diff(
                    crate::file_tools::FilePair {
                        path: rel,
                        before: None,
                        after: Some(fs::read(file)?),
                        working_path: None,
                    },
                    None,
                    on_error,
                );
            }
        }
    }
    // Without one, git falls back to a terminal tool such as vimdiff, which
    // would wait forever on a console nobody can see.
    let tool = ToolSettings::read(Some(repo)).select("diff");
    if tool.value.is_empty() {
        return Err(AppError::msg(
            "Choose a diff tool in Settings first, or set diff.tool in your Git config",
        ));
    }
    let mut args = difftool_args(repo, source)?;
    if tool.gui {
        args.insert(1, "--gui".to_string());
    }
    args.insert(0, "--literal-pathspecs".to_string());
    let root = workdir_owned(repo)?;
    thread::spawn(move || {
        let argv: Vec<&str> = args.iter().map(String::as_str).collect();
        match run_git(&root, &argv) {
            Ok(output) if !output.status.success() => {
                on_error(git_output_error(output).to_string())
            }
            Err(err) => on_error(err.to_string()),
            Ok(_) => {}
        }
    });
    Ok(())
}

/// Reuses Git's configured GUI tool and custom commands for arbitrary file pairs.
pub fn launch_file_difftool(
    directory: tempfile::TempDir,
    before: &Path,
    after: &Path,
    on_error: impl FnOnce(String) + Send + 'static,
) -> AppResult<()> {
    let tool = ToolSettings::read(None).select("diff");
    if tool.value.is_empty() {
        return Err(AppError::msg("Choose a diff tool in Settings first."));
    }
    let mut args = vec![
        "difftool".to_string(),
        "--no-prompt".to_string(),
        "--no-index".to_string(),
    ];
    if tool.gui {
        args.insert(1, "--gui".into());
    }
    args.extend([
        "--".into(),
        strip_verbatim_prefix(&before.to_string_lossy()),
        strip_verbatim_prefix(&after.to_string_lossy()),
    ]);
    thread::spawn(move || {
        let argv: Vec<_> = args.iter().map(String::as_str).collect();
        match run_git(directory.path(), &argv) {
            Ok(output) if !output.status.success() && output.status.code() != Some(1) => {
                on_error(git_output_error(output).to_string())
            }
            Err(error) => on_error(error.to_string()),
            Ok(_) => {}
        }
    });
    Ok(())
}

/// Runs the configured merge tool on one conflicted file and waits for it.
pub fn run_mergetool(repo: &mut Repository, path: &str) -> AppResult<WorkspaceSnapshot> {
    let rel = safe_repo_path(path)?;
    let tool = ToolSettings::read(Some(repo)).select("merge");
    if tool.value.is_empty() {
        return Err(AppError::msg(
            "Choose a merge tool in Settings first, or set merge.tool in your Git config",
        ));
    }
    ensure_conflicted(repo, &rel)?;
    let mut args = vec!["--literal-pathspecs", "mergetool", "--no-prompt"];
    if tool.gui {
        args.push("--gui");
    }
    args.extend(["--", rel.as_str()]);
    run_git_stdout(workdir(repo)?, &args)?;
    snapshot(repo)
}

/// Shared executable discovery for direct Perforce diff and merge tools.
fn external_tool_program(tool: &str) -> AppResult<PathBuf> {
    let value = if tool.trim().is_empty() {
        "p4merge"
    } else {
        tool.trim()
    };
    let known = GUI_TOOLS.iter().find(|tool| tool.id == value);
    let program = if let Some(tool) = known {
        gui_tool_path(tool).or_else(|| {
            tool.commands
                .iter()
                .find_map(|name| crate::locate::which(name))
        })
    } else if crate::locate::is_executable(Path::new(value)) {
        Some(PathBuf::from(value))
    } else {
        crate::locate::which(value)
    }
    .ok_or_else(|| AppError::msg("Choose an installed external tool in Perforce settings."))?;
    Ok(program)
}

pub fn diff_files_external(tool: &str, cwd: &Path, before: &Path, after: &Path) -> AppResult<()> {
    let mut command = crate::locate::command(external_tool_program(tool)?);
    let result = cwd.join("result");
    command
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command.args(external_diff_arguments(tool, before, after, &result));
    let status = command.status()?;
    if !matches!(status.code(), Some(0 | 1)) {
        return Err(AppError::msg(
            "The external diff tool exited without a successful result.",
        ));
    }
    Ok(())
}

fn external_diff_arguments(
    tool: &str,
    before: &Path,
    after: &Path,
    result: &Path,
) -> Vec<std::ffi::OsString> {
    let mut args: Vec<std::ffi::OsString> = match tool.trim() {
        "vscode" | "cursor" => vec!["--wait".into(), "--diff".into()],
        "araxis" => vec!["-wait".into(), "-2".into()],
        "smerge" => vec!["mergetool".into()],
        _ => Vec::new(),
    };
    args.extend([before.as_os_str().to_owned(), after.as_os_str().to_owned()]);
    if tool.trim() == "smerge" {
        args.extend(["-o".into(), result.as_os_str().to_owned()]);
    }
    args
}

/// Custom merge executables use the P4MERGE four-file argument contract.
pub fn merge_files_external(
    tool: &str,
    cwd: &Path,
    base: &Path,
    yours: &Path,
    theirs: &Path,
    result: &Path,
) -> AppResult<()> {
    let value = if tool.trim().is_empty() {
        "p4merge"
    } else {
        tool.trim()
    };
    let program = external_tool_program(value)?;
    let mut command = crate::locate::command(program);
    command
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    match value {
        "vscode" | "cursor" => {
            command
                .arg("--wait")
                .arg("--merge")
                .arg(theirs)
                .arg(yours)
                .arg(base)
                .arg(result);
        }
        "bc" => {
            command.arg(yours).arg(theirs).arg(base).arg(result);
        }
        "kdiff3" => {
            command
                .arg(base)
                .arg(yours)
                .arg(theirs)
                .arg("-o")
                .arg(result);
        }
        "meld" => {
            command
                .arg(yours)
                .arg(base)
                .arg(theirs)
                .arg("--output")
                .arg(result);
        }
        "araxis" => {
            command
                .args(["-wait", "-merge", "-3", "-a1"])
                .arg(base)
                .arg(yours)
                .arg(theirs)
                .arg(result);
        }
        "smerge" => {
            command
                .arg("mergetool")
                .arg(base)
                .arg(yours)
                .arg(theirs)
                .arg("-o")
                .arg(result);
        }
        _ => {
            command.arg(base).arg(yours).arg(theirs).arg(result);
        }
    }
    if !command.status()?.success() {
        return Err(AppError::msg(
            "The external merge tool exited without a successful result.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{assign_tool, path_from_cmd, quote_git_program, Config, CUSTOM_DIFF};

    #[test]
    fn gui_and_custom_tool_choices_follow_the_effective_repository_settings() {
        let directory = tempfile::tempdir().unwrap();
        super::run_git_stdout(directory.path(), &["init", "-q"]).unwrap();
        let repo = super::open_at(directory.path()).unwrap();
        let included = repo.path().join("tools.cfg");
        std::fs::write(
            &included,
            r#"[diff]
    tool = fallback
    guitool = review
[merge]
    guitool = old
    guitool = " "
    tool = rebaseraven-merge
[mergetool "rebaseraven-merge"]
    cmd = 'Tools/Merge App' $BASE $LOCAL $REMOTE $MERGED
"#,
        )
        .unwrap();
        Config::Local(&repo)
            .set("include.path", "tools.cfg")
            .unwrap();
        let tools = super::ToolSettings::read(Some(&repo));
        let diff = tools.select("diff");
        let merge = tools.select("merge");
        assert!(diff.gui);
        assert_eq!(diff.value, "review");
        assert!(!merge.gui);
        assert_eq!(merge.value, "Tools/Merge App");
    }

    #[test]
    fn global_tool_fallbacks_apply_per_key_before_selecting_the_gui_variant() {
        let tools = super::ToolSettings {
            primary: b"diff.guitool\nfirst\0diff.guitool\0diff.tool\nlocal\0merge.tool\nrebaseraven-merge\0".to_vec(),
            fallback: b"diff.guitool\npreferred\0merge.tool\nfallback\0mergetool.rebaseraven-merge.cmd\n'compare files' $BASE\0".to_vec(),
        };
        let diff = tools.select("diff");
        let merge = tools.select("merge");
        assert!(diff.gui);
        assert_eq!(diff.value, "preferred");
        assert!(!merge.gui);
        assert_eq!(merge.value, "compare files");
    }

    #[test]
    fn external_diff_arguments_preserve_literal_paths_for_gui_tools() {
        use std::ffi::OsString;
        use std::path::Path;
        let before = Path::new("before/a #1 & draft.txt");
        let after = Path::new("after/a #1 & draft.txt");
        let result = Path::new("result.txt");
        for tool in ["p4merge", "bc", "kdiff3", "meld", "winmerge", "custom-tool"] {
            assert_eq!(
                super::external_diff_arguments(tool, before, after, result),
                vec![before.as_os_str(), after.as_os_str()]
            );
        }
        assert_eq!(
            super::external_diff_arguments("vscode", before, after, result),
            vec![
                OsString::from("--wait"),
                "--diff".into(),
                before.as_os_str().into(),
                after.as_os_str().into()
            ]
        );
        assert_eq!(
            super::external_diff_arguments("smerge", before, after, result),
            vec![
                OsString::from("mergetool"),
                before.as_os_str().into(),
                after.as_os_str().into(),
                "-o".into(),
                result.as_os_str().into()
            ]
        );
    }

    fn test_config(label: &str) -> std::path::PathBuf {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "rebaseraven-tool-{label}-{}-{unique}.gitconfig",
            std::process::id()
        ));
        std::fs::write(&path, "").unwrap();
        path
    }

    #[test]
    fn reads_the_executable_out_of_a_tool_command() {
        assert_eq!(
            path_from_cmd(r#""C:\Tools\BCompare.exe" "$LOCAL" "$REMOTE""#).as_deref(),
            Some(r"C:\Tools\BCompare.exe")
        );
    }

    #[test]
    fn resetting_tools_distinguishes_absent_keys_from_failed_writes() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("example.gitconfig");
        let lock = folder.path().join("example.gitconfig.lock");
        std::fs::write(&file, "").unwrap();
        assign_tool(Config::File(&file), "diff", "").unwrap();
        Config::File(&file).set("diff.tool", "custom").unwrap();
        std::fs::write(&lock, "another writer").unwrap();
        let original = std::fs::read(&file).unwrap();
        assert!(assign_tool(Config::File(&file), "diff", "").is_err());
        assert_eq!(std::fs::read(&file).unwrap(), original);
        assert_eq!(std::fs::read_to_string(&lock).unwrap(), "another writer");
        std::fs::remove_file(lock).unwrap();
        assign_tool(Config::File(&file), "diff", "").unwrap();
        assert!(Config::File(&file).get("diff.tool").is_none());
    }

    #[test]
    fn a_rejected_gui_tool_reset_stops_before_changing_the_fallback() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("example.gitconfig");
        let original = "[diff]\n guitool = first\n guitool = second\n tool = fallback\n";
        std::fs::write(&file, original).unwrap();
        assert!(assign_tool(Config::File(&file), "diff", "replacement").is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), original);
    }

    #[test]
    fn stores_a_custom_executable_as_its_own_tool() {
        let path = test_config("custom");
        let exe = std::env::current_exe().unwrap();
        let exe = exe.to_string_lossy().to_string();
        {
            assign_tool(Config::File(&path), "diff", &exe).unwrap();
            assign_tool(Config::File(&path), "merge", "kdiff3").unwrap();
            assert_eq!(
                Config::File(&path).get("diff.tool").as_deref(),
                Some(CUSTOM_DIFF)
            );
            let command = Config::File(&path)
                .get("difftool.rebaseraven-diff.cmd")
                .unwrap();
            let expected = if cfg!(windows) {
                exe.replace('\\', "/")
            } else {
                exe.clone()
            };
            assert_eq!(path_from_cmd(&command), Some(expected));
            assert_eq!(
                Config::File(&path).get("merge.tool").as_deref(),
                Some("kdiff3")
            );
        }
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn custom_tool_paths_are_quoted_as_literal_shell_words() {
        for path in [
            "/work/tools/Tool App/tool",
            "/work/tools/quote's/tool",
            "/work/tools/double\"quote/tool",
            "/work/tools/$(ignored)/`literal`",
            "/work/tools/name\\with-backslash",
        ] {
            let command = format!(
                "{} \"$LOCAL\" \"$REMOTE\"",
                quote_git_program(std::path::Path::new(path))
            );
            let expected = if cfg!(windows) {
                path.replace('\\', "/")
            } else {
                path.to_string()
            };
            assert_eq!(path_from_cmd(&command), Some(expected));
        }
        assert!(path_from_cmd("\"$HOME/tool\" \"$LOCAL\"").is_none());
        assert!(path_from_cmd("'unterminated").is_none());
    }

    #[test]
    fn saving_a_tool_clears_the_gui_override_that_would_hide_the_selection() {
        let path = test_config("override");
        Config::File(&path).set("diff.guitool", "meld").unwrap();
        assign_tool(Config::File(&path), "diff", "kdiff3").unwrap();
        assert_eq!(
            Config::File(&path).get("diff.tool").as_deref(),
            Some("kdiff3")
        );
        assert!(Config::File(&path).get("diff.guitool").is_none());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn known_tools_use_git_adapters_and_only_migrate_generated_commands() {
        let program = std::env::temp_dir().join("example custom tools/Sublime Merge/smerge");
        let double_quoted = format!("\"{}\"", program.to_string_lossy().replace('\\', "/"));
        for quoted in [quote_git_program(&program), double_quoted] {
            let path = test_config("adapter");
            let generated = format!("{quoted} diff --wait \"$LOCAL\" \"$REMOTE\"");
            Config::File(&path)
                .set("difftool.smerge.cmd", &generated)
                .unwrap();
            assign_tool(Config::File(&path), "diff", "smerge").unwrap();
            assert!(Config::File(&path).get("difftool.smerge.cmd").is_none());
            assert_eq!(
                Config::File(&path).get("difftool.smerge.path"),
                path_from_cmd(&generated)
            );

            let custom = format!("{quoted} --custom \"$LOCAL\" \"$REMOTE\"");
            Config::File(&path)
                .set("difftool.smerge.cmd", &custom)
                .unwrap();
            assign_tool(Config::File(&path), "diff", "smerge").unwrap();
            assert_eq!(Config::File(&path).get("difftool.smerge.cmd"), Some(custom));
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn generated_commands_without_an_absolute_executable_remain_intact() {
        let path = test_config("relative-adapter");
        let configured_program = std::env::temp_dir().join("example-tools/smerge");
        Config::File(&path)
            .set(
                "difftool.smerge.path",
                &configured_program.to_string_lossy(),
            )
            .unwrap();
        for command in [
            format!(
                "{} diff --wait \"$LOCAL\" \"$REMOTE\"",
                quote_git_program(std::path::Path::new("relative/tools/smerge"))
            ),
            "\"$HOME/tools/smerge\" diff --wait \"$LOCAL\" \"$REMOTE\"".to_string(),
            "\"/work/$(example)/smerge\" diff --wait \"$LOCAL\" \"$REMOTE\"".to_string(),
            "\"/work/`example`/smerge\" diff --wait \"$LOCAL\" \"$REMOTE\"".to_string(),
        ] {
            Config::File(&path)
                .set("difftool.smerge.cmd", &command)
                .unwrap();
            assign_tool(Config::File(&path), "diff", "smerge").unwrap();
            assert_eq!(
                Config::File(&path).get("difftool.smerge.cmd"),
                Some(command)
            );
            assert_eq!(
                Config::File(&path).get("difftool.smerge.path"),
                Some(configured_program.to_string_lossy().into_owned())
            );
        }
        std::fs::remove_file(path).unwrap();
    }
}
