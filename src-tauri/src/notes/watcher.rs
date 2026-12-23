use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

use crate::floors::FloorResourceCleanup;
use crate::notes::{
    compute_content_hash, resolve_safe_note_path, NoteError, NoteUpdatedEvent,
};

pub const NOTE_WATCH_DEBOUNCE: Duration = Duration::from_millis(200);
pub const SELF_WRITE_SUPPRESS_WINDOW: Duration = Duration::from_secs(2);
pub const NOTE_UPDATED_EVENT_NAME: &str = "note:updated";

pub trait NoteEventSink: Send + Sync {
    fn emit_updated(&self, event: NoteUpdatedEvent);
}

pub struct TauriNoteEventSink {
    app: AppHandle,
}

impl TauriNoteEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl NoteEventSink for TauriNoteEventSink {
    fn emit_updated(&self, event: NoteUpdatedEvent) {
        let _ = self.app.emit(NOTE_UPDATED_EVENT_NAME, event);
    }
}

#[derive(Debug, Clone)]
struct SelfWriteRecord {
    hash: String,
    suppress_until: Instant,
}

/// Pure, testable tracker suppressing echoes of UI writes while deduplicating identical OS bursts.
#[derive(Debug, Default)]
pub struct SelfWriteTracker {
    self_writes: HashMap<PathBuf, SelfWriteRecord>,
    last_emitted: HashMap<PathBuf, String>,
}

impl SelfWriteTracker {
    pub fn record_self_write(&mut self, canonical_path: PathBuf, hash: String, now: Instant) {
        self.last_emitted.insert(canonical_path.clone(), hash.clone());
        self.self_writes.insert(
            canonical_path,
            SelfWriteRecord {
                hash,
                suppress_until: now + SELF_WRITE_SUPPRESS_WINDOW,
            },
        );
    }

    pub fn seed_hash(&mut self, canonical_path: PathBuf, hash: String) {
        self.last_emitted.insert(canonical_path, hash);
    }

    /// Returns `true` only when `new_hash` represents a real external modification.
    pub fn should_emit(&mut self, canonical_path: &Path, new_hash: &str, now: Instant) -> bool {
        if let Some(record) = self.self_writes.get(canonical_path) {
            if record.hash == new_hash && now <= record.suppress_until {
                return false;
            }
            if now > record.suppress_until {
                self.self_writes.remove(canonical_path);
            }
        }

        if let Some(last) = self.last_emitted.get(canonical_path) {
            if last == new_hash {
                return false;
            }
        }

        self.last_emitted
            .insert(canonical_path.to_path_buf(), new_hash.to_string());
        true
    }

    pub fn remove(&mut self, canonical_path: &Path) {
        self.self_writes.remove(canonical_path);
        self.last_emitted.remove(canonical_path);
    }
}

