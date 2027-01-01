use super::*;

const LOG_ROW_FORMAT: &str = "--pretty=format:%H%x00%h%x00%s%x00%an%x00%ae%x00%at%x00%P";

fn read_commit_text(
    repo: &Repository,
    oid: &str,
    format: &str,
    processes: &ReadProcesses,
) -> AppResult<Option<Vec<u8>>> {
    if !is_full_oid(oid) {
        return Err(AppError::msg("Choose one commit from history."));
    }
    processes.read_bounded(
        workdir(repo)?,
        &[
            "-c",
            "i18n.logOutputEncoding=utf-8",
            "-c",
            "log.showSignature=false",
            "show",
            "--no-patch",
            "--no-notes",
            format,
            "--end-of-options",
            &format!("{oid}^{{commit}}"),
            "--",
        ],
        MAX_TEXT_BYTES,
        "Could not read commit.",
    )
}

/// Read the original message, including multiline subjects and trailing whitespace.
pub fn commit_message(repo: &Repository, oid: &str) -> AppResult<String> {
    let text = read_commit_text(repo, oid, "--format=format:%B", &ReadProcesses::default())?
        .ok_or_else(|| AppError::msg("The commit message is too large to load into the editor."))?;
    Ok(String::from_utf8(text)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned()))
}

/// Read the same columns as a history row without loading the full message
/// or enumerating every changed file in a pinned revision.
pub(super) fn pinned_commit(
    repo: &Repository,
    oid: &str,
    processes: &ReadProcesses,
) -> AppResult<CommitSummary> {
    let bytes = read_commit_text(repo, oid, LOG_ROW_FORMAT, processes)?
        .ok_or_else(|| AppError::msg("The commit summary is too large to display."))?;
    parse_log_row(&bytes, None, &HashMap::new())
        .filter(|row| row.id.eq_ignore_ascii_case(oid))
        .ok_or_else(|| AppError::msg("Could not read the selected commit."))
}

pub(super) fn summarize_oid(repo: &Repository, oid: &str) -> AppResult<CommitSummary> {
    Ok(summary_from_info(&commit_info(repo, oid)?))
}

