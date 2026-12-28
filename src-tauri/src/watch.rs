use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use notify::event::{CreateKind, ModifyKind, RenameMode};
use notify::{
    Config, ErrorKind, Event, EventKind, PollWatcher, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::error::AppResult;
use crate::git::strip_verbatim_prefix;

const DEBOUNCE: Duration = Duration::from_millis(600);
const MAX_CHANGED_PATHS: usize = 48;
const IGNORE_BATCH: usize = 256;
const MAX_IGNORE_CACHE: usize = 16 * IGNORE_BATCH;
/// Walk this many levels so output folders are never part of a recursive watch.
/// Deeper folders get one recursive watch, and new directories above this depth
/// are attached when they are created.
const WATCH_SPLIT_DEPTH: u8 = 4;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoChanged {
    path: String,
    paths: Vec<String>,
    overflow: bool,
}

struct Pending {
    generation: u64,
    at: Instant,
    paths: Vec<String>,
    overflow: bool,
    rules: Arc<IgnoreRules>,
}

struct AttachRequest {
    root: String,
    path: PathBuf,
}

#[derive(Default)]
struct WatchPlan {
    wanted: HashSet<String>,
    /// Roots whose watcher is still being built on a background thread.
    starting: HashSet<String>,
}

struct WatchEntry {
    watcher: Box<dyn Watcher + Send>,
    rules: Arc<IgnoreRules>,
}

enum WatchFault {
    Limit,
    Other(notify::Error),
}

#[derive(Default)]
pub struct WatchState {
    watchers: Arc<Mutex<HashMap<String, WatchEntry>>>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    plan: Arc<Mutex<WatchPlan>>,
    attach: OnceLock<mpsc::Sender<AttachRequest>>,
}

fn skip_watch_dir(name: &str) -> bool {
    matches!(
        name,
        "Intermediate"
            | "Binaries"
            | "DerivedDataCache"
            | "Saved"
            | "Build"
            | "node_modules"
            | "target"
            | "dist"
            | ".vs"
            | ".idea"
    )
}

fn ignored(root: &Path, path: &Path) -> bool {
    // Linked worktrees also watch Git metadata outside the worktree root.
    // Worktree lockfiles such as Cargo.lock must pass through to check-ignore.
    let git_scratch = || {
        path.extension()
            .is_some_and(|ext| ext == "lock" || ext == "tmp")
    };
    let Ok(relative) = path.strip_prefix(root) else {
        return git_scratch();
    };
    let mut parts = relative.iter();
    while let Some(name) = parts.next() {
        if name == ".git" {
            // A branch name can contain any of the directory names below.
            return parts.next().is_some_and(|part| part == "objects") || git_scratch();
        }
        if name.to_str().is_some_and(skip_watch_dir) {
            return true;
        }
    }
    false
}

/// The fixed list above plus the repository's own ignore rules (`.gitignore`
/// files, `.git/info/exclude`, and the global excludes file), so build output
/// the project ignores neither gets watched nor triggers a refresh.
struct IgnoreRules {
    root: PathBuf,
    repo: Option<crate::git::Repository>,
    cache: Mutex<HashMap<String, (u128, bool)>>,
}

impl IgnoreRules {
    fn open(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            repo: crate::git::open_at(root).ok(),
            cache: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    fn fixed_only() -> Self {
        Self {
            root: PathBuf::new(),
            repo: None,
            cache: Mutex::new(HashMap::new()),
        }
    }

    fn query_path(&self, path: &Path, dir: bool) -> Option<String> {
        let rel = relative_path(&self.root, path)?;
        if rel == ".git" || rel.starts_with(".git/") {
            return None;
        }
        Some(if dir { format!("{rel}/") } else { rel })
    }

    /// One native ignore query for a batch of paths. A failure delivers events.
    fn ignored_set(&self, queries: &[Option<String>]) -> HashSet<String> {
        let Some(repo) = &self.repo else {
            return HashSet::new();
        };
        let mut ignored = HashSet::new();
        let mut missing = Vec::new();
        let mut stamps = Vec::new();
        // Finish the filesystem reads before taking the shared cache lock.
        let batch = ignore_stamps(repo, queries);
        {
            let cache = self.cache.lock().unwrap_or_else(|err| err.into_inner());
            for (query, stamp) in batch {
                if let Some(&(cached_stamp, value)) = cache.get(query) {
                    if cached_stamp == stamp {
                        if value {
                            ignored.insert(query.to_owned());
                        }
                        continue;
                    }
                }
                missing.push(query.to_owned());
                stamps.push(stamp);
            }
        }
        if missing.is_empty() {
            return ignored;
        }
        let Ok(found) = crate::git::ignored_queries(repo, &missing) else {
            return ignored;
        };
        let mut cache = self.cache.lock().unwrap_or_else(|err| err.into_inner());
        if cache.len() + missing.len() > MAX_IGNORE_CACHE {
            cache.clear();
        }
        for (query, stamp) in missing.into_iter().zip(stamps) {
            let value = found.contains(&query);
            cache.insert(query, (stamp, value));
        }
        ignored.extend(found);
        ignored
    }

    fn visible_paths<T: AsRef<Path>>(&self, paths: Vec<T>, dir: bool) -> Vec<T> {
        let mut visible = Vec::new();
        let mut paths = paths.into_iter();
        loop {
            let batch: Vec<_> = paths.by_ref().take(IGNORE_BATCH).collect();
            if batch.is_empty() {
                break;
            }
            let queries: Vec<_> = batch
                .iter()
                .map(|path| self.query_path(path.as_ref(), dir))
                .collect();
            let ignored = self.ignored_set(&queries);
            visible.extend(batch.into_iter().zip(queries).filter_map(|(path, query)| {
                (!query.is_some_and(|query| ignored.contains(&query))).then_some(path)
            }));
        }
        visible
    }
}

/// The index and excludes apply to the whole batch. Sibling files also
/// share the same chain of ancestor .gitignore files.
fn ignore_stamps<'a>(
    repo: &crate::git::Repository,
    queries: &'a [Option<String>],
) -> Vec<(&'a str, u128)> {
    fn mtime(path: &Path) -> u128 {
        fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos())
            .unwrap_or(0)
    }
    let mut queries = queries.iter().flatten().peekable();
    if queries.peek().is_none() {
        return Vec::new();
    }
    let mut base = mtime(&repo.path().join("index"))
        .wrapping_add(mtime(&repo.commondir().join("info/exclude")));
    if repo.commondir() != repo.path() {
        base = base.wrapping_add(mtime(&repo.path().join("info/exclude")));
    }
    let mut directories = HashMap::new();
    queries
        .map(|query| {
            let mut stamp = base;
            for parent in Path::new(query).ancestors().skip(1) {
                let modified = directories
                    .entry(parent)
                    .or_insert_with(|| mtime(&repo.workdir().join(parent).join(".gitignore")));
                stamp = stamp.wrapping_add(*modified);
            }
            (query.as_str(), stamp)
        })
        .collect()
}

