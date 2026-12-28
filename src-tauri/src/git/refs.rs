use super::*;

pub(super) struct RefRecord {
    pub(super) name: String,
    pub(super) oid: String,
    pub(super) peeled: String,

    target: String,
    upstream: String,

    head: bool,
}

pub(super) struct RefCatalog {
    pub(super) entries: Vec<RefRecord>,
    remote_aliases: HashSet<String>,
    max_alias_bytes: usize,
    pub(super) has_replacements: bool,
    include_remote: bool,
}

fn branch_name(full_ref: &str) -> &str {
    full_ref
        .strip_prefix("refs/heads/")
        .or_else(|| full_ref.strip_prefix("refs/remotes/"))
        .unwrap_or(full_ref)
}

impl RefRecord {
    fn upstream_name(&self) -> Option<String> {
        (!self.upstream.is_empty()).then(|| branch_name(&self.upstream).to_owned())
    }
}

impl RefCatalog {
    pub(super) fn read(repo: &Repository, include_remote: bool) -> AppResult<Self> {
        let mut args = vec![
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)%00%(upstream)%00%(HEAD)",
            "refs/heads",
            "refs/tags",
            "refs/replace",
        ];
        if include_remote {
            args.push("refs/remotes");
        }
        let stdout = run_git_stdout(workdir(repo)?, &args)?;
        let mut has_replacements = false;
        let mut has_remote_refs = false;
        let entries = String::from_utf8_lossy(&stdout)
            .lines()
            .filter_map(|line| {
                // Replacement refs can be packed. Check them in the same Git
                // read without exposing them as selectable branches or tags.
                if line.starts_with("refs/replace/") {
                    has_replacements = true;
                    return None;
                }
                let mut fields = line.split('\0');
                let name = fields.next()?;
                has_remote_refs |= name.starts_with("refs/remotes/");
                Some(RefRecord {
                    name: name.into(),
                    oid: fields.next()?.into(),
                    peeled: fields.next()?.into(),
                    target: fields.next()?.into(),
                    upstream: fields.next()?.into(),
                    head: fields.next()? == "*",
                })
            })
            .collect();
        let remote_aliases = if has_remote_refs {
            // Only a remote containing a slash can also look like a tracking ref.
            remote_names(repo)
                .unwrap_or_default()
                .into_iter()
                .filter(|name| name.contains('/'))
                .map(|name| name.to_ascii_lowercase())
                .collect()
        } else {
            HashSet::new()
        };
        Ok(Self {
            entries,
            max_alias_bytes: remote_aliases.iter().map(String::len).max().unwrap_or(0),
            remote_aliases,
            has_replacements,
            include_remote,
        })
    }

    fn current(&self) -> Option<&RefRecord> {
        self.entries
            .iter()
            .find(|entry| entry.head && entry.name.starts_with("refs/heads/"))
    }

    pub(super) fn head(&self, repo: &Repository) -> Option<String> {
        self.current()
            .map(|entry| entry.oid.clone())
            .or_else(|| head_oid(repo))
    }

    pub(super) fn upstream_oid(&self, repo: &Repository) -> Option<String> {
        if let Some(current) = self.current() {
            return self
                .entries
                .iter()
                .find(|entry| entry.name == current.upstream)
                .map(|entry| entry.oid.clone())
                .or_else(|| {
                    (!current.upstream.is_empty())
                        .then(|| rev_parse(repo, "@{upstream}"))
                        .flatten()
                });
        }
        // Detached HEAD has no upstream. Symbolic HEAD may be unborn.
        None
    }

    pub(super) fn upstream_name(&self) -> Option<String> {
        self.current()?.upstream_name()
    }

    pub(super) fn current_branch(
        &self,
        repo: &Repository,
        head: Option<&str>,
    ) -> (Option<String>, bool) {
        let branch = self
            .current()
            .and_then(|entry| entry.name.strip_prefix("refs/heads/"))
            .map(str::to_owned)
            .or_else(|| symbolic_branch(repo));
        let detached = branch.is_none() && head.is_some();
        (
            if detached {
                Some("HEAD".to_string())
            } else {
                branch
            },
            detached,
        )
    }

    pub(super) fn is_remote_branch(&self, name: &str) -> bool {
        let name = name.trim();
        let Some((_, leaf)) = name.rsplit_once('/') else {
            return false;
        };
        // ASCII folding preserves byte length. Most refs are longer than any
        // configured remote, so there is no reason to allocate a folded copy.
        !leaf.eq_ignore_ascii_case("HEAD")
            && (name.len() > self.max_alias_bytes
                || !self.remote_aliases.contains(&name.to_ascii_lowercase()))
    }

    pub(super) fn branch_list(&self, current: Option<String>, is_detached: bool) -> BranchList {
        let mut local = Vec::new();
        let mut remote = Vec::new();
        let mut tags = Vec::new();
        for entry in &self.entries {
            if let Some(tag) = entry.name.strip_prefix("refs/tags/") {
                tags.push(TagInfo {
                    name: tag.to_owned(),
                    oid: entry.oid.clone(),
                });
                continue;
            }
            let is_remote = entry.name.starts_with("refs/remotes/");
            let name = branch_name(&entry.name);
            if is_remote && (!entry.target.is_empty() || !self.is_remote_branch(name)) {
                continue;
            }
            let branch = BranchInfo {
                full_ref: entry.name.clone(),
                name: name.to_owned(),
                oid: entry.oid.clone(),
                is_head: entry.head && !is_remote,
                is_remote,
                upstream_ref: (!entry.upstream.is_empty()).then(|| entry.upstream.clone()),
                upstream: entry.upstream_name(),
            };
            if is_remote {
                remote.push(branch);
            } else {
                local.push(branch);
            }
        }
        local.sort_by_cached_key(|branch| branch.name.to_lowercase());
        remote.sort_by_cached_key(|branch| branch.name.to_lowercase());
        tags.sort_by_cached_key(|tag| tag.name.to_lowercase());
        BranchList {
            current,
            is_detached,
            local,
            remote,
            tags,
            remote_loaded: self.include_remote,
        }
    }
}

