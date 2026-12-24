use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

use crate::filetree::{
    is_always_ignored_rel_path, validate_floor_root, FileTreeChangedEvent, FileTreeError,
};
use crate::floors::FloorResourceCleanup;

pub const FILETREE_WATCH_DEBOUNCE: Duration = Duration::from_millis(250);
pub const FILETREE_CHANGED_EVENT_NAME: &str = "filetree:changed";

pub trait FileTreeEventSink: Send + Sync {
    fn emit_changed(&self, event: FileTreeChangedEvent);
}

pub struct TauriFileTreeEventSink {
    app: AppHandle,
}

impl TauriFileTreeEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl FileTreeEventSink for TauriFileTreeEventSink {
    fn emit_changed(&self, event: FileTreeChangedEvent) {
        let _ = self.app.emit(FILETREE_CHANGED_EVENT_NAME, event);
    }
}

enum WatchSignal {
    Changed(Vec<String>),
    Stop,
}

struct WatchEntry {
    floor_id: String,
    stop_tx: Sender<WatchSignal>,
    // Dropped first on unwatch/cleanup so Windows releases directory handles immediately.
    _watcher: Option<RecommendedWatcher>,
}

impl WatchEntry {
    fn stop(mut self) {
        drop(self._watcher.take());
        let _ = self.stop_tx.send(WatchSignal::Stop);
    }
}

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if !rest.starts_with(r"UNC\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

fn to_relative_forward_path(root: &Path, candidate: &Path) -> Option<String> {
    let clean_root = strip_verbatim_prefix(root);
    let clean_candidate = strip_verbatim_prefix(candidate);
    let rel = clean_candidate.strip_prefix(&clean_root).ok()?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    let trimmed = rel_str.trim_matches('/').to_string();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed)
}

pub struct FileTreeWatcherManager {
    entries: Mutex<HashMap<String, WatchEntry>>,
    debounce: Duration,
}

impl Default for FileTreeWatcherManager {
    fn default() -> Self {
        Self::new(FILETREE_WATCH_DEBOUNCE)
    }
}