/// `path` relative to `root` with forward slashes; None for the root itself or outside it.
fn relative_path(root: &Path, path: &Path) -> Option<String> {
    #[cfg(windows)]
    let (root, path) = (
        PathBuf::from(strip_verbatim_prefix(&root.to_string_lossy())),
        PathBuf::from(strip_verbatim_prefix(&path.to_string_lossy())),
    );
    let rel = path.strip_prefix(root).ok()?;
    if rel.as_os_str().is_empty() {
        return None;
    }
    let name = rel.to_string_lossy();
    Some(if cfg!(windows) {
        name.replace('\\', "/")
    } else {
        name.into_owned()
    })
}

fn attachment_depth(root: &Path, path: &Path) -> Option<u8> {
    let relative = relative_path(root, path)?;
    let mut depth = 0;
    for part in relative.split('/') {
        if matches!(part, ".git" | "..") || depth == WATCH_SPLIT_DEPTH {
            return None;
        }
        depth += 1;
    }
    // A queued directory or one of its parents may have been replaced by a link.
    path.ancestors()
        .take(depth as usize)
        .all(|dir| dir.symlink_metadata().is_ok_and(|meta| meta.is_dir()))
        .then_some(depth)
}

fn created_paths(event: &Event) -> &[PathBuf] {
    match event.kind {
        EventKind::Modify(ModifyKind::Name(RenameMode::From))
        | EventKind::Create(CreateKind::File) => &[],
        // Paired rename notifications list the old name first.
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => {
            event.paths.get(1..).unwrap_or_default()
        }
        EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_)) => &event.paths,
        _ => &[],
    }
}