pub fn branches(repo: &Repository, include_remote: bool) -> AppResult<BranchList> {
    let catalog = RefCatalog::read(repo, include_remote)?;
    let head = catalog.head(repo);
    let (current, detached) = catalog.current_branch(repo, head.as_deref());
    Ok(catalog.branch_list(current, detached))
}

/// Switching goes through `git switch` so smudge filters such as Git LFS,
/// sparse checkout, and the post-checkout hook all apply.
fn switch(repo: &Repository, args: &[&str]) -> AppResult<()> {
    let mut argv = vec!["switch", "--quiet"];
    argv.extend_from_slice(args);
    run_git_stdout(workdir(repo)?, &argv)?;
    Ok(())
}

pub(super) fn checkout_branch(repo: &Repository, name: &str) -> AppResult<()> {
    switch(repo, &["--", name])
}

pub fn checkout_ref(repo: &Repository, full_ref: &str) -> AppResult<()> {
    if !ref_exists(repo, full_ref) {
        return Err(AppError::msg(format!("Ref not found: {full_ref}")));
    }
    if let Some(name) = full_ref.strip_prefix("refs/heads/") {
        return checkout_branch(repo, name);
    }
    if full_ref.starts_with("refs/tags/") {
        return switch(repo, &["--detach", full_ref]);
    }
    let Some(name) = full_ref.strip_prefix("refs/remotes/") else {
        return Err(AppError::msg("Cannot check out that ref"));
    };
    let local_name = split_remote_branch(repo, name)
        .map(|(_, branch)| branch)
        .unwrap_or_else(|_| {
            name.split_once('/')
                .map(|(_, rest)| rest)
                .unwrap_or(name)
                .to_string()
        });
    if local_name.is_empty() || local_name == "HEAD" {
        return Err(AppError::msg("Cannot check out that remote ref"));
    }
    if ref_exists(repo, &format!("refs/heads/{local_name}")) {
        return checkout_branch(repo, &local_name);
    }
    switch(repo, &["--create", &local_name, "--track", full_ref])
}