pub(super) fn summary_from_info(info: &CommitInfo) -> CommitSummary {
    CommitSummary {
        id: info.id.clone(),
        short_id: short_id(&info.id),
        summary: info.summary.clone(),
        body: info.body.clone(),
        author_name: info.author_name.clone(),
        author_email: info.author_email.clone(),
        timestamp: info.timestamp,
        parents: info.parents.clone(),
        refs: Vec::new(),
        on_current_branch: true,
        on_tracking_branch: false,
        path: None,
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum HistoryPreview<'a> {
    Branches(BranchList),
    Commits(&'a [CommitSummary]),
}

#[cfg(test)]
pub fn commits(
    repo: &Repository,
    limit: usize,
    skip: usize,
    query: Option<&str>,
    revs: &[String],
    preview: impl FnMut(HistoryPreview<'_>),
) -> AppResult<Vec<CommitSummary>> {
    read_commits(
        &HistoryReader::for_root(repo.workdir()),
        repo,
        limit,
        skip,
        query,
        revs,
        preview,
    )
}

pub fn read_commits(
    reader: &HistoryReader,
    repo: &Repository,
    limit: usize,
    skip: usize,
    query: Option<&str>,
    revs: &[String],
    mut preview: impl FnMut(HistoryPreview<'_>),
) -> AppResult<Vec<CommitSummary>> {
    reader.processes.active()?;
    let query = query.map(str::trim).filter(|value| !value.is_empty());
    let root = workdir(repo)?;
    let selected = normalize_revs(revs);
    let request = match history_stream_query(reader, root, skip, &selected, query) {
        Some(request) => request,
        None => Arc::new(prepare_history(
            repo,
            selected,
            query,
            skip == 0,
            &mut preview,
        )?),
    };
    let mut items = log_page(reader, &request, skip, limit)?;
    apply_ref_labels(&mut items, &request.labels);
    if !request.in_log {
        preview(HistoryPreview::Commits(&items));
        mark_on_current_branch(&reader.processes, repo, &request.tips, &mut items)?;
    }
    Ok(items)
}

pub(super) fn prepare_history(
    repo: &Repository,
    selected: Vec<String>,
    query: Option<&str>,
    first_page: bool,
    preview: &mut impl FnMut(HistoryPreview<'_>),
) -> AppResult<LogQuery> {
    let parsed = query.map(parse_search_query).unwrap_or_default();
    if parsed.content.is_some() && parsed.regex.is_some() {
        return Err(AppError::ConflictingHistoryFilters);
    }
    let catalog = refs::RefCatalog::read(repo, true)?;
    let tips = BranchTips::from_catalog(repo, &catalog);
    let (labels, revs) = history_labels(&catalog, tips.head.as_deref(), &selected);
    if first_page && query.is_none() {
        let (current, detached) = catalog.current_branch(repo, tips.head.as_deref());
        preview(HistoryPreview::Branches(
            catalog.branch_list(current, detached),
        ));
    }
    let args = git_log_args(&revs, tips.head.as_deref(), &parsed);
    let needle = parsed.text.to_lowercase();
    // With all branch tips in the log, its existing child-before-parent walk
    // can carry both membership bits across pages without a second process.
    let in_log = query.is_none()
        && revs.is_empty()
        && tips.upstream.iter().all(|tip| {
            labels.get(tip).is_some_and(|refs| {
                refs.iter()
                    .any(|r| matches!(r.kind.as_str(), "branch" | "remote"))
            })
        });
    Ok(LogQuery {
        root: repo.workdir().to_owned(),
        selected,
        query: query.map(str::to_owned),
        args,
        labels,
        needle,
        tips,
        in_log,
    })
}

pub(super) fn normalize_revs(revs: &[String]) -> Vec<String> {
    revs.iter()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(|value| value.to_string())
        .collect()
}

/// A history search split into filters git applies and free text matched here.
#[derive(Debug, Default, PartialEq)]
pub(super) struct SearchQuery {
    pub text: String,
    pub authors: Vec<String>,
    pub paths: Vec<String>,
    /// `-S`: commits that add or remove this text.
    pub content: Option<String>,
    /// `-G`: commits whose diff has a line matching this regex.
    pub regex: Option<String>,
    pub since: Option<String>,
    pub until: Option<String>,
}

/// Splits on whitespace, keeping double-quoted runs together without the quotes.
fn search_tokens(query: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for char in query.chars() {
        match char {
            '"' => quoted = !quoted,
            char if char.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            char => current.push(char),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub(super) fn parse_search_query(query: &str) -> SearchQuery {
    let mut parsed = SearchQuery::default();
    let mut text = Vec::new();
    for token in search_tokens(query) {
        let Some((key, value)) = token.split_once(':') else {
            text.push(token);
            continue;
        };
        let value = value.trim().to_string();
        if value.is_empty() {
            text.push(token);
            continue;
        }
        match key.to_ascii_lowercase().as_str() {
            "author" => parsed.authors.push(value),
            "path" | "file" if cfg!(windows) => parsed.paths.push(value.replace('\\', "/")),
            "path" | "file" => parsed.paths.push(value),
            "content" => parsed.content = Some(value),
            "regex" => parsed.regex = Some(value),
            "since" | "after" => parsed.since = Some(value),
            "until" | "before" => parsed.until = Some(value),
            _ => text.push(token),
        }
    }
    parsed.text = text.join(" ");
    parsed
}

fn git_log_args(revs: &[String], head: Option<&str>, query: &SearchQuery) -> Vec<String> {
    let mut args = vec![
        "-c".to_string(),
        "log.showSignature=false".to_string(),
        "-c".to_string(),
        "i18n.logOutputEncoding=utf-8".to_string(),
        "log".to_string(),
        "--date-order".to_string(),
    ];
    if revs.is_empty() {
        args.push("--branches".to_string());
        args.push("--remotes".to_string());
    }
    if !query.authors.is_empty() {
        args.extend([
            "--regexp-ignore-case".to_string(),
            "--fixed-strings".to_string(),
        ]);
        args.extend(
            query
                .authors
                .iter()
                .map(|author| format!("--author={author}")),
        );
    }
    if let Some(content) = &query.content {
        args.push(format!("-S{content}"));
    }
    if let Some(regex) = &query.regex {
        args.push(format!("-G{regex}"));
    }
    if let Some(since) = &query.since {
        args.push(format!("--since={since}"));
    }
    if let Some(until) = &query.until {
        args.push(format!("--until={until}"));
    }
    args.push(LOG_ROW_FORMAT.to_string());
    args.push("--end-of-options".to_string());
    if revs.is_empty() {
        // A detached HEAD can be unreachable from every branch. Use the
        // resolved tip so an unborn repository still has an empty history.
        args.extend(head.map(str::to_owned));
    } else {
        args.extend(revs.iter().cloned());
    }
    args.push("--".to_string());
    args.extend(query.paths.iter().cloned());
    args
}

pub(super) fn normalize_oid(value: &str) -> Option<String> {
    let value = value.trim();
    // Git permits abbreviated object names in either object format.
    ((4..=64).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| value.to_owned())
}

/// Keep fields borrowed until a search matches. Ordinary history can use
/// Git's formatted fields directly, without validating every object ID.
pub(super) fn parse_log_row(
    bytes: &[u8],
    search: Option<&str>,
    labels: &HashMap<String, Vec<CommitRefLabel>>,
) -> Option<CommitSummary> {
    let text = String::from_utf8_lossy(bytes);
    let mut fields = text.split('\0');
    let id = fields.next()?;
    let mut short_id = fields.next()?;
    let summary = fields.next()?;
    let mut author_name = fields.next()?;
    let mut author_email = fields.next()?;
    let mut timestamp = fields.next()?;
    let parents = fields.next().unwrap_or_default();

    let (id, parents) = if let Some(needle) = search {
        let id = id.trim();
        short_id = short_id.trim();
        author_name = author_name.trim();
        author_email = author_email.trim();
        timestamp = timestamp.trim();
        if short_id.is_empty() {
            return None;
        }
        let prefix = |value: &str| {
            value
                .get(..needle.len())
                .is_some_and(|part| part.eq_ignore_ascii_case(needle))
        };
        let contains = |value: &str| value.to_lowercase().contains(needle);
        let matches = needle.is_empty()
            || prefix(id)
            || prefix(short_id)
            || contains(summary)
            || contains(author_name)
            || contains(author_email)
            || labels
                .get(id)
                .is_some_and(|refs| refs.iter().any(|label| contains(&label.name)));
        if !matches {
            return None;
        }
        (
            normalize_oid(id)?,
            parents
                .split_whitespace()
                .filter_map(normalize_oid)
                .collect(),
        )
    } else {
        (
            id.to_owned(),
            parents.split_whitespace().map(str::to_owned).collect(),
        )
    };

    Some(CommitSummary {
        id,
        short_id: short_id.to_owned(),
        summary: summary.to_owned(),
        body: String::new(),
        author_name: author_name.to_owned(),
        author_email: author_email.to_owned(),
        timestamp: timestamp.parse().unwrap_or(0),
        parents,
        refs: Vec::new(),
        on_current_branch: true,
        on_tracking_branch: false,
        path: None,
    })
}

#[derive(Clone, PartialEq)]
pub(super) struct BranchTips {
    pub(super) head: Option<String>,
    pub(super) upstream: Option<String>,
}

impl BranchTips {
    fn from_catalog(repo: &Repository, catalog: &refs::RefCatalog) -> Self {
        Self {
            head: catalog.head(repo),
            upstream: catalog.upstream_oid(repo),
        }
    }

    pub(super) fn frontier(&self) -> HashMap<String, u8> {
        let mut frontier = HashMap::new();
        for (tip, mask) in [(&self.head, 1), (&self.upstream, 2)] {
            if let Some(id) = tip {
                *frontier.entry(id.clone()).or_default() |= mask;
            }
        }
        frontier
    }
}

pub(super) fn propagate_membership<'a>(
    frontier: &mut HashMap<String, u8>,
    id: &str,
    parents: impl Iterator<Item = &'a str>,
) -> u8 {
    let mask = frontier.remove(id).unwrap_or_default();
    if mask != 0 {
        for parent in parents {
            *frontier.entry(parent.to_owned()).or_default() |= mask;
        }
    }
    mask
}

fn mark_on_current_branch(
    processes: &ReadProcesses,
    repo: &Repository,
    tips: &BranchTips,
    commits: &mut [CommitSummary],
) -> AppResult<()> {
    // Children precede every parent, including across merges with skewed dates.
    // Walking the requested commits as additional tips lets us resolve negative
    // answers as soon as we encounter them, even on unrelated branches.
    for page in commits.chunks_mut(80) {
        let ids = page.iter().map(|c| c.id.as_str()).collect::<Vec<_>>();
        let membership = page_membership(processes, repo, tips, &ids)?;
        for commit in page {
            let mask = membership.get(&commit.id).copied().unwrap_or_default();
            commit.on_current_branch = mask & 1 != 0;
            commit.on_tracking_branch = mask & 2 != 0;
        }
    }
    Ok(())
}

pub(super) fn page_membership(
    processes: &ReadProcesses,
    repo: &Repository,
    tips: &BranchTips,
    ids: &[&str],
) -> AppResult<HashMap<String, u8>> {
    let mut frontier = tips.frontier();
    let mut wanted = ids.iter().copied().collect::<HashSet<_>>();
    let mut result = HashMap::new();
    if wanted.is_empty() || frontier.is_empty() {
        return Ok(result);
    }
    let mut args = vec!["rev-list", "--topo-order", "--parents"];
    args.extend(tips.head.as_deref());
    args.extend(tips.upstream.as_deref());
    args.extend(wanted.iter().copied());
    let mut child = spawn_git_stdout(repo.workdir(), &args)?;
    let mut reader = BufReader::new(child.stdout.take().expect("piped Git output"));
    let child = processes.track(child)?;
    let mut line = Vec::new();
    while read_git_line(&mut reader, &mut line)? {
        let row = String::from_utf8_lossy(&line);
        let mut fields = row.split_ascii_whitespace();
        let Some(id) = fields.next() else { continue };
        let mask = propagate_membership(&mut frontier, id, fields);
        if wanted.remove(id) {
            result.insert(id.to_string(), mask);
            if wanted.is_empty() {
                break;
            }
        }
    }
    processes.active()?;
    if wanted.is_empty() {
        child
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .finish_preview();
    } else {
        processes.wait_checked(&child, "Could not read commit ancestry")?;
    }
    Ok(result)
}

pub(super) fn apply_ref_labels(
    commits: &mut [CommitSummary],
    labels: &HashMap<String, Vec<CommitRefLabel>>,
) {
    for commit in commits {
        if let Some(mut refs) = labels.get(&commit.id).cloned() {
            refs.sort_by(|left, right| {
                ref_kind_rank(&left.kind)
                    .cmp(&ref_kind_rank(&right.kind))
                    .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            });
            commit.refs = refs;
        }
    }
}

pub(super) fn ref_kind_rank(kind: &str) -> u8 {
    match kind {
        "head" => 0,
        "branch" => 1,
        "remote" => 2,
        "tag" => 3,
        _ => 4,
    }
}

fn history_labels(
    catalog: &refs::RefCatalog,
    head: Option<&str>,
    selected: &[String],
) -> (HashMap<String, Vec<CommitRefLabel>>, Vec<String>) {
    let mut labels: HashMap<String, Vec<CommitRefLabel>> = HashMap::new();
    let mut missing: HashSet<&str> = selected.iter().map(String::as_str).collect();
    for entry in &catalog.entries {
        let Some(relative) = entry.name.strip_prefix("refs/") else {
            continue;
        };
        let Some((namespace, name)) = relative.split_once('/') else {
            continue;
        };
        for alias in [entry.name.as_str(), relative, name] {
            missing.remove(alias);
        }
        let kind = match namespace {
            "heads" => "branch",
            "tags" => "tag",
            "remotes" if catalog.is_remote_branch(name) => "remote",
            _ => continue,
        };
        let oid = if entry.peeled.is_empty() {
            &entry.oid
        } else {
            &entry.peeled
        };
        labels.entry(oid.clone()).or_default().push(CommitRefLabel {
            name: name.to_string(),
            kind: kind.to_string(),
        });
    }

    if let Some(oid) = head {
        missing.remove("HEAD");
        labels.entry(oid.to_owned()).or_default().insert(
            0,
            CommitRefLabel {
                name: "HEAD".to_string(),
                kind: "head".to_string(),
            },
        );
    }
    // A saved selection can outlive a branch deleted outside the app.
    let selected = selected
        .iter()
        .filter(|rev| !missing.contains(rev.as_str()))
        .cloned()
        .collect();
    (labels, selected)
}