fn is_watch_limit(err: &notify::Error) -> bool {
    matches!(&err.kind, ErrorKind::MaxFilesWatch)
}

fn watch_fault(err: notify::Error) -> WatchFault {
    if is_watch_limit(&err) {
        WatchFault::Limit
    } else {
        WatchFault::Other(err)
    }
}

fn watch_tree(
    watcher: &mut dyn Watcher,
    path: &Path,
    depth: u8,
    rules: &IgnoreRules,
) -> Result<(), WatchFault> {
    let mut layer = vec![path.to_path_buf()];
    for level in depth..=WATCH_SPLIT_DEPTH {
        let recursive = level == WATCH_SPLIT_DEPTH;
        let mode = if recursive {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        };
        let mut children = Vec::new();
        for directory in layer {
            if let Err(error) = watcher.watch(&directory, mode).map_err(watch_fault) {
                if level == depth || matches!(error, WatchFault::Limit) {
                    return Err(error);
                }
                continue;
            }
            if !recursive {
                children.extend(
                    fs::read_dir(directory)
                        .into_iter()
                        .flatten()
                        .flatten()
                        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                        .map(|entry| entry.path())
                        .filter(|path| {
                            path.file_name().is_some_and(|name| name != ".git")
                                && !ignored(&rules.root, path)
                        }),
                );
            }
        }
        if children.is_empty() {
            break;
        }
        layer = rules.visible_paths(children, true);
    }
    Ok(())
}

fn watch_optional(
    watcher: &mut dyn Watcher,
    path: &Path,
    mode: RecursiveMode,
) -> Result<(), WatchFault> {
    if !path.is_dir() {
        return Ok(());
    }
    match watcher.watch(path, mode) {
        Ok(()) => Ok(()),
        Err(err) if is_watch_limit(&err) => Err(WatchFault::Limit),
        Err(_) => Ok(()),
    }
}

fn watch_repo(
    watcher: &mut dyn Watcher,
    root: &Path,
    rules: &IgnoreRules,
) -> Result<(), WatchFault> {
    watch_tree(watcher, root, 0, rules)?;

    // A linked worktree has a `.git` file pointing at its own git folder, and
    // shares refs with the main repository's.
    let fallback = root.join(".git");
    let (git_dir, common_dir) = rules
        .repo
        .as_ref()
        .map_or((fallback.as_path(), fallback.as_path()), |repo| {
            (repo.path(), repo.commondir())
        });
    watch_optional(watcher, git_dir, RecursiveMode::NonRecursive)?;
    if common_dir != git_dir {
        watch_optional(watcher, common_dir, RecursiveMode::NonRecursive)?;
    }
    watch_optional(watcher, &common_dir.join("refs"), RecursiveMode::Recursive)?;
    Ok(())
}

fn note_change(
    pending: &Mutex<HashMap<String, Pending>>,
    repo: &str,
    paths: &[PathBuf],
    rules: &Arc<IgnoreRules>,
    rescan: bool,
) {
    let mut map = pending.lock().unwrap_or_else(|err| err.into_inner());
    let slot = map.entry(repo.to_string()).or_insert_with(|| Pending {
        generation: 0,
        at: Instant::now(),
        paths: Vec::new(),
        overflow: false,
        rules: rules.clone(),
    });
    slot.generation = slot.generation.wrapping_add(1);
    slot.at = Instant::now();
    if rescan {
        slot.overflow = true;
        slot.paths.clear();
    }
    if slot.overflow {
        return;
    }
    for path in paths {
        let text = path.to_string_lossy();
        if slot.paths.iter().any(|existing| existing == &text) {
            continue;
        }
        if slot.paths.len() >= IGNORE_BATCH {
            slot.overflow = true;
            slot.paths.clear();
            return;
        }
        slot.paths.push(text.into_owned());
    }
}