pub fn create_tag(
    repo: &Repository,
    name: &str,
    message: Option<&str>,
    target: Option<&str>,
) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("Tag name cannot be empty"));
    }
    let target = if let Some(target) = target.map(str::trim).filter(|value| !value.is_empty()) {
        peel_commit(repo, target)?.id
    } else {
        head_oid(repo)
            .ok_or_else(|| AppError::msg("Cannot create a tag before the first commit"))?
    };
    let root = workdir(repo)?;
    // Git handles the configured signing backend and validates the tag name.
    match message.map(str::trim).filter(|value| !value.is_empty()) {
        Some(message) => {
            if !identity_configured(repo) {
                return Err(AppError::msg(
                    "Set user.name and user.email in Git config before tagging",
                ));
            }
            let mut args = vec!["tag", "--annotate", "--file=-"];
            args.extend(["--", name, &target]);
            run_git_input(root, &args, message.as_bytes())?;
        }
        None => {
            // An empty annotation explicitly requests a lightweight tag, even
            // when tag.gpgSign would otherwise invoke an editor for a signed tag.
            run_git_stdout(root, &["tag", "--no-sign", "--", name, &target])?;
        }
    }
    Ok(())
}

pub fn delete_tag(repo: &Repository, name: &str) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("Tag name cannot be empty"));
    }
    run_git_stdout(workdir(repo)?, &["tag", "-d", "--", name])?;
    Ok(())
}

pub fn push_tag(
    repo: &Repository,
    remote: &str,
    name: &str,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<()> {
    let remote = remote.trim();
    let name = name.trim();
    if remote.is_empty() || name.is_empty() {
        return Err(AppError::msg("A remote and tag name are required"));
    }
    let spec = format!("refs/tags/{name}");
    run_git_ok_progress(
        workdir(repo)?,
        &["push", "--progress", "--", remote, &spec],
        on_progress,
    )?;
    Ok(())
}

pub fn create_branch(
    repo: &Repository,
    name: &str,
    switch: bool,
    start: Option<&str>,
) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("Branch name cannot be empty"));
    }
    let start = if let Some(start) = start.map(str::trim).filter(|value| !value.is_empty()) {
        Some(peel_commit(repo, start)?.id)
    } else if head_oid(repo).is_none() {
        return Err(AppError::msg(
            "Cannot create a branch before the first commit",
        ));
    } else {
        None
    };
    if ref_exists(repo, &format!("refs/heads/{name}")) {
        return Err(AppError::msg(format!("Branch `{name}` already exists")));
    }
    let root = workdir(repo)?;
    if let Some(start) = &start {
        run_git_stdout(root, &["branch", "--", name, start])?;
    } else {
        run_git_stdout(root, &["branch", "--", name])?;
    }
    if switch {
        checkout_branch(repo, name)?;
    }
    Ok(())
}

pub(super) fn split_remote_branch(repo: &Repository, name: &str) -> AppResult<(String, String)> {
    let remotes = remote_names(repo)?;
    remotes
        .into_iter()
        .filter_map(|remote| {
            let rest = name.strip_prefix(&remote)?.strip_prefix('/')?;
            (!rest.is_empty() && rest != "HEAD").then_some((remote, rest))
        })
        .max_by_key(|(remote, _)| remote.len())
        .map(|(remote, rest)| (remote, rest.to_owned()))
        .ok_or_else(|| AppError::msg(format!("Not a remote branch: {name}")))
}

pub fn rename_branch(repo: &Repository, name: &str, new_name: &str) -> AppResult<()> {
    let name = name.trim();
    let new_name = new_name.trim();
    if !ref_exists(repo, &format!("refs/heads/{name}")) {
        return Err(AppError::msg(format!("Local branch not found: {name}")));
    }
    if new_name.is_empty() {
        return Err(AppError::msg("Branch name cannot be empty"));
    }
    let root = workdir(repo)?;
    run_git_stdout(root, &["check-ref-format", "--branch", new_name])?;
    // Do not force: Git must reject an existing destination or a branch that
    // cannot safely be renamed, and preserve its config and reflog itself.
    run_git_stdout(root, &["branch", "--move", "--", name, new_name])?;
    Ok(())
}

