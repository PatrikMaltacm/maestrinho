use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::ipc::{Channel, InvokeResponseBody};

use crate::pty::backend::{
    resolve_spawn_config, validate_pty_size, ExecutionBackend, LocalPtyBackend, PtyControl,
    PtyError, PtySpawnRequest, PtySpawnResponse,
};
use crate::pty::batcher::{encode_exit_frame, run_batcher_loop, BatchConfig, PtyExitEvent};

const READ_BUFFER_BYTES: usize = 8192;
const READER_QUEUE_CAPACITY: usize = 64;
const WRITER_QUEUE_CAPACITY: usize = 256;
const WORKER_JOIN_TIMEOUT: Duration = Duration::from_millis(1000);
const EXIT_STATUS_POLL_TIMEOUT: Duration = Duration::from_millis(300);
const CHILD_EXIT_POLL_INTERVAL: Duration = Duration::from_millis(30);
const CONPTY_EXIT_DRAIN_GRACE: Duration = Duration::from_millis(80);

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Abstract output sink allowing Tauri Channels in production and in-memory sinks in tests.
pub trait PtySink: Send + Sync {
    /// Returns `false` if the downstream consumer has closed.
    fn send_raw(&self, frame: Vec<u8>) -> bool;
}

impl PtySink for Channel<InvokeResponseBody> {
    fn send_raw(&self, frame: Vec<u8>) -> bool {
        self.send(InvokeResponseBody::Raw(frame)).is_ok()
    }
}

struct WorkerTracker {
    remaining: Mutex<usize>,
    done: Condvar,
}

impl WorkerTracker {
    fn new(count: usize) -> Self {
        Self {
            remaining: Mutex::new(count),
            done: Condvar::new(),
        }
    }

    fn finish_one(&self) {
        let mut remaining = self
            .remaining
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *remaining = remaining.saturating_sub(1);
        if *remaining == 0 {
            self.done.notify_all();
        }
    }

    fn wait_timeout(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let mut remaining = self
            .remaining
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        while *remaining > 0 {
            let wait_for = deadline.saturating_duration_since(Instant::now());
            if wait_for.is_zero() {
                break;
            }
            let (guard, timeout_result) = self
                .done
                .wait_timeout(remaining, wait_for)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            remaining = guard;
            if timeout_result.timed_out() {
                break;
            }
        }
    }
}

struct WorkerGuard(Arc<WorkerTracker>);

impl Drop for WorkerGuard {
    fn drop(&mut self) {
        self.0.finish_one();
    }
}

struct PtySession {
    id: String,
    floor_id: String,
    writer_tx: Mutex<Option<SyncSender<Vec<u8>>>>,
    control: Arc<dyn PtyControl>,
    workers: Arc<WorkerTracker>,
    closed: AtomicBool,
}

impl PtySession {
    fn write(&self, data: &[u8]) -> Result<(), PtyError> {
        if data.is_empty() {
            return Ok(());
        }
        if self.closed.load(Ordering::Acquire) {
            return Err(PtyError::Io(format!("sessão PTY encerrada: {}", self.id)));
        }

        // Clone sender briefly without holding the lock across channel send.
        let tx = {
            let guard = self
                .writer_tx
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.clone()
        };

        let sender = tx.ok_or_else(|| {
            PtyError::Io(format!("canal de escrita encerrado para PTY: {}", self.id))
        })?;

        sender.send(data.to_vec()).map_err(|_| {
            PtyError::Io(format!("thread de escrita encerrada para PTY: {}", self.id))
        })
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), PtyError> {
        let size = validate_pty_size(cols, rows)?;
        self.control.resize(size)
    }

    fn shutdown(&self) -> Result<(), PtyError> {
        if self.closed.swap(true, Ordering::AcqRel) {
            return Ok(());
        }

        // Drop writer sender first so writer thread stops cleanly.
        let writer_tx = self
            .writer_tx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        drop(writer_tx);

        // Terminate child process (and Windows process tree) and close ConPTY master.
        let kill_result = self.control.kill();

        // Wait bounded time for reader, writer, and batcher threads to exit cleanly.
        self.workers.wait_timeout(WORKER_JOIN_TIMEOUT);

        kill_result
    }
}

pub type SessionExitCallback = Arc<dyn Fn(&str) + Send + Sync>;
pub type SessionOutputCallback = Arc<dyn Fn(&str, &[u8]) + Send + Sync>;