fn event_handler(
    path: String,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    attach: mpsc::Sender<AttachRequest>,
    rules: Arc<IgnoreRules>,
) -> impl Fn(Result<Event, notify::Error>) + Send + 'static {
    move |result| {
        let mut event = match result {
            Ok(event) if !event.need_rescan() => event,
            _ => {
                note_change(&pending, &path, &[], &rules, true);
                return;
            }
        };
        if !matches!(
            event.kind,
            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
        ) {
            return;
        }
        for changed in created_paths(&event) {
            if !ignored(&rules.root, changed) && attachment_depth(&rules.root, changed).is_some() {
                let _ = attach.send(AttachRequest {
                    root: path.clone(),
                    path: changed.clone(),
                });
            }
        }
        event.paths.retain(|path| !ignored(&rules.root, path));
        if !event.paths.is_empty() {
            note_change(&pending, &path, &event.paths, &rules, false);
        }
    }
}

fn open_watcher(
    path: &str,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    attach: mpsc::Sender<AttachRequest>,
    rules: Arc<IgnoreRules>,
    poll: bool,
) -> Result<Box<dyn Watcher + Send>, WatchFault> {
    let mut watcher: Box<dyn Watcher + Send> = if poll {
        PollWatcher::new(
            event_handler(path.to_string(), pending, attach, rules.clone()),
            Config::default().with_poll_interval(Duration::from_secs(4)),
        )
        .map(|watcher| Box::new(watcher) as Box<dyn Watcher + Send>)
        .map_err(watch_fault)?
    } else {
        RecommendedWatcher::new(
            event_handler(path.to_string(), pending, attach, rules.clone()),
            Config::default(),
        )
        .map(|watcher| Box::new(watcher) as Box<dyn Watcher + Send>)
        .map_err(watch_fault)?
    };
    watch_repo(&mut *watcher, Path::new(path), &rules)?;
    Ok(watcher)
}

fn watch_error(fault: WatchFault) -> crate::error::AppError {
    let detail = match &fault {
        WatchFault::Limit => "OS file watch limit reached".to_string(),
        WatchFault::Other(err) => err.to_string(),
    };
    crate::error::AppError::msg(format!("Could not watch folder: {detail}"))
}

fn watch_path(
    path: String,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    attach: mpsc::Sender<AttachRequest>,
) -> AppResult<WatchEntry> {
    let rules = Arc::new(IgnoreRules::open(Path::new(&path)));
    let watcher = match open_watcher(&path, pending.clone(), attach.clone(), rules.clone(), false) {
        Ok(watcher) => watcher,
        Err(WatchFault::Limit) => {
            open_watcher(&path, pending, attach, rules.clone(), true).map_err(watch_error)?
        }
        Err(fault) => return Err(watch_error(fault)),
    };
    Ok(WatchEntry { watcher, rules })
}