enum WatchSignal {
    Changed,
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

pub struct NoteWatcherManager {
    entries: Mutex<HashMap<String, WatchEntry>>,
    tracker: Arc<Mutex<SelfWriteTracker>>,
    debounce: Duration,
}

impl Default for NoteWatcherManager {
    fn default() -> Self {
        Self::new(NOTE_WATCH_DEBOUNCE)
    }
}

impl NoteWatcherManager {
    pub fn new(debounce: Duration) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            tracker: Arc::new(Mutex::new(SelfWriteTracker::default())),
            debounce,
        }
    }

    pub fn record_self_write(&self, canonical_path: &Path, hash: &str) {
        self.tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .record_self_write(canonical_path.to_path_buf(), hash.to_string(), Instant::now());
    }

    pub fn watch(
        &self,
        watch_id: String,
        floor_id: String,
        floor_root: &str,
        content_ref: &str,
        sink: Arc<dyn NoteEventSink>,
    ) -> Result<(), NoteError> {
        if watch_id.trim().is_empty() || floor_id.trim().is_empty() {
            return Err(NoteError::InvalidPath(
                "watchId e floorId não podem ser vazios".to_string(),
            ));
        }

        // Stop any existing watcher for the same watch_id first.
        self.unwatch(&watch_id);

        let resolved = resolve_safe_note_path(floor_root, content_ref, true)?;
        let canonical_file = fs::canonicalize(&resolved.path).map_err(|err| {
            NoteError::InvalidPath(format!("falha ao resolver nota: {err}"))
        })?;
        let watch_dir = resolved.path.parent().ok_or_else(|| {
            NoteError::InvalidPath("nota sem diretório pai".to_string())
        })?;
        let target_name = resolved
            .path
            .file_name()
            .ok_or_else(|| NoteError::InvalidPath("nota sem nome de arquivo".to_string()))?
            .to_string_lossy()
            .into_owned();

        if let Ok(initial) = fs::read_to_string(&canonical_file) {
            let initial_hash = compute_content_hash(&initial);
            self.tracker
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .seed_hash(canonical_file.clone(), initial_hash);
        }

        let (tx, rx) = mpsc::channel::<WatchSignal>();
        let event_tx = tx.clone();
        let filter_name = target_name;
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(event) = res else {
                return;
            };
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            let matches_target = event.paths.iter().any(|path| {
                path.file_name().is_some_and(|name| {
                    let candidate = name.to_string_lossy();
                    if cfg!(windows) {
                        candidate.eq_ignore_ascii_case(&filter_name)
                    } else {
                        candidate == filter_name
                    }
                })
            });
            if matches_target {
                let _ = event_tx.send(WatchSignal::Changed);
            }
        })
        .map_err(|err| NoteError::WatcherFailed(format!("falha ao criar watcher: {err}")))?;

        watcher
            .watch(watch_dir, RecursiveMode::NonRecursive)
            .map_err(|err| {
                NoteError::WatcherFailed(format!(
                    "falha ao observar '{}': {err}",
                    watch_dir.display()
                ))
            })?;

        let debounce = self.debounce;
        let tracker = Arc::clone(&self.tracker);
        let thread_watch_id = watch_id.clone();
        let thread_floor_id = floor_id.clone();
        let thread_content_ref = resolved.content_ref.clone();
        let thread_file = canonical_file.clone();

        thread::Builder::new()
            .name(format!("note-watch-{watch_id}"))
            .spawn(move || {
                let mut deadline: Option<Instant> = None;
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
                        Some(WatchSignal::Changed) => {
                            deadline = Some(Instant::now() + debounce);
                        }
                        None => {
                            deadline = None;
                            let Ok(content) = fs::read_to_string(&thread_file) else {
                                continue;
                            };
                            let hash = compute_content_hash(&content);
                            let should_emit = tracker
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .should_emit(&thread_file, &hash, Instant::now());
                            if should_emit {
                                sink.emit_updated(NoteUpdatedEvent {
                                    watch_id: thread_watch_id.clone(),
                                    floor_id: thread_floor_id.clone(),
                                    content_ref: thread_content_ref.clone(),
                                    content,
                                    hash,
                                });
                            }
                        }
                    }
                }
            })
            .map_err(|err| {
                NoteError::WatcherFailed(format!("falha ao iniciar thread do watcher: {err}"))
            })?;

        self.entries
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

impl Drop for NoteWatcherManager {
    fn drop(&mut self) {
        self.unwatch_all();
    }
}

pub struct NotesFloorCleanup {
    manager: Arc<NoteWatcherManager>,
}

impl NotesFloorCleanup {
    pub fn new(manager: Arc<NoteWatcherManager>) -> Self {
        Self { manager }
    }
}