pub struct PtyManager {
    backend: Arc<dyn ExecutionBackend>,
    batch_config: BatchConfig,
    sessions: Arc<Mutex<HashMap<String, Arc<PtySession>>>>,
    on_session_exit: Arc<Mutex<Option<SessionExitCallback>>>,
    on_session_output: Arc<Mutex<Option<SessionOutputCallback>>>,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self::new(Arc::new(LocalPtyBackend::new()), BatchConfig::default())
    }
}

impl PtyManager {
    pub fn new(backend: Arc<dyn ExecutionBackend>, batch_config: BatchConfig) -> Self {
        Self {
            backend,
            batch_config,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            on_session_exit: Arc::new(Mutex::new(None)),
            on_session_output: Arc::new(Mutex::new(None)),
        }
    }

    pub fn set_on_session_exit(&self, callback: SessionExitCallback) {
        *self
            .on_session_exit
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(callback);
    }

    pub fn set_on_session_output(&self, callback: SessionOutputCallback) {
        *self
            .on_session_output
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(callback);
    }

    fn emit_session_exit(&self, session_id: &str) {
        let cb = self
            .on_session_exit
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(callback) = cb {
            callback(session_id);
        }
    }

    pub fn spawn(
        &self,
        req: PtySpawnRequest,
        sink: Arc<dyn PtySink>,
    ) -> Result<PtySpawnResponse, PtyError> {
        if req.floor_id.trim().is_empty() || req.floor_id.contains('\0') {
            return Err(PtyError::InvalidSessionId(
                "floorId vazio ou contendo byte nulo".to_string(),
            ));
        }

        let session_id = match req.id.as_deref() {
            None => generate_session_id(),
            Some(id) => {
                if id.trim().is_empty() || id.contains('\0') {
                    return Err(PtyError::InvalidSessionId(
                        "id de sessão vazio ou contendo byte nulo".to_string(),
                    ));
                }
                id.to_string()
            }
        };

        // Fail fast on duplicate IDs before spawning an OS process.
        {
            let sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if sessions.contains_key(&session_id) {
                return Err(PtyError::AlreadyExists(session_id));
            }
        }

        let resolved = resolve_spawn_config(&req)?;
        let spawned = self.backend.spawn(&resolved)?;
        let pid = spawned.control.pid();
        let control: Arc<dyn PtyControl> = Arc::from(spawned.control);

        let (writer_tx, writer_rx) = mpsc::sync_channel::<Vec<u8>>(WRITER_QUEUE_CAPACITY);
        let (batch_tx, batch_rx) = mpsc::sync_channel::<Vec<u8>>(READER_QUEUE_CAPACITY);
        let workers = Arc::new(WorkerTracker::new(4));

        let session = Arc::new(PtySession {
            id: session_id.clone(),
            floor_id: req.floor_id.clone(),
            writer_tx: Mutex::new(Some(writer_tx)),
            control: Arc::clone(&control),
            workers: Arc::clone(&workers),
            closed: AtomicBool::new(false),
        });

        // Insert into registry before starting threads; handle rare race cleanly.
        {
            let mut sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if sessions.contains_key(&session_id) {
                drop(sessions);
                let _ = session.shutdown();
                return Err(PtyError::AlreadyExists(session_id));
            }
            sessions.insert(session_id.clone(), Arc::clone(&session));
        }

        // 1. Dedicated writer thread (never shares lock with reader).
        let writer_tracker = Arc::clone(&workers);
        let mut writer = spawned.writer;
        if let Err(err) = thread::Builder::new()
            .name(format!("pty-writer-{session_id}"))
            .spawn(move || {
                let _guard = WorkerGuard(writer_tracker);
                while let Ok(chunk) = writer_rx.recv() {
                    if writer.write_all(&chunk).is_err() {
                        break;
                    }
                    let _ = writer.flush();
                }
            })
        {
            self.remove_if_same(&session_id, &session);
            let _ = session.shutdown();
            return Err(PtyError::SpawnFailed(format!(
                "falha ao iniciar thread de escrita: {err}"
            )));
        }

        // 2. Dedicated reader thread (blocking read holds zero locks).
        let reader_tracker = Arc::clone(&workers);
        let reader_on_output = Arc::clone(&self.on_session_output);
        let reader_session_id = session_id.clone();
        let mut reader = spawned.reader;
        if let Err(err) = thread::Builder::new()
            .name(format!("pty-reader-{session_id}"))
            .spawn(move || {
                let _guard = WorkerGuard(reader_tracker);
                let mut buf = [0u8; READ_BUFFER_BYTES];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let cb = reader_on_output
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .clone();
                            if let Some(callback) = cb {
                                callback(&reader_session_id, &buf[..n]);
                            }
                            if batch_tx.send(buf[..n].to_vec()).is_err() {
                                break;
                            }
                        }
                        Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            })
        {
            self.remove_if_same(&session_id, &session);
            let _ = session.shutdown();
            return Err(PtyError::SpawnFailed(format!(
                "falha ao iniciar thread de leitura: {err}"
            )));
        }