pub fn set_branch_upstream(repo: &Repository, name: &str, upstream: Option<&str>) -> AppResult<()> {
    let name = name.trim();
    if !ref_exists(repo, &format!("refs/heads/{name}")) {
        return Err(AppError::msg(format!("Local branch not found: {name}")));
    }
    let root = workdir(repo)?;
    if let Some(upstream) = upstream {
        let upstream = upstream.trim();
        let remote_ref = format!("refs/remotes/{upstream}");
        if upstream.is_empty()
            || split_remote_branch(repo, upstream).is_err()
            || !ref_exists(repo, &remote_ref)
        {
            return Err(AppError::msg(format!(
                "Remote branch not found: {upstream}"
            )));
        }
        let argument = format!("--set-upstream-to={remote_ref}");
        run_git_stdout(root, &["branch", &argument, "--", name])?;
    } else {
        run_git_stdout(root, &["branch", "--unset-upstream", "--", name])?;
    }
    Ok(())
}

pub fn delete_branch(
    repo: &mut Repository,
    full_ref: &str,
    force: bool,
    on_progress: impl FnMut(&str) + Send,
) -> AppResult<WorkspaceSnapshot> {
    // Never fall back to a different namespace if the reviewed ref disappeared.
    if !ref_exists(repo, full_ref) {
        return Err(AppError::msg(format!("Branch not found: {full_ref}")));
    }
    if let Some(name) = full_ref.strip_prefix("refs/heads/") {
        if symbolic_branch(repo).as_deref() == Some(name) {
            return Err(AppError::msg("Cannot delete the current branch"));
        }
        let flag = if force { "-D" } else { "-d" };
        run_git_stdout(workdir(repo)?, &["branch", flag, "--", name])?;
        return snapshot(repo);
    }
    if let Some(name) = full_ref.strip_prefix("refs/remotes/") {
        let (remote, branch) = split_remote_branch(repo, name)?;
        run_git_ok_progress(
            workdir(repo)?,
            &[
                "push",
                "--progress",
                "--delete",
                "--",
                &remote,
                &format!("refs/heads/{branch}"),
            ],
            on_progress,
        )?;
        let _ = run_git_stdout(workdir(repo)?, &["branch", "-dr", "--", name]);
        return snapshot(repo);
    }
    Err(AppError::msg(format!("Branch not found: {full_ref}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_remotes_resolve_consistently_in_branches_and_history() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        run_git_stdout(path, &["init", "-q", "-b", "main"]).unwrap();
        crate::git::tests::initial_commit(path);
        let repo = open_at(path).unwrap();
        assert!(branches(&repo, true).unwrap().remote.is_empty());
        for remote in ["team/core", "team/empty", "origin"] {
            run_git_stdout(path, &["remote", "add", remote, "."]).unwrap();
        }
        for name in [
            "team/core/topic/nested",
            "team/EMPTY",
            "origin/HEAD",
            "origin/main",
        ] {
            run_git_stdout(
                path,
                &["update-ref", &format!("refs/remotes/{name}"), "HEAD"],
            )
            .unwrap();
        }
        let branches = branches(&repo, true).unwrap();
        let names: Vec<_> = branches.remote.iter().map(|b| b.name.as_str()).collect();
        assert_eq!(names, ["origin/main", "team/core/topic/nested"]);
        assert_eq!(
            split_remote_branch(&repo, names[1]).unwrap(),
            ("team/core".to_string(), "topic/nested".to_string())
        );
        for stale in [
            "team/core/HEAD",
            "team/core/",
            "team/core2/main",
            "team/core",
        ] {
            assert!(split_remote_branch(&repo, stale).is_err());
        }
        let history = commits(&repo, 1, 0, None, &[], |_| {}).unwrap();
        let labels: HashSet<_> = history[0]
            .refs
            .iter()
            .map(|label| label.name.as_str())
            .collect();
        assert!(names.iter().all(|name| labels.contains(name)));
        assert!(!labels.contains("team/EMPTY"));
        assert!(!labels.contains("origin/HEAD"));
    }
}