impl FileTreeWatcherManager {
    pub fn new(debounce: Duration) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            debounce,
        }
    }

    pub fn watch(
        &self,
        watch_id: String,
        floor_id: String,
        floor_root: &str,
        sink: Arc<dyn FileTreeEventSink>,
    ) -> Result<(), FileTreeError> {
        if watch_id.trim().is_empty()
            || floor_id.trim().is_empty()
            || watch_id.contains('\0')
            || floor_id.contains('\0')
        {
            return Err(FileTreeError::InvalidPath(
                "watchId e floorId não podem ser vazios nem conter byte nulo".to_string(),
            ));
        }

        // Stop any existing watcher for this watch_id first.
        self.unwatch(&watch_id);

        let (_, canonical_root) = validate_floor_root(floor_root)?;
        let raw_root = PathBuf::from(floor_root);

        let (tx, rx) = mpsc::channel::<WatchSignal>();
        let event_tx = tx.clone();
        let filter_root_canon = canonical_root.clone();
        let filter_root_raw = raw_root;

        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(event) = res else {
                return;
            };
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            let mut batch = Vec::new();
            for path in &event.paths {
                let rel = to_relative_forward_path(&filter_root_canon, path)
                    .or_else(|| to_relative_forward_path(&filter_root_raw, path));
                if let Some(rel_path) = rel {
                    if !is_always_ignored_rel_path(&rel_path) {
                        batch.push(rel_path);
                    }
                }
            }
            if !batch.is_empty() {
                let _ = event_tx.send(WatchSignal::Changed(batch));
            }
        })
        .map_err(|err| {
            FileTreeError::WatcherFailed(format!("falha ao criar watcher: {err}"))
        })?;

        watcher
            .watch(&canonical_root, RecursiveMode::Recursive)
            .map_err(|err| {
                FileTreeError::WatcherFailed(format!(
                    "falha ao observar '{}': {err}",
                    canonical_root.display()
                ))
            })?;

        let debounce = self.debounce;
        let thread_watch_id = watch_id.clone();
        let thread_floor_id = floor_id.clone();

        thread::Builder::new()
            .name(format!("filetree-watch-{watch_id}"))
            .spawn(move || {
                let mut deadline: Option<Instant> = None;
                let mut pending = BTreeSet::<String>::new();
                loop {
                    let next = match deadline {
                        None => match rx.recv() {
                            Ok(signal) => Some(signal),
                            Err(_) => return,
                        },
                        Some(due) => {
                            let wait_for = due.saturating_duration_since(Instant::now());
                            if wait_for.is_zero() {
                                None
                            } else {
                                match rx.recv_timeout(wait_for) {
                                    Ok(signal) => Some(signal),
                                    Err(RecvTimeoutError::Timeout) => None,
                                    Err(RecvTimeoutError::Disconnected) => return,
                                }
                            }
                        }
                    };

                    match next {
                        Some(WatchSignal::Stop) => return,
                        Some(WatchSignal::Changed(paths)) => {
                            for path in paths {
                                pending.insert(path);
                            }
                            deadline = Some(Instant::now() + debounce);
                        }
                        None => {
                            deadline = None;
                            if !pending.is_empty() {
                                let changed_paths: Vec<String> =
                                    std::mem::take(&mut pending).into_iter().collect();
                                sink.emit_changed(FileTreeChangedEvent {
                                    watch_id: thread_watch_id.clone(),
                                    floor_id: thread_floor_id.clone(),
                                    changed_paths,
                                });
                            }
                        }
                    }
                }
            })
            .map_err(|err| {
                FileTreeError::WatcherFailed(format!("falha ao iniciar thread do watcher: {err}"))
            })?;

        let previous = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                watch_id,
                WatchEntry {
                    floor_id,
                    stop_tx: tx,
                    _watcher: Some(watcher),
                },
            );
        if let Some(prev) = previous {
            prev.stop();
        }

        Ok(())
    }

    pub fn unwatch(&self, watch_id: &str) {
        let entry = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(watch_id);
        if let Some(entry) = entry {
            entry.stop();
        }
    }

    pub fn unwatch_by_floor(&self, floor_id: &str) -> usize {
        let to_stop: Vec<WatchEntry> = {
            let mut entries = self
                .entries
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let ids: Vec<String> = entries
                .iter()
                .filter(|(_, entry)| entry.floor_id == floor_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter().filter_map(|id| entries.remove(&id)).collect()
        };

        let count = to_stop.len();
        for entry in to_stop {
            entry.stop();
        }
        count
    }

    pub fn unwatch_all(&self) {
        let to_stop: Vec<WatchEntry> = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .drain()
            .map(|(_, entry)| entry)
            .collect();
        for entry in to_stop {
            entry.stop();
        }
    }

    pub fn active_count(&self) -> usize {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len()
    }
}

impl Drop for FileTreeWatcherManager {
    fn drop(&mut self) {
        self.unwatch_all();
    }
}

pub struct FileTreeFloorCleanup {
    manager: Arc<FileTreeWatcherManager>,
}

impl FileTreeFloorCleanup {
    pub fn new(manager: Arc<FileTreeWatcherManager>) -> Self {
        Self { manager }
    }
}

impl FloorResourceCleanup for FileTreeFloorCleanup {
    fn cleanup_floor(&self, floor_id: &str) -> Result<(), String> {
        let _ = self.manager.unwatch_by_floor(floor_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Condvar;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-ft-watch-{label}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Default)]
    struct RecordingSink {
        events: Mutex<Vec<FileTreeChangedEvent>>,
        notify: Condvar,
    }

