use serde::{de::DeserializeOwned, Serialize};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

use crate::error::{AppError, AppResult};

pub(crate) fn data_file(app: &tauri::AppHandle, name: &str) -> AppResult<std::path::PathBuf> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| AppError::msg(format!("Could not resolve app data directory: {err}")))?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(name))
}

/// Missing files mean first use. A corrupt file may need a more conservative
/// fallback, and other read failures should reach the caller.
pub(crate) fn read_json<T: DeserializeOwned + Default>(
    path: &Path,
    on_invalid: impl FnOnce() -> T,
) -> AppResult<T> {
    match std::fs::read_to_string(path) {
        Ok(data) => Ok(serde_json::from_str(&data).unwrap_or_else(|_| on_invalid())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(error) => Err(error.into()),
    }
}

pub(crate) fn write_json<T: Serialize + ?Sized>(path: &Path, value: &T) -> AppResult<()> {
    let data = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
    crate::fsutil::write_atomic(path, &data)?;
    Ok(())
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum SaveKind {
    Session,
    Layout,
    Preferences,
}

type Job = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct Pending {
    jobs: VecDeque<(SaveKind, Job)>,
    closing: bool,
}

/// Commands enqueue on the IPC thread in arrival order. Only the writer touches disk.
pub struct SaveQueue {
    pending: Arc<(Mutex<Pending>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl SaveQueue {
    pub fn start() -> std::io::Result<Self> {
        let pending = Arc::new((Mutex::new(Pending::default()), Condvar::new()));
        let shared = Arc::clone(&pending);
        let worker = thread::Builder::new()
            .name("workspace-saves".into())
            .spawn(move || {
                let (lock, ready) = &*shared;
                loop {
                    let state = lock.lock().unwrap();
                    let mut state = ready
                        .wait_while(state, |s| s.jobs.is_empty() && !s.closing)
                        .unwrap();
                    let Some((_, job)) = state.jobs.pop_front() else {
                        return;
                    };
                    drop(state);
                    job();
                }
            })?;
        Ok(Self {
            pending,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub fn enqueue(&self, kind: SaveKind, run: impl FnOnce() + Send + 'static) -> AppResult<()> {
        let (lock, ready) = &*self.pending;
        let mut state = lock.lock().unwrap();
        if state.closing {
            return Err(AppError::msg("The application is closing."));
        }
        // An explicit preference save validates its own input and returns its own result.
        // Layout snapshots must stay on the same side of that write.
        if kind != SaveKind::Preferences {
            if let Some((_, previous)) = state
                .jobs
                .iter_mut()
                .rev()
                .take_while(|(queued, _)| *queued != SaveKind::Preferences)
                .find(|(queued, _)| *queued == kind)
            {
                *previous = Box::new(run);
                return Ok(());
            }
        }
        state.jobs.push_back((kind, Box::new(run)));
        ready.notify_one();
        Ok(())
    }

    pub fn finish(&self) {
        let (lock, ready) = &*self.pending;
        lock.lock().unwrap().closing = true;
        ready.notify_one();
        if let Some(worker) = self.worker.lock().unwrap().take() {
            worker.join().expect("workspace save worker failed");
        }
    }
}

impl Drop for SaveQueue {
    fn drop(&mut self) {
        self.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc::channel;

    #[test]
    fn missing_invalid_and_unreadable_snapshots_are_distinct() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        assert_eq!(read_json(&path, || 42).unwrap(), 0);
        assert!(!path.exists());
        fs::write(&path, "invalid").unwrap();
        assert_eq!(read_json(&path, || 42).unwrap(), 42);
        fs::write(&path, [0xff]).unwrap();
        assert!(read_json(&path, || 42).is_err());
        assert!(read_json(directory.path(), || 42).is_err());
    }

    #[test]
    fn serialization_failure_neither_creates_nor_replaces_a_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        let invalid = std::collections::HashMap::from([((1, 2), true)]);
        assert!(write_json(&path, &invalid).is_err());
        assert!(!path.exists());

        let values = ["first", "second"];
        write_json(&path, &values[..]).unwrap();
        assert!(write_json(&path, &invalid).is_err());
        assert_eq!(
            fs::read(&path).unwrap(),
            serde_json::to_vec_pretty(&values).unwrap()
        );
        assert_eq!(read_json(&path, Vec::<String>::new).unwrap(), values);
    }

    #[test]
    fn shutdown_drains_latest_snapshots_and_preserves_explicit_saves_in_order() {
        let queue = SaveQueue::start().unwrap();
        let (release, wait) = channel();
        queue
            .enqueue(SaveKind::Preferences, move || wait.recv().unwrap())
            .unwrap();
        let (record, writes) = channel();
        for (kind, label) in [
            (SaveKind::Layout, "old layout"),
            (SaveKind::Session, "old session"),
            (SaveKind::Layout, "first layout"),
            (SaveKind::Session, "latest session"),
            (SaveKind::Preferences, "explicit"),
            (SaveKind::Layout, "last layout"),
        ] {
            let record = record.clone();
            queue
                .enqueue(kind, move || record.send(label).unwrap())
                .unwrap();
        }
        release.send(()).unwrap();
        queue.finish();
        assert_eq!(
            writes.try_iter().collect::<Vec<_>>(),
            ["first layout", "latest session", "explicit", "last layout"]
        );
        assert!(queue.enqueue(SaveKind::Session, || {}).is_err());
    }
}