fn start_debouncer(app: &AppHandle, state: &WatchState) -> mpsc::Sender<AttachRequest> {
    let (sender, receiver) = mpsc::channel::<AttachRequest>();
    let pending = state.pending.clone();
    let watchers = state.watchers.clone();
    let app = app.clone();
    thread::spawn(move || loop {
        let mut attachments = HashMap::<String, HashSet<PathBuf>>::new();
        while let Ok(request) = receiver.try_recv() {
            attachments
                .entry(request.root)
                .or_default()
                .insert(request.path);
        }
        for (root, paths) in attachments {
            let rules = watchers
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .get(&root)
                .map(|entry| entry.rules.clone());
            let Some(rules) = rules else {
                continue;
            };
            for path in rules.visible_paths(paths.into_iter().collect(), true) {
                let Some(depth) = attachment_depth(&rules.root, &path) else {
                    continue;
                };
                let mut map = watchers.lock().unwrap_or_else(|err| err.into_inner());
                let Some(entry) = map
                    .get_mut(&root)
                    .filter(|entry| Arc::ptr_eq(&entry.rules, &rules))
                else {
                    break;
                };
                let _ = watch_tree(&mut *entry.watcher, &path, depth, &rules);
            }
        }

        thread::sleep(Duration::from_millis(150));
        let now = Instant::now();
        let due: Vec<(String, u64)> = {
            let map = pending.lock().unwrap_or_else(|err| err.into_inner());
            map.iter()
                .filter(|(_, item)| now.duration_since(item.at) >= DEBOUNCE)
                .map(|(path, item)| (path.clone(), item.generation))
                .collect()
        };
        for (path, generation) in due {
            let item = {
                let mut map = pending.lock().unwrap_or_else(|err| err.into_inner());
                match map.get(&path) {
                    Some(item)
                        if item.generation == generation && item.at.elapsed() >= DEBOUNCE =>
                    {
                        map.remove(&path)
                    }
                    _ => None,
                }
            };
            let Some(item) = item else { continue };
            let mut paths = item.rules.visible_paths(item.paths, false);
            let overflow = item.overflow || paths.len() > MAX_CHANGED_PATHS;
            if paths.is_empty() && !overflow {
                continue;
            }
            if overflow {
                paths.clear();
            }
            let _ = app.emit(
                "repo-changed",
                RepoChanged {
                    path,
                    paths,
                    overflow,
                },
            );
        }
    });
    sender
}