    impl RecordingSink {
        fn wait_for_path(&self, needle: &str, timeout: Duration) -> Option<FileTreeChangedEvent> {
            let deadline = Instant::now() + timeout;
            let mut guard = self.events.lock().unwrap_or_else(|p| p.into_inner());
            loop {
                if let Some(found) = guard
                    .iter()
                    .find(|e| e.changed_paths.iter().any(|p| p == needle))
                    .cloned()
                {
                    return Some(found);
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return None;
                }
                let (next, _) = self
                    .notify
                    .wait_timeout(guard, remaining)
                    .unwrap_or_else(|p| p.into_inner());
                guard = next;
            }
        }

        fn all_paths(&self) -> Vec<String> {
            self.events
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .iter()
                .flat_map(|e| e.changed_paths.clone())
                .collect()
        }
    }

    impl FileTreeEventSink for RecordingSink {
        fn emit_changed(&self, event: FileTreeChangedEvent) {
            self.events
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(event);
            self.notify.notify_all();
        }
    }

    #[test]
    fn watcher_emits_debounced_events_ignores_noise_and_cleans_up_by_floor() {
        let dir = TempDirGuard::new("Área Café");
        let root = dir.path();
        let root_str = root.to_string_lossy().into_owned();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();

        let watcher = Arc::new(FileTreeWatcherManager::new(Duration::from_millis(120)));
        let sink = Arc::new(RecordingSink::default());

        watcher
            .watch(
                "ft-1".to_string(),
                "floor-wt-1".to_string(),
                &root_str,
                sink.clone(),
            )
            .expect("start watch");
        assert_eq!(watcher.active_count(), 1);

        // Noisy writes must be ignored.
        fs::write(root.join(".git/index.lock"), "x").unwrap();
        fs::write(root.join("node_modules/pkg/a.js"), "x").unwrap();
        thread::sleep(Duration::from_millis(280));
        assert!(sink.all_paths().is_empty(), "ignored dirs must not emit");

        // Real project edit must emit normalized forward-slash relative path.
        fs::write(root.join("src/arquivo_ação.ts"), "export const a = 1;").unwrap();
        let event = sink
            .wait_for_path("src/arquivo_ação.ts", Duration::from_secs(5))
            .expect("expected filetree changed event");
        assert_eq!(event.watch_id, "ft-1");
        assert_eq!(event.floor_id, "floor-wt-1");

        // Floor cleanup releases watcher immediately.
        let cleanup = FileTreeFloorCleanup::new(Arc::clone(&watcher));
        cleanup.cleanup_floor("floor-wt-1").expect("cleanup floor");
        assert_eq!(watcher.active_count(), 0);
    }

    #[test]
    fn rejects_null_bytes_and_stops_previous_entry_on_rewatch() {
        let dir = TempDirGuard::new("rewatch");
        let root = dir.path();
        let root_str = root.to_string_lossy().into_owned();
        let watcher = Arc::new(FileTreeWatcherManager::new(Duration::from_millis(100)));
        let sink = Arc::new(RecordingSink::default());

        assert!(matches!(
            watcher.watch(
                "bad\0id".to_string(),
                "floor-1".to_string(),
                &root_str,
                sink.clone()
            ),
            Err(FileTreeError::InvalidPath(_))
        ));
        assert!(matches!(
            watcher.watch(
                "ok-id".to_string(),
                "floor\0bad".to_string(),
                &root_str,
                sink.clone()
            ),
            Err(FileTreeError::InvalidPath(_))
        ));
        assert_eq!(watcher.active_count(), 0);

        watcher
            .watch("same".to_string(), "floor-1".to_string(), &root_str, sink.clone())
            .expect("first watch");
        assert_eq!(watcher.active_count(), 1);

        watcher
            .watch("same".to_string(), "floor-2".to_string(), &root_str, sink)
            .expect("rewatch same id");
        assert_eq!(watcher.active_count(), 1);
        assert_eq!(watcher.unwatch_by_floor("floor-1"), 0);
        assert_eq!(watcher.unwatch_by_floor("floor-2"), 1);
        assert_eq!(watcher.active_count(), 0);
    }
}