        // 3. Dedicated micro-batcher thread delivering raw binary frames over Channel.
        let batcher_tracker = Arc::clone(&workers);
        let batch_config = self.batch_config;
        let weak_sessions = Arc::downgrade(&self.sessions);
        let session_weak = Arc::downgrade(&session);
        let batcher_control = Arc::clone(&control);
        let batcher_session_id = session_id.clone();
        let batcher_on_exit = Arc::clone(&self.on_session_exit);
        if let Err(err) = thread::Builder::new()
            .name(format!("pty-batcher-{session_id}"))
            .spawn(move || {
                let _guard = WorkerGuard(batcher_tracker);
                let mut sink_open = true;
                run_batcher_loop(batch_rx, batch_config, |frame| {
                    if !sink.send_raw(frame) {
                        sink_open = false;
                        return false;
                    }
                    true
                });

                if sink_open {
                    let exit_event = poll_exit_event(&*batcher_control, EXIT_STATUS_POLL_TIMEOUT);
                    let _ = sink.send_raw(encode_exit_frame(&exit_event));
                    // Drop writer sender & master handle on natural exit to avoid lingering handles.
                    if let Some(sess) = session_weak.upgrade() {
                        sess.closed.store(true, Ordering::Release);
                        let tx = sess
                            .writer_tx
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .take();
                        drop(tx);
                    }
                    batcher_control.close_master();
                    remove_weak_if_same(&weak_sessions, &batcher_session_id, &session_weak);
                }

                // Always revoke bound broker tokens on exit (even if UI sink closed).
                let cb = batcher_on_exit
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone();
                if let Some(callback) = cb {
                    callback(&batcher_session_id);
                }
            })
        {
            self.remove_if_same(&session_id, &session);
            let _ = session.shutdown();
            return Err(PtyError::SpawnFailed(format!(
                "falha ao iniciar thread de micro-batching: {err}"
            )));
        }

        // 4. Exit watcher thread closes ConPTY master after child exit + brief drain grace so
        // reader receives EOF promptly (ConPTY keeps stdout pipe open until master is dropped).
        let waiter_tracker = Arc::clone(&workers);
        let waiter_session = Arc::downgrade(&session);
        let waiter_control = Arc::clone(&control);
        if let Err(err) = thread::Builder::new()
            .name(format!("pty-waiter-{session_id}"))
            .spawn(move || {
                let _guard = WorkerGuard(waiter_tracker);
                loop {
                    let Some(sess) = waiter_session.upgrade() else {
                        return;
                    };
                    if sess.closed.load(Ordering::Acquire) {
                        return;
                    }
                    drop(sess);

                    match waiter_control.try_wait() {
                        Ok(Some(_)) => {
                            thread::sleep(CONPTY_EXIT_DRAIN_GRACE);
                            waiter_control.close_master();
                            return;
                        }
                        Ok(None) => thread::sleep(CHILD_EXIT_POLL_INTERVAL),
                        Err(_) => return,
                    }
                }
            })
        {
            self.remove_if_same(&session_id, &session);
            let _ = session.shutdown();
            return Err(PtyError::SpawnFailed(format!(
                "falha ao iniciar monitor de saída do PTY: {err}"
            )));
        }