pub fn sync_watches(app: &AppHandle, state: &WatchState, paths: Vec<String>) -> AppResult<()> {
    let attach = state.attach.get_or_init(|| start_debouncer(app, state));

    let wanted: HashSet<String> = paths
        .into_iter()
        .map(|path| strip_verbatim_prefix(&path))
        .filter(|path| !path.is_empty() && Path::new(path).exists())
        .collect();

    // This runs on the caller's thread in call order, so the wanted set is
    // always the latest one. Building a watcher walks the tree, which can take
    // seconds on a large repository, so that part happens on its own thread.
    let to_start: Vec<String> = {
        let mut plan = state.plan.lock().unwrap_or_else(|err| err.into_inner());
        let mut watchers = state.watchers.lock().unwrap_or_else(|err| err.into_inner());
        watchers.retain(|path, _| wanted.contains(path));
        let to_start = wanted
            .iter()
            .filter(|path| !watchers.contains_key(*path) && !plan.starting.contains(*path))
            .cloned()
            .collect::<Vec<_>>();
        plan.starting.extend(to_start.iter().cloned());
        plan.wanted = wanted;
        to_start
    };

    for path in to_start {
        let watchers = state.watchers.clone();
        let pending = state.pending.clone();
        let plan = state.plan.clone();
        let attach = attach.clone();
        thread::spawn(move || {
            let entry = watch_path(path.clone(), pending, attach).ok();
            let mut plan = plan.lock().unwrap_or_else(|err| err.into_inner());
            plan.starting.remove(&path);
            let Some(entry) = entry else { return };
            if !plan.wanted.contains(&path) {
                return;
            }
            watchers
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .entry(path)
                .or_insert(entry);
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{ignored, IgnoreRules};
    use notify::event::{CreateKind, ModifyKind, RenameMode};
    use notify::{Event, EventKind};
    use std::fs;
    use std::path::Path;
    use std::sync::{mpsc, Arc, Mutex};

    #[test]
    fn event_filter_keeps_worktree_lockfiles_and_refs_named_like_build_folders() {
        for root in ["repo", "Build/repo", "work/target/repo"] {
            let pending = Arc::new(Mutex::new(std::collections::HashMap::new()));
            let (attach, _receiver) = mpsc::channel();
            let rules = Arc::new(IgnoreRules {
                root: root.into(),
                ..IgnoreRules::fixed_only()
            });
            let handler = super::event_handler(root.into(), pending.clone(), attach, rules);
            let keep = [
                "Cargo.lock",
                "src/yarn.lock",
                ".git/refs/heads/target",
                "src/lib.rs",
            ];
            let skip = [
                ".git/index.lock",
                ".git/objects/ab/cd",
                "module/target/debug/app",
            ];
            let paths = keep
                .into_iter()
                .chain(skip)
                .map(|name| Path::new(root).join(name));
            let mut event = Event::new(EventKind::Modify(ModifyKind::Any));
            event.paths.extend(paths);
            handler(Ok(event));
            let expected =
                keep.map(|name| Path::new(root).join(name).to_string_lossy().into_owned());
            assert_eq!(pending.lock().unwrap()[root].paths, expected);
        }
    }

    #[test]
    fn moving_directories_into_a_split_watch_attaches_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        fs::create_dir(&root).unwrap();
        let source = dir.path().join("outside");
        let target = root.join("module");
        fs::create_dir_all(source.join("src")).unwrap();
        fs::rename(&source, &target).unwrap();
        fs::create_dir(&source).unwrap();
        let (attach, receiver) = mpsc::channel();
        let handler = super::event_handler(
            root.to_string_lossy().into_owned(),
            Arc::default(),
            attach,
            Arc::new(IgnoreRules {
                root: root.clone(),
                ..IgnoreRules::fixed_only()
            }),
        );
        let rename = |mode| Event::new(EventKind::Modify(ModifyKind::Name(mode)));
        for event in [
            rename(RenameMode::To).add_path(target.clone()),
            rename(RenameMode::Any).add_path(target.clone()),
            rename(RenameMode::Both)
                .add_path(source.clone())
                .add_path(target.clone()),
            Event::new(EventKind::Create(CreateKind::Folder)).add_path(target.clone()),
        ] {
            handler(Ok(event));
            assert_eq!(receiver.try_recv().unwrap().path, target);
            assert!(receiver.try_recv().is_err());
        }
        handler(Ok(rename(RenameMode::From).add_path(target.clone())));
        handler(Ok(rename(RenameMode::To).add_path(source)));
        for name in [".git/refs", "target/tmp", "a/b/c/d/e"] {
            let directory = root.join(name);
            fs::create_dir_all(&directory).unwrap();
            handler(Ok(
                Event::new(EventKind::Create(CreateKind::Folder)).add_path(directory)
            ));
        }
        #[cfg(unix)]
        {
            let link = root.join("link");
            std::os::unix::fs::symlink(dir.path(), &link).unwrap();
            handler(Ok(rename(RenameMode::To).add_path(link)));
        }
        assert!(receiver.try_recv().is_err());
    }

    #[test]
    fn repeated_changes_at_the_batch_limit_keep_their_paths() {
        let rules = Arc::new(IgnoreRules::fixed_only());
        let pending = Mutex::default();
        let paths: Vec<_> = (0..super::IGNORE_BATCH)
            .map(|index| Path::new("repo").join(format!("{index}.txt")))
            .collect();
        let add = |paths: &[_]| super::note_change(&pending, "repo", paths, &rules, false);
        add(&paths);
        add(&paths[..1]);
        {
            let map = pending.lock().unwrap();
            assert!(!map["repo"].overflow);
            assert_eq!(map["repo"].paths.len(), paths.len());
        }
        add(&["repo/extra.txt".into()]);
        add(&paths[..1]);
        let map = pending.lock().unwrap();
        assert!(map["repo"].overflow);
        assert!(map["repo"].paths.is_empty());
    }

    #[test]
    fn skips_nested_build_output_and_git_objects() {
        let ignored = |path: &Path| ignored(Path::new("repo"), path);
        assert!(ignored(Path::new(
            "repo/module/Intermediate/Build/cache.obj"
        )));
        assert!(ignored(Path::new("repo/module/Binaries/Win64/app.exe")));
        assert!(ignored(Path::new("repo/.git/objects/ab/cd")));
        assert!(ignored(Path::new("repo/.git/index.lock")));
        assert!(!ignored(Path::new("repo/module/src/detail/impl.cpp")));
        assert!(!ignored(Path::new("repo/.git/index")));
        assert!(!ignored(Path::new("repo/.git/refs/heads/main")));
        let paths = vec![Path::new("repo/module/src/a.cpp")];
        assert_eq!(
            IgnoreRules::fixed_only().visible_paths(paths.clone(), false),
            paths
        );
    }

    fn git(root: &Path, args: &[&str]) {
        let mut command = crate::locate::command("git");
        command.arg("-C").arg(root).args(args);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        assert!(command.status().unwrap().success(), "{args:?}");
    }

    #[test]
    #[ignore = "checks a warm batch of 256 filesystem events 100 times"]
    fn bench_watch_batch() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q"]);
        let rules = IgnoreRules::open(root);
        let paths: Vec<_> = (0..super::IGNORE_BATCH)
            .map(|i| root.join(format!("src/modules/shared/item-{i}.txt")))
            .collect();
        assert_eq!(rules.visible_paths(paths.clone(), false), paths);
        assert!(!rules.cache.lock().unwrap().is_empty());
        let start = std::time::Instant::now();
        for _ in 0..100 {
            assert_eq!(rules.visible_paths(paths.clone(), false), paths);
        }
        println!("100 warm watch batches: {:?}", start.elapsed());
    }

    #[test]
    fn cached_paths_follow_nested_ignore_files_and_index_changes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q"]);
        let nested = root.join("src");
        fs::create_dir(&nested).unwrap();
        let paths = vec![nested.join("app.lock"), root.join("app.lock")];
        for path in &paths {
            fs::write(path, "tracked later").unwrap();
        }
        let rules = IgnoreRules::open(root);
        let visible = || rules.visible_paths(paths.clone(), false);
        assert_eq!(visible(), paths);
        fs::write(nested.join(".gitignore"), "*.lock\n").unwrap();
        assert_eq!(visible(), paths[1..]);
        fs::write(root.join(".gitignore"), "*.lock\n").unwrap();
        assert!(visible().is_empty());
        git(root, &["add", "-f", "--", "src/app.lock"]);
        assert_eq!(visible(), paths[..1]);
        fs::remove_file(root.join(".gitignore")).unwrap();
        assert_eq!(visible(), paths);
    }

    #[test]
    fn watch_cache_stays_bounded_across_many_distinct_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q"]);
        fs::write(root.join(".gitignore"), "*.generated\n").unwrap();
        let rules = IgnoreRules::open(root);
        let paths = (0..=super::MAX_IGNORE_CACHE)
            .map(|i| root.join(format!("item-{i}.generated")))
            .collect();
        assert!(rules.visible_paths(paths, false).is_empty());
        assert!(rules.cache.lock().unwrap().len() <= super::MAX_IGNORE_CACHE);
        assert!(rules
            .visible_paths(vec![root.join("item-0.generated")], false)
            .is_empty());
    }

    #[test]
    fn follows_the_repository_gitignore_except_for_tracked_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("out")).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        git(root, &["init", "-q"]);
        fs::write(root.join(".gitignore"), "out/\n*.log\n").unwrap();
        fs::write(root.join("kept.log"), "tracked anyway\n").unwrap();
        git(root, &["add", "-f", "--", "kept.log"]);

        let rules = IgnoreRules::open(root);
        assert_eq!(
            rules.visible_paths(vec![root.join("src"), root.join("out")], true),
            vec![root.join("src")]
        );
        let visible = vec![
            root.join("kept.log"),
            root.join("src/main.rs"),
            root.join(".git/index"),
        ];
        let mut candidates = visible.clone();
        candidates.extend([root.join("out/app.o"), root.join("debug.log")]);
        assert_eq!(rules.visible_paths(candidates, false), visible);
    }
}