impl FloorResourceCleanup for NotesFloorCleanup {
    fn cleanup_floor(&self, floor_id: &str) -> Result<(), String> {
        let _ = self.manager.unwatch_by_floor(floor_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Condvar;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::notes::{note_create, note_read, note_write};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-notes-{label}-{}-{nanos}",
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
    struct RecordingNoteSink {
        events: Mutex<Vec<NoteUpdatedEvent>>,
        notify: Condvar,
    }

    impl RecordingNoteSink {
        fn wait_for_content(&self, expected: &str, timeout: Duration) -> Option<NoteUpdatedEvent> {
            let deadline = Instant::now() + timeout;
            let mut guard = self.events.lock().unwrap_or_else(|p| p.into_inner());
            loop {
                if let Some(found) = guard.iter().find(|e| e.content == expected).cloned() {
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

        fn count(&self) -> usize {
            self.events.lock().unwrap_or_else(|p| p.into_inner()).len()
        }
    }

    impl NoteEventSink for RecordingNoteSink {
        fn emit_updated(&self, event: NoteUpdatedEvent) {
            self.events
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(event);
            self.notify.notify_all();
        }
    }

    #[test]
    fn creates_reads_writes_atomically_with_spaces_and_accents() {
        let dir = TempDirGuard::new("Área Café");
        let root = dir.path().to_string_lossy().into_owned();

        let created = note_create(&root, "Plano de Ação!", None).expect("create note");
        assert_eq!(created.content_ref, ".maestrinho/notes/plano-de-acao.md");
        assert!(created.content.contains("# Plano de Ação!"));

        let read = note_read(&root, &created.content_ref).expect("read note");
        assert_eq!(read.content, created.content);
        assert_eq!(read.hash, created.hash);

        let updated = note_write(&root, &created.content_ref, "# Atualizado\n", None)
            .expect("write note");
        assert_eq!(updated.content, "# Atualizado\n");

        // No orphan .tmp files left behind.
        let notes_dir = dir.path().join(".maestrinho").join("notes");
        let entries: Vec<String> = fs::read_dir(&notes_dir)
            .expect("read notes dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["plano-de-acao.md"]);

        // Second note with same title gets deduplicated suffix.
        let second = note_create(&root, "Plano de Ação!", None).expect("create second");
        assert_eq!(second.content_ref, ".maestrinho/notes/plano-de-acao-2.md");
    }

    #[test]
    fn rejects_path_traversal_and_ntfs_junction_escape() {
        let project = TempDirGuard::new("junction-proj");
        let external = TempDirGuard::new("junction-ext");
        let root = project.path().to_string_lossy().into_owned();

        assert!(matches!(
            note_read(&root, "../secret.md"),
            Err(NoteError::InvalidPath(_))
        ));
        assert!(matches!(
            note_write(&root, "C:\\Windows\\win.ini", "x", None),
            Err(NoteError::InvalidPath(_))
        ));

        #[cfg(windows)]
        {
            use std::process::Command;

            let junction = project.path().join(".maestrinho");
            let status = Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&junction)
                .arg(external.path())
                .status()
                .expect("invoke mklink /J");
            assert!(status.success());

            let res = note_create(&root, "Escape", Some("bad"));
            let _ = fs::remove_dir(&junction);
            assert!(matches!(res, Err(NoteError::InvalidPath(_))));
            assert_eq!(
                fs::read_dir(external.path()).expect("read external").count(),
                0
            );
        }
    }

    #[test]
    fn self_write_tracker_suppresses_echo_and_detects_real_external_change() {
        let mut tracker = SelfWriteTracker::default();
        let path = PathBuf::from("D:/repo/.maestrinho/notes/a.md");
        let now = Instant::now();
        let h1 = compute_content_hash("v1");
        let h2 = compute_content_hash("v2");

        tracker.record_self_write(path.clone(), h1.clone(), now);
        assert!(!tracker.should_emit(&path, &h1, now + Duration::from_millis(100)));
        assert!(tracker.should_emit(&path, &h2, now + Duration::from_millis(100)));
        // Duplicate burst for h2 is deduplicated.
        assert!(!tracker.should_emit(&path, &h2, now + Duration::from_millis(200)));
    }

    #[test]
    fn notify_watcher_suppresses_self_write_emits_external_edit_and_cleans_up_by_floor() {
        let dir = TempDirGuard::new("notify-live");
        let root = dir.path().to_string_lossy().into_owned();
        let doc = note_create(&root, "Sync", Some("inicial\n")).expect("create note");

        let watcher = Arc::new(NoteWatcherManager::new(Duration::from_millis(120)));
        let sink = Arc::new(RecordingNoteSink::default());

        watcher
            .watch(
                "note-node-1".to_string(),
                "floor-a".to_string(),
                &root,
                &doc.content_ref,
                sink.clone(),
            )
            .expect("start watch");
        assert_eq!(watcher.active_count(), 1);

        // Self-write through note_write must NOT trigger an echo event.
        note_write(&root, &doc.content_ref, "salvo pela UI\n", Some(&watcher))
            .expect("self write");
        thread::sleep(Duration::from_millis(350));
        assert_eq!(sink.count(), 0, "self-write must be suppressed");

        // External disk edit (e.g. from an agent CLI) must emit debounced event.
        fs::write(&doc.absolute_path, "editado pelo agente\n").expect("external write");
        let received = sink
            .wait_for_content("editado pelo agente\n", Duration::from_secs(5))
            .expect("expected external note update event");
        assert_eq!(received.watch_id, "note-node-1");
        assert_eq!(received.floor_id, "floor-a");
        assert_eq!(received.content_ref, doc.content_ref);

        // Floor cleanup releases watcher handle immediately.
        let cleanup = NotesFloorCleanup::new(Arc::clone(&watcher));
        cleanup.cleanup_floor("floor-a").expect("cleanup floor");
        assert_eq!(watcher.active_count(), 0);
    }
}