        Ok(PtySpawnResponse {
            id: session_id,
            floor_id: req.floor_id,
            backend: self.backend.kind().to_string(),
            pid,
            cols: resolved.size.cols,
            rows: resolved.size.rows,
        })
    }

    pub fn write(&self, session_id: &str, data: &[u8]) -> Result<(), PtyError> {
        let session = self.get_session(session_id)?;
        session.write(data)
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), PtyError> {
        let _ = validate_pty_size(cols, rows)?;
        let session = self.get_session(session_id)?;
        session.resize(cols, rows)
    }

    pub fn kill(&self, session_id: &str) -> Result<(), PtyError> {
        let session = {
            let mut sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            sessions.remove(session_id)
        }
        .ok_or_else(|| PtyError::NotFound(session_id.to_string()))?;

        self.emit_session_exit(session_id);
        session.shutdown()
    }

    /// Terminates all active PTY sessions belonging to a Floor (for Floor teardown in #13).
    pub fn kill_by_floor(&self, floor_id: &str) -> Result<usize, PtyError> {
        let to_kill: Vec<Arc<PtySession>> = {
            let mut sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let ids: Vec<String> = sessions
                .iter()
                .filter(|(_, sess)| sess.floor_id == floor_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| sessions.remove(&id))
                .collect()
        };

        let count = to_kill.len();
        let mut first_err = None;
        for session in to_kill {
            self.emit_session_exit(&session.id);
            if let Err(err) = session.shutdown() {
                if first_err.is_none() {
                    first_err = Some(err);
                }
            }
        }

        if let Some(err) = first_err {
            return Err(err);
        }
        Ok(count)
    }

    /// Terminates all active PTY sessions (invoked on application exit and Drop).
    pub fn kill_all(&self) -> Result<usize, PtyError> {
        let to_kill: Vec<Arc<PtySession>> = {
            let mut sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            sessions.drain().map(|(_, sess)| sess).collect()
        };

        let count = to_kill.len();
        let mut first_err = None;
        for session in to_kill {
            self.emit_session_exit(&session.id);
            if let Err(err) = session.shutdown() {
                if first_err.is_none() {
                    first_err = Some(err);
                }
            }
        }

        if let Some(err) = first_err {
            return Err(err);
        }
        Ok(count)
    }

    pub fn active_count(&self) -> usize {
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len()
    }

    fn get_session(&self, session_id: &str) -> Result<Arc<PtySession>, PtyError> {
        let sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions
            .get(session_id)
            .cloned()
            .ok_or_else(|| PtyError::NotFound(session_id.to_string()))
    }

    fn remove_if_same(&self, session_id: &str, expected: &Arc<PtySession>) {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(current) = sessions.get(session_id) {
            if Arc::ptr_eq(current, expected) {
                sessions.remove(session_id);
            }
        }
    }
}

impl Drop for PtyManager {
    fn drop(&mut self) {
        let _ = self.kill_all();
    }
}

fn remove_weak_if_same(
    weak_sessions: &Weak<Mutex<HashMap<String, Arc<PtySession>>>>,
    session_id: &str,
    expected: &Weak<PtySession>,
) {
    let (Some(sessions_arc), Some(expected_arc)) = (weak_sessions.upgrade(), expected.upgrade())
    else {
        return;
    };
    let mut sessions = sessions_arc
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(current) = sessions.get(session_id) {
        if Arc::ptr_eq(current, &expected_arc) {
            sessions.remove(session_id);
        }
    }
}

fn poll_exit_event(control: &dyn PtyControl, timeout: Duration) -> PtyExitEvent {
    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(Some(status)) = control.try_wait() {
            return PtyExitEvent {
                exit_code: status.exit_code,
                signal: status.signal,
            };
        }
        if Instant::now() >= deadline {
            return PtyExitEvent {
                exit_code: None,
                signal: None,
            };
        }
        thread::sleep(Duration::from_millis(15));
    }
}

fn generate_session_id() -> String {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("pty-{pid}-{nanos}-{seq}")
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    use super::*;
    use crate::pty::batcher::{FRAME_DATA, FRAME_EXIT};

    #[derive(Default)]
    struct RecordingSink {
        state: Mutex<(Vec<u8>, Option<PtyExitEvent>)>,
        done: Condvar,
    }

    impl RecordingSink {
        fn output_lossy(&self) -> String {
            let guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            String::from_utf8_lossy(&guard.0).into_owned()
        }

        fn wait_for_output(&self, needle: &str, timeout: Duration) -> bool {
            let deadline = Instant::now() + timeout;
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            loop {
                if String::from_utf8_lossy(&guard.0).contains(needle) {
                    return true;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return false;
                }
                let (next, _) = self
                    .done
                    .wait_timeout(guard, remaining)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard = next;
            }
        }

        fn wait_for_exit(&self, timeout: Duration) -> Option<PtyExitEvent> {
            let deadline = Instant::now() + timeout;
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            loop {
                if let Some(ref exit) = guard.1 {
                    return Some(exit.clone());
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return None;
                }
                let (next, _) = self
                    .done
                    .wait_timeout(guard, remaining)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard = next;
            }
        }
    }

    impl PtySink for RecordingSink {
        fn send_raw(&self, frame: Vec<u8>) -> bool {
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match frame.first().copied() {
                Some(FRAME_DATA) => {
                    guard.0.extend_from_slice(&frame[1..]);
                }
                Some(FRAME_EXIT) => {
                    if let Ok(event) = serde_json::from_slice::<PtyExitEvent>(&frame[1..]) {
                        guard.1 = Some(event);
                    } else {
                        guard.1 = Some(PtyExitEvent {
                            exit_code: None,
                            signal: None,
                        });
                    }
                }
                _ => {}
            }
            self.done.notify_all();
            true
        }
    }

    struct CleanupGuard<'a> {
        manager: &'a PtyManager,
        dir: Option<PathBuf>,
    }

    impl Drop for CleanupGuard<'_> {
        fn drop(&mut self) {
            let _ = self.manager.kill_all();
            if let Some(ref dir) = self.dir {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }

    fn make_temp_cwd(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-pty-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp cwd");
        dir
    }

    #[test]
    fn validates_resize_cwd_and_structured_error_format() {
        let manager = PtyManager::default();
        let _guard = CleanupGuard {
            manager: &manager,
            dir: None,
        };
        let sink = Arc::new(RecordingSink::default());

        assert!(matches!(
            manager.spawn(
                PtySpawnRequest {
                    id: Some("bad-cwd".to_string()),
                    node_id: None,
                    role_id: None,
                    project_root: None,
                    floor_id: "floor-1".to_string(),
                    command: None,
                    args: Vec::new(),
                    cwd: "Z:\\definitely\\nonexistent\\maestrinho-dir".to_string(),
                    env: BTreeMap::new(),
                    cols: Some(80),
                    rows: Some(24),
                },
                sink.clone(),
            ),
            Err(PtyError::InvalidCwd(_))
        ));

        assert!(matches!(
            manager.resize("missing", 0, 24),
            Err(PtyError::InvalidSize(_))
        ));
        assert!(matches!(
            manager.resize("missing", 80, 0),
            Err(PtyError::InvalidSize(_))
        ));
        assert!(matches!(
            manager.resize("missing", 80, 24),
            Err(PtyError::NotFound(_))
        ));

        let cwd = make_temp_cwd("bad-size");
        let _dir_guard = CleanupGuard {
            manager: &manager,
            dir: Some(cwd.clone()),
        };
        assert!(matches!(
            manager.spawn(
                PtySpawnRequest {
                    id: Some("zero-size".to_string()),
                    node_id: None,
                    role_id: None,
                    project_root: None,
                    floor_id: "floor-1".to_string(),
                    command: None,
                    args: Vec::new(),
                    cwd: cwd.to_string_lossy().into_owned(),
                    env: BTreeMap::new(),
                    cols: Some(0),
                    rows: Some(24),
                },
                sink,
            ),
            Err(PtyError::InvalidSize(_))
        ));

        let json = serde_json::to_value(PtyError::InvalidSize("0x0".to_string()))
            .expect("serialize PtyError");
        assert_eq!(json["code"], "invalidSize");
        assert_eq!(json["message"], "0x0");
    }

    #[cfg(windows)]
    #[test]
    fn windows_pty_lifecycle_write_resize_kill_with_spaces_and_accents() {
        let cwd = make_temp_cwd("Área Café");
        let manager = PtyManager::default();
        let _guard = CleanupGuard {
            manager: &manager,
            dir: Some(cwd.clone()),
        };
        let sink = Arc::new(RecordingSink::default());

        let spawned = manager
            .spawn(
                PtySpawnRequest {
                    id: Some("win-shell".to_string()),
                    node_id: None,
                    role_id: None,
                    project_root: None,
                    floor_id: "floor-ground".to_string(),
                    command: Some("cmd.exe".to_string()),
                    args: Vec::new(),
                    cwd: cwd.to_string_lossy().into_owned(),
                    env: BTreeMap::new(),
                    cols: Some(80),
                    rows: Some(24),
                },
                sink.clone(),
            )
            .expect("spawn cmd.exe in ConPTY");

        assert_eq!(spawned.backend, "local");
        assert_eq!(manager.active_count(), 1);

        // ConPTY may emit a DSR cursor-position query ("\x1b[6n") before flushing output;
        // xterm.js answers this automatically in production.
        if sink.wait_for_output("\x1b[6n", Duration::from_millis(500)) {
            let _ = manager.write(&spawned.id, b"\x1b[1;1R");
        }

        // Resize must succeed without blocking or panicking.
        manager
            .resize(&spawned.id, 100, 30)
            .expect("resize active ConPTY");
        assert!(matches!(
            manager.resize(&spawned.id, 0, 30),
            Err(PtyError::InvalidSize(_))
        ));

        manager
            .write(&spawned.id, b"echo MAESTRINHO_PTY_OK\r\n")
            .expect("write command to PTY");
        assert!(
            sink.wait_for_output("MAESTRINHO_PTY_OK", Duration::from_secs(10)),
            "expected echo marker in PTY output, got: {:?}",
            sink.output_lossy()
        );

        manager
            .write(&spawned.id, b"echo %SYSTEMROOT% %USERPROFILE%\r\n")
            .expect("write env check");
        assert!(
            sink.wait_for_output("Windows", Duration::from_secs(10))
                || sink.output_lossy().to_ascii_lowercase().contains("windows"),
            "expected Windows SYSTEMROOT env preserved, got: {:?}",
            sink.output_lossy()
        );

        manager.kill(&spawned.id).expect("kill active PTY");
        assert_eq!(manager.active_count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn windows_pty_natural_exit_emits_exit_frame_and_cleans_registry() {
        let cwd = make_temp_cwd("natural-exit");
        let manager = PtyManager::default();
        let exited_ids: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let exited_ref = Arc::clone(&exited_ids);
        manager.set_on_session_exit(Arc::new(move |id| {
            exited_ref
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(id.to_string());
        }));
        let _guard = CleanupGuard {
            manager: &manager,
            dir: Some(cwd.clone()),
        };
        let sink = Arc::new(RecordingSink::default());

        let spawned = manager
            .spawn(
                PtySpawnRequest {
                    id: Some("win-oneshot".to_string()),
                    node_id: None,
                    role_id: None,
                    project_root: None,
                    floor_id: "floor-ground".to_string(),
                    command: Some("cmd.exe".to_string()),
                    args: vec!["/C".to_string(), "echo DONE_ONESHOT".to_string()],
                    cwd: cwd.to_string_lossy().into_owned(),
                    env: BTreeMap::new(),
                    cols: Some(80),
                    rows: Some(24),
                },
                sink.clone(),
            )
            .expect("spawn oneshot cmd.exe");

        if sink.wait_for_output("\x1b[6n", Duration::from_millis(500)) {
            let _ = manager.write(&spawned.id, b"\x1b[1;1R");
        }

        assert!(
            sink.wait_for_output("DONE_ONESHOT", Duration::from_secs(10)),
            "expected DONE_ONESHOT output, got: {:?}",
            sink.output_lossy()
        );
        let exit = sink
            .wait_for_exit(Duration::from_secs(10))
            .expect("expected exit frame after natural exit");
        assert_eq!(exit.exit_code, Some(0));

        // Give the batcher thread a moment to drop the finished entry and invoke on_session_exit.
        let deadline = Instant::now() + Duration::from_secs(2);
        while (manager.active_count() > 0
            || !exited_ids
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .contains(&"win-oneshot".to_string()))
            && Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(manager.active_count(), 0);
        assert!(exited_ids
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .contains(&"win-oneshot".to_string()));
    }

    #[cfg(windows)]
    #[test]
    fn kill_by_floor_removes_only_matching_floor_sessions() {
        let cwd = make_temp_cwd("kill-floor");
        let manager = PtyManager::default();
        let _guard = CleanupGuard {
            manager: &manager,
            dir: Some(cwd.clone()),
        };
        let sink = Arc::new(RecordingSink::default());

        for (id, floor) in [("s1", "floor-a"), ("s2", "floor-b")] {
            manager
                .spawn(
                    PtySpawnRequest {
                        id: Some(id.to_string()),
                        node_id: None,
                        role_id: None,
                        project_root: None,
                        floor_id: floor.to_string(),
                        command: Some("cmd.exe".to_string()),
                        args: Vec::new(),
                        cwd: cwd.to_string_lossy().into_owned(),
                        env: BTreeMap::new(),
                        cols: Some(80),
                        rows: Some(24),
                    },
                    sink.clone(),
                )
                .expect("spawn session");
        }

        assert_eq!(manager.active_count(), 2);
        let killed = manager.kill_by_floor("floor-a").expect("kill floor-a");
        assert_eq!(killed, 1);
        assert_eq!(manager.active_count(), 1);
        assert!(matches!(manager.kill("s1"), Err(PtyError::NotFound(_))));
        manager.kill("s2").expect("kill remaining floor-b session");
        assert_eq!(manager.active_count(), 0);
    }
}
