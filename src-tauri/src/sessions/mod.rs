use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::contracts::MAESTRINHO_DIR_NAME;

pub const SESSIONS_DIR_NAME: &str = "sessions";
pub const MAX_SCROLLBACK_BYTES: usize = 256 * 1024;
pub const MAX_NODE_ID_LEN: usize = 128;
pub const REDACTED_PLACEHOLDER: &[u8] = b"[REDACTED]";

const SCROLLBACK_EXT: &str = "log";
const REDACTION_PREFIX: &[u8] = b"MAESTRINHO_TOKEN=";
const FLUSH_INTERVAL: Duration = Duration::from_secs(2);
const FLUSH_DIRTY_BYTES_THRESHOLD: usize = 32 * 1024;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum SessionError {
    #[error("caminho inseguro ou inválido: {0}")]
    InvalidPath(String),
    #[error("id de nó inválido: {0}")]
    InvalidNodeId(String),
    #[error("erro de I/O na sessão: {0}")]
    Io(String),
}

/// Validates a node ID used as a session scrollback filename component.
/// Allows only ASCII `[A-Za-z0-9._-]`, non-empty, max 128 chars, rejects `.` and `..`.
pub fn validate_node_id(node_id: &str) -> Result<(), SessionError> {
    if node_id.is_empty() {
        return Err(SessionError::InvalidNodeId("id de nó vazio".to_string()));
    }
    if node_id == "." || node_id == ".." {
        return Err(SessionError::InvalidNodeId(format!(
            "id de nó inválido: '{node_id}'"
        )));
    }
    if node_id.len() > MAX_NODE_ID_LEN {
        return Err(SessionError::InvalidNodeId(format!(
            "id de nó excede o limite de {MAX_NODE_ID_LEN} caracteres"
        )));
    }
    if !node_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    {
        return Err(SessionError::InvalidNodeId(format!(
            "id de nó '{node_id}' contém caracteres não permitidos"
        )));
    }
    Ok(())
}

fn validate_project_root_path(project_root: &str) -> Result<(PathBuf, PathBuf), SessionError> {
    if project_root.trim().is_empty() || project_root.contains('\0') {
        return Err(SessionError::InvalidPath(
            "projectRoot vazio ou contendo byte nulo".to_string(),
        ));
    }

    let root = PathBuf::from(project_root);
    if !root.is_absolute() {
        return Err(SessionError::InvalidPath(format!(
            "projectRoot deve ser um caminho absoluto: {project_root}"
        )));
    }
    for component in root.components() {
        if matches!(component, Component::ParentDir) {
            return Err(SessionError::InvalidPath(format!(
                "path traversal não permitido em projectRoot: {project_root}"
            )));
        }
    }

    let meta = fs::metadata(&root).map_err(|err| {
        SessionError::InvalidPath(format!(
            "não foi possível acessar projectRoot '{project_root}': {err}"
        ))
    })?;
    if !meta.is_dir() {
        return Err(SessionError::InvalidPath(format!(
            "projectRoot não é um diretório: {project_root}"
        )));
    }

    let canonical_root = fs::canonicalize(&root).map_err(|err| {
        SessionError::InvalidPath(format!(
            "falha ao canonicalizar projectRoot '{project_root}': {err}"
        ))
    })?;

    Ok((root, canonical_root))
}

fn ensure_dir_within_root(
    dir: &Path,
    canonical_root: &Path,
    label: &str,
    create: bool,
) -> Result<bool, SessionError> {
    if fs::symlink_metadata(dir).is_ok() {
        let target = fs::canonicalize(dir).map_err(|err| {
            SessionError::InvalidPath(format!("{label} inválido ou inacessível: {err}"))
        })?;
        if !target.starts_with(canonical_root) {
            return Err(SessionError::InvalidPath(format!(
                "{label} aponta para fora de projectRoot"
            )));
        }
        if !target.is_dir() {
            return Err(SessionError::InvalidPath(format!(
                "{label} existe, mas não é um diretório"
            )));
        }
        return Ok(true);
    }

    if !create {
        return Ok(false);
    }

    fs::create_dir(dir)
        .map_err(|err| SessionError::Io(format!("falha ao criar {label}: {err}")))?;

    let target = fs::canonicalize(dir).map_err(|err| {
        SessionError::InvalidPath(format!("falha ao validar {label} após criação: {err}"))
    })?;
    if !target.starts_with(canonical_root) {
        return Err(SessionError::InvalidPath(format!(
            "{label} aponta para fora de projectRoot"
        )));
    }
    if !target.is_dir() {
        return Err(SessionError::InvalidPath(format!(
            "{label} não é um diretório"
        )));
    }

    Ok(true)
}

fn resolve_sessions_dir(
    project_root: &str,
    create: bool,
) -> Result<(PathBuf, Option<PathBuf>), SessionError> {
    let (root, canonical_root) = validate_project_root_path(project_root)?;
    let maestrinho_dir = root.join(MAESTRINHO_DIR_NAME);
    if !ensure_dir_within_root(&maestrinho_dir, &canonical_root, ".maestrinho", create)? {
        return Ok((canonical_root, None));
    }

    let sessions_dir = maestrinho_dir.join(SESSIONS_DIR_NAME);
    if !ensure_dir_within_root(
        &sessions_dir,
        &canonical_root,
        ".maestrinho/sessions",
        create,
    )? {
        return Ok((canonical_root, None));
    }

    Ok((canonical_root, Some(sessions_dir)))
}

fn ensure_file_within_root(
    file_path: &Path,
    canonical_root: &Path,
    label: &str,
) -> Result<bool, SessionError> {
    if fs::symlink_metadata(file_path).is_err() {
        return Ok(false);
    }

    let target = fs::canonicalize(file_path).map_err(|err| {
        SessionError::InvalidPath(format!("{label} inválido ou inacessível: {err}"))
    })?;
    if !target.starts_with(canonical_root) {
        return Err(SessionError::InvalidPath(format!(
            "{label} aponta para fora de projectRoot"
        )));
    }
    if !target.is_file() {
        return Err(SessionError::InvalidPath(format!(
            "{label} existe, mas não é um arquivo regular"
        )));
    }
    Ok(true)
}

fn session_file_name(node_id: &str) -> String {
    format!("{node_id}.{SCROLLBACK_EXT}")
}

fn canonical_root_key(canonical_root: &Path) -> String {
    let raw = canonical_root.to_string_lossy();
    if cfg!(windows) {
        raw.to_ascii_lowercase()
    } else {
        raw.into_owned()
    }
}

/// Drops bytes from the front of `bytes` so the result is at most `max_bytes`
/// and always begins on a valid UTF-8 character boundary.
pub fn truncate_utf8_front(bytes: &[u8], max_bytes: usize) -> &[u8] {
    if bytes.len() <= max_bytes {
        return bytes;
    }
    let mut start = bytes.len() - max_bytes;
    while start < bytes.len() && (bytes[start] & 0xC0) == 0x80 {
        start += 1;
    }
    &bytes[start..]
}

fn truncate_vec_utf8_front(buf: &mut Vec<u8>, max_bytes: usize) {
    if buf.len() <= max_bytes {
        return;
    }
    let mut start = buf.len() - max_bytes;
    while start < buf.len() && (buf[start] & 0xC0) == 0x80 {
        start += 1;
    }
    buf.drain(..start);
}

fn is_token_delimiter(b: u8) -> bool {
    b < 0x20
        || b == b' '
        || b == b'\t'
        || b == b'\r'
        || b == b'\n'
        || b == b'"'
        || b == b'\''
        || b == b';'
        || b == b'&'
        || b == b'|'
        || b == b')'
        || b == b','
        || b == 0x1b
}

fn matches_prefix_ci(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.len() >= needle.len() && haystack[..needle.len()].eq_ignore_ascii_case(needle)
}

fn is_strict_prefix_ci(tail: &[u8], needle: &[u8]) -> bool {
    !tail.is_empty() && tail.len() < needle.len() && needle[..tail.len()].eq_ignore_ascii_case(tail)
}

/// Streaming byte redactor that masks registered secret values (exact match) and
/// generic `MAESTRINHO_TOKEN=<value>` assignments (ASCII case-insensitive prefix),
/// even when split across arbitrary chunk boundaries.
pub struct StreamingRedactor {
    secrets: Vec<Vec<u8>>,
    start_bytes: [bool; 256],
    pending: Vec<u8>,
    in_generic_token: bool,
}

impl StreamingRedactor {
    pub fn new(raw_secrets: impl IntoIterator<Item = String>) -> Self {
        let mut secrets: Vec<Vec<u8>> = raw_secrets
            .into_iter()
            .filter(|s| !s.is_empty())
            .map(|s| s.into_bytes())
            .collect();
        // Sort longest first and deduplicate so longer secrets mask completely before prefixes.
        secrets.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        secrets.dedup();

        let mut start_bytes = [false; 256];
        start_bytes[b'M' as usize] = true;
        start_bytes[b'm' as usize] = true;
        for secret in &secrets {
            if let Some(&first) = secret.first() {
                start_bytes[first as usize] = true;
            }
        }

        Self {
            secrets,
            start_bytes,
            pending: Vec::new(),
            in_generic_token: false,
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<u8> {
        self.process(chunk, false)
    }

    pub fn finish(&mut self) -> Vec<u8> {
        self.process(&[], true)
    }

    fn process(&mut self, chunk: &[u8], flush: bool) -> Vec<u8> {
        if chunk.is_empty() && self.pending.is_empty() {
            if flush {
                self.in_generic_token = false;
            }
            return Vec::new();
        }

        let buf = if self.pending.is_empty() {
            chunk.to_vec()
        } else {
            let mut combined = std::mem::take(&mut self.pending);
            combined.extend_from_slice(chunk);
            combined
        };

        let mut out = Vec::with_capacity(buf.len());
        let mut pos = 0;

        while pos < buf.len() {
            if self.in_generic_token {
                if is_token_delimiter(buf[pos]) {
                    self.in_generic_token = false;
                } else {
                    pos += 1;
                    continue;
                }
            }

            if !self.start_bytes[buf[pos] as usize] {
                let run_start = pos;
                pos += 1;
                while pos < buf.len() && !self.start_bytes[buf[pos] as usize] {
                    pos += 1;
                }
                out.extend_from_slice(&buf[run_start..pos]);
                continue;
            }

            let rem = &buf[pos..];

            if matches_prefix_ci(rem, REDACTION_PREFIX) {
                out.extend_from_slice(&rem[..REDACTION_PREFIX.len()]);
                out.extend_from_slice(REDACTED_PLACEHOLDER);
                pos += REDACTION_PREFIX.len();
                self.in_generic_token = true;
                continue;
            }

            if let Some(secret) = self.secrets.iter().find(|s| rem.starts_with(s.as_slice())) {
                out.extend_from_slice(REDACTED_PLACEHOLDER);
                pos += secret.len();
                continue;
            }

            if !flush {
                let could_match_prefix = is_strict_prefix_ci(rem, REDACTION_PREFIX)
                    || self
                        .secrets
                        .iter()
                        .any(|s| rem.len() < s.len() && s.starts_with(rem));
                if could_match_prefix {
                    self.pending.extend_from_slice(rem);
                    break;
                }
            }

            out.push(buf[pos]);
            pos += 1;
        }

        if flush {
            self.in_generic_token = false;
        }

        out
    }
}

fn create_unique_temp_path(dir: &Path, node_id: &str) -> PathBuf {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    dir.join(format!(".{node_id}.{pid}.{nanos}.{seq}.tmp"))
}

fn atomic_write_scrollback(
    project_root: &str,
    node_id: &str,
    data: &[u8],
) -> Result<(), SessionError> {
    validate_node_id(node_id)?;
    let (canonical_root, sessions_dir_opt) = resolve_sessions_dir(project_root, true)?;
    let sessions_dir = sessions_dir_opt
        .ok_or_else(|| SessionError::Io("não foi possível criar .maestrinho/sessions".to_string()))?;
    let target_file = sessions_dir.join(session_file_name(node_id));
    let _ = ensure_file_within_root(&target_file, &canonical_root, "arquivo de scrollback")?;

    let capped = truncate_utf8_front(data, MAX_SCROLLBACK_BYTES);
    let temp_path = create_unique_temp_path(&sessions_dir, node_id);

    let write_result = (|| -> Result<(), SessionError> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|err| {
                SessionError::Io(format!("falha ao criar arquivo temporário: {err}"))
            })?;
        file.write_all(capped)
            .map_err(|err| SessionError::Io(format!("falha ao gravar scrollback: {err}")))?;
        file.flush()
            .map_err(|err| SessionError::Io(format!("falha ao dar flush no scrollback: {err}")))?;
        file.sync_all()
            .map_err(|err| SessionError::Io(format!("falha ao sincronizar scrollback: {err}")))?;
        drop(file);

        fs::rename(&temp_path, &target_file)
            .map_err(|err| SessionError::Io(format!("falha ao mover scrollback: {err}")))?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }

    write_result
}

fn read_scrollback_bytes_from_disk(
    project_root: &str,
    node_id: &str,
) -> Result<Option<Vec<u8>>, SessionError> {
    validate_node_id(node_id)?;
    let (canonical_root, sessions_dir_opt) = resolve_sessions_dir(project_root, false)?;
    let Some(sessions_dir) = sessions_dir_opt else {
        return Ok(None);
    };
    let target_file = sessions_dir.join(session_file_name(node_id));
    if !ensure_file_within_root(&target_file, &canonical_root, "arquivo de scrollback")? {
        return Ok(None);
    }
    let bytes = fs::read(&target_file)
        .map_err(|err| SessionError::Io(format!("falha ao ler scrollback: {err}")))?;
    Ok(Some(truncate_utf8_front(&bytes, MAX_SCROLLBACK_BYTES).to_vec()))
}

pub fn session_read_scrollback(
    project_root: &str,
    node_id: &str,
) -> Result<Option<String>, SessionError> {
    let maybe_bytes = read_scrollback_bytes_from_disk(project_root, node_id)?;
    Ok(maybe_bytes.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
}

pub fn session_clear_scrollback(project_root: &str, node_id: &str) -> Result<(), SessionError> {
    validate_node_id(node_id)?;
    let (canonical_root, sessions_dir_opt) = resolve_sessions_dir(project_root, false)?;
    let Some(sessions_dir) = sessions_dir_opt else {
        return Ok(());
    };
    let target_file = sessions_dir.join(session_file_name(node_id));
    if !ensure_file_within_root(&target_file, &canonical_root, "arquivo de scrollback")? {
        return Ok(());
    }
    fs::remove_file(&target_file)
        .map_err(|err| SessionError::Io(format!("falha ao remover scrollback: {err}")))?;
    Ok(())
}

pub fn session_cleanup_orphans(
    project_root: &str,
    active_node_ids: &[String],
) -> Result<usize, SessionError> {
    let (canonical_root, sessions_dir_opt) = resolve_sessions_dir(project_root, false)?;
    let Some(sessions_dir) = sessions_dir_opt else {
        return Ok(0);
    };

    let mut active_set = HashSet::with_capacity(active_node_ids.len());
    for id in active_node_ids {
        if validate_node_id(id).is_ok() {
            active_set.insert(id.as_str());
        }
    }

    let entries = fs::read_dir(&sessions_dir)
        .map_err(|err| SessionError::Io(format!("falha ao listar sessões: {err}")))?;

    let mut removed = 0usize;
    for entry_res in entries {
        let entry = match entry_res {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let path = entry.path();
        let file_type = match fs::symlink_metadata(&path).map(|m| m.file_type()) {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        // Never follow symlinks/junctions or delete directories during orphan cleanup.
        if !file_type.is_file() {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some(SCROLLBACK_EXT) {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if active_set.contains(stem) {
            continue;
        }
        // Extra defense: confirm canonical target stays inside canonical_root before removal.
        if let Ok(target) = fs::canonicalize(&path) {
            if !target.starts_with(&canonical_root) {
                continue;
            }
        } else {
            continue;
        }
        if fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }

    Ok(removed)
}

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
struct NodeBufferKey {
    root_key: String,
    node_id: String,
}

struct NodeBuffer {
    project_root: String,
    node_id: String,
    bytes: Vec<u8>,
    dirty: bool,
    dirty_bytes: usize,
    ref_count: usize,
    generation: u64,
}

struct ActiveSession {
    key: NodeBufferKey,
    _floor_id: String,
    redactor: StreamingRedactor,
}

struct ManagerInner {
    sessions: HashMap<String, ActiveSession>,
    buffers: HashMap<NodeBufferKey, NodeBuffer>,
    stopped: bool,
}

struct FlushJob {
    project_root: String,
    node_id: String,
    bytes: Vec<u8>,
    key: NodeBufferKey,
    generation: u64,
}

/// Manages in-memory scrollback ring buffers per active PTY session, performs streaming
/// secret redaction without blocking the PTY reader thread on disk I/O, and flushes
/// dirty buffers periodically and on session exit / application shutdown.
pub struct SessionScrollbackManager {
    inner: Arc<Mutex<ManagerInner>>,
    io_lock: Arc<Mutex<()>>,
    notify: Arc<Condvar>,
    flusher: Mutex<Option<JoinHandle<()>>>,
}

impl Default for SessionScrollbackManager {
    fn default() -> Self {
        Self::new(true)
    }
}

impl SessionScrollbackManager {
    pub fn new(start_background_flusher: bool) -> Self {
        let inner = Arc::new(Mutex::new(ManagerInner {
            sessions: HashMap::new(),
            buffers: HashMap::new(),
            stopped: false,
        }));
        let io_lock = Arc::new(Mutex::new(()));
        let notify = Arc::new(Condvar::new());
        let handle = if start_background_flusher {
            let thread_inner = Arc::clone(&inner);
            let thread_io_lock = Arc::clone(&io_lock);
            let thread_notify = Arc::clone(&notify);
            thread::Builder::new()
                .name("session-scrollback-flusher".to_string())
                .spawn(move || {
                    loop {
                        let jobs = {
                            let guard = thread_inner
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            let guard = if !has_dirty_buffers(&guard) && !guard.stopped {
                                let (g, _) = thread_notify
                                    .wait_timeout(guard, FLUSH_INTERVAL)
                                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                                g
                            } else if has_dirty_buffers(&guard)
                                && !guard.stopped
                                && !has_urgent_dirty_buffers(&guard)
                            {
                                let (g, _) = thread_notify
                                    .wait_timeout(guard, FLUSH_INTERVAL)
                                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                                g
                            } else {
                                guard
                            };

                            let jobs = collect_dirty_jobs(&guard);
                            let stopped = guard.stopped;
                            drop(guard);
                            if stopped && jobs.is_empty() {
                                break;
                            }
                            jobs
                        };

                        if !jobs.is_empty() {
                            write_and_ack_jobs(&thread_inner, &thread_io_lock, jobs);
                        }
                    }
                })
                .ok()
        } else {
            None
        };

        Self {
            inner,
            io_lock,
            notify,
            flusher: Mutex::new(handle),
        }
    }

    pub fn register_session(
        &self,
        session_id: &str,
        project_root: &str,
        floor_id: &str,
        node_id: &str,
        secrets: Vec<String>,
    ) -> Result<(), SessionError> {
        validate_node_id(node_id)?;
        let (_, canonical_root) = validate_project_root_path(project_root)?;
        let _ = resolve_sessions_dir(project_root, false)?;
        let key = NodeBufferKey {
            root_key: canonical_root_key(&canonical_root),
            node_id: node_id.to_string(),
        };

        // Preload existing scrollback outside the mutex (safe on spawn thread, never on PTY reader).
        let needs_preload = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            !guard.buffers.contains_key(&key)
        };
        let preloaded = if needs_preload {
            read_scrollback_bytes_from_disk(project_root, node_id)
                .ok()
                .flatten()
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Some(previous) = guard.sessions.remove(session_id) {
            decrement_buffer_ref(&mut guard.buffers, &previous.key);
        }

        let buffer = guard.buffers.entry(key.clone()).or_insert_with(|| NodeBuffer {
            project_root: project_root.to_string(),
            node_id: node_id.to_string(),
            bytes: preloaded,
            dirty: false,
            dirty_bytes: 0,
            ref_count: 0,
            generation: 0,
        });
        buffer.ref_count += 1;

        guard.sessions.insert(
            session_id.to_string(),
            ActiveSession {
                key,
                _floor_id: floor_id.to_string(),
                redactor: StreamingRedactor::new(secrets),
            },
        );
        Ok(())
    }

    /// Hot path invoked from the PTY reader thread. Performs zero filesystem I/O.
    pub fn record_output(&self, session_id: &str, raw_bytes: &[u8]) {
        if raw_bytes.is_empty() {
            return;
        }
        let mut should_notify = false;
        {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let (key, sanitized) = {
                let Some(session) = guard.sessions.get_mut(session_id) else {
                    return;
                };
                let sanitized = session.redactor.push(raw_bytes);
                if sanitized.is_empty() {
                    return;
                }
                (session.key.clone(), sanitized)
            };
            if let Some(buffer) = guard.buffers.get_mut(&key) {
                let added = sanitized.len();
                buffer.bytes.extend_from_slice(&sanitized);
                truncate_vec_utf8_front(&mut buffer.bytes, MAX_SCROLLBACK_BYTES);
                buffer.dirty = true;
                buffer.dirty_bytes = buffer.dirty_bytes.saturating_add(added);
                buffer.generation = buffer.generation.wrapping_add(1);
                if buffer.dirty_bytes >= FLUSH_DIRTY_BYTES_THRESHOLD {
                    should_notify = true;
                }
            }
        }
        if should_notify {
            self.notify.notify_one();
        }
    }

    pub fn unregister_session(&self, session_id: &str) {
        let flush_job = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(mut session) = guard.sessions.remove(session_id) else {
                return;
            };
            let tail = session.redactor.finish();
            let job = if let Some(buffer) = guard.buffers.get_mut(&session.key) {
                if !tail.is_empty() {
                    buffer.bytes.extend_from_slice(&tail);
                    truncate_vec_utf8_front(&mut buffer.bytes, MAX_SCROLLBACK_BYTES);
                    buffer.dirty = true;
                    buffer.dirty_bytes = buffer.dirty_bytes.saturating_add(tail.len());
                    buffer.generation = buffer.generation.wrapping_add(1);
                }
                let job = if buffer.dirty {
                    Some(FlushJob {
                        project_root: buffer.project_root.clone(),
                        node_id: buffer.node_id.clone(),
                        bytes: buffer.bytes.clone(),
                        key: session.key.clone(),
                        generation: buffer.generation,
                    })
                } else {
                    None
                };
                buffer.ref_count = buffer.ref_count.saturating_sub(1);
                job
            } else {
                None
            };
            job
        };

        if let Some(job) = flush_job {
            let key = job.key.clone();
            write_and_ack_jobs(&self.inner, &self.io_lock, vec![job]);
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(buf) = guard.buffers.get(&key) {
                if buf.ref_count == 0 && !buf.dirty {
                    guard.buffers.remove(&key);
                }
            }
        } else {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            // Re-check any zero-ref clean buffer; avoid leaving stale entries around.
            guard
                .buffers
                .retain(|_, buf| buf.ref_count > 0 || buf.dirty);
        }
    }

    pub fn read_node(&self, project_root: &str, node_id: &str) -> Result<Option<String>, SessionError> {
        validate_node_id(node_id)?;
        let (_, canonical_root) = validate_project_root_path(project_root)?;
        let _ = resolve_sessions_dir(project_root, false)?;
        let key = NodeBufferKey {
            root_key: canonical_root_key(&canonical_root),
            node_id: node_id.to_string(),
        };

        {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(buffer) = guard.buffers.get(&key) {
                return Ok(if buffer.bytes.is_empty() {
                    None
                } else {
                    Some(String::from_utf8_lossy(&buffer.bytes).into_owned())
                });
            }
        }

        session_read_scrollback(project_root, node_id)
    }

    pub fn clear_node(&self, project_root: &str, node_id: &str) -> Result<(), SessionError> {
        validate_node_id(node_id)?;
        let (_, canonical_root) = validate_project_root_path(project_root)?;
        let _ = resolve_sessions_dir(project_root, false)?;
        let key = NodeBufferKey {
            root_key: canonical_root_key(&canonical_root),
            node_id: node_id.to_string(),
        };

        // Serialize disk deletion with background flushes (strict lock order: io_lock -> inner).
        let _io_guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(buffer) = guard.buffers.get_mut(&key) {
                buffer.bytes.clear();
                buffer.dirty = false;
                buffer.dirty_bytes = 0;
                buffer.generation = buffer.generation.wrapping_add(1);
                if buffer.ref_count == 0 {
                    guard.buffers.remove(&key);
                }
            }
        }

        session_clear_scrollback(project_root, node_id)
    }

    pub fn flush_all(&self) {
        let jobs = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            collect_dirty_jobs(&guard)
        };
        if !jobs.is_empty() {
            write_and_ack_jobs(&self.inner, &self.io_lock, jobs);
        }
    }

    pub fn stop(&self) {
        {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            // Finish all remaining session redactors on graceful shutdown so buffers are complete.
            let session_ids: Vec<String> = guard.sessions.keys().cloned().collect();
            for session_id in session_ids {
                if let Some(mut session) = guard.sessions.remove(&session_id) {
                    let tail = session.redactor.finish();
                    if let Some(buffer) = guard.buffers.get_mut(&session.key) {
                        if !tail.is_empty() {
                            buffer.bytes.extend_from_slice(&tail);
                            truncate_vec_utf8_front(&mut buffer.bytes, MAX_SCROLLBACK_BYTES);
                            buffer.dirty = true;
                            buffer.dirty_bytes = buffer.dirty_bytes.saturating_add(tail.len());
                            buffer.generation = buffer.generation.wrapping_add(1);
                        }
                        buffer.ref_count = buffer.ref_count.saturating_sub(1);
                    }
                }
            }
            guard.stopped = true;
        }
        self.notify.notify_all();
        let handle = self
            .flusher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(h) = handle {
            let _ = h.join();
        }
        self.flush_all();
    }
}

impl Drop for SessionScrollbackManager {
    fn drop(&mut self) {
        self.stop();
    }
}

fn decrement_buffer_ref(buffers: &mut HashMap<NodeBufferKey, NodeBuffer>, key: &NodeBufferKey) {
    if let Some(buf) = buffers.get_mut(key) {
        buf.ref_count = buf.ref_count.saturating_sub(1);
        if buf.ref_count == 0 && !buf.dirty {
            buffers.remove(key);
        }
    }
}

fn has_dirty_buffers(inner: &ManagerInner) -> bool {
    inner.buffers.values().any(|b| b.dirty)
}

fn has_urgent_dirty_buffers(inner: &ManagerInner) -> bool {
    inner
        .buffers
        .values()
        .any(|b| b.dirty && b.dirty_bytes >= FLUSH_DIRTY_BYTES_THRESHOLD)
}

fn collect_dirty_jobs(inner: &ManagerInner) -> Vec<FlushJob> {
    inner
        .buffers
        .iter()
        .filter(|(_, buf)| buf.dirty)
        .map(|(key, buf)| FlushJob {
            project_root: buf.project_root.clone(),
            node_id: buf.node_id.clone(),
            bytes: buf.bytes.clone(),
            key: key.clone(),
            generation: buf.generation,
        })
        .collect()
}

fn write_and_ack_jobs(
    inner: &Arc<Mutex<ManagerInner>>,
    io_lock: &Arc<Mutex<()>>,
    jobs: Vec<FlushJob>,
) {
    // Hold io_lock while revalidating generation and writing/acking (strict lock order: io_lock -> inner).
    let _io_guard = io_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    for job in jobs {
        let should_write = {
            let guard = inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            matches!(
                guard.buffers.get(&job.key),
                Some(buf) if buf.generation == job.generation && buf.dirty
            )
        };
        if !should_write {
            continue;
        }

        if atomic_write_scrollback(&job.project_root, &job.node_id, &job.bytes).is_ok() {
            let mut guard = inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(buf) = guard.buffers.get_mut(&job.key) {
                if buf.generation == job.generation {
                    buf.dirty = false;
                    buf.dirty_bytes = 0;
                    if buf.ref_count == 0 {
                        guard.buffers.remove(&job.key);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-sessions-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn validates_node_id_and_serializes_session_error() {
        for valid in ["node-1", "agent_A.2", "abc123", "a"] {
            assert!(validate_node_id(valid).is_ok(), "expected valid: {valid}");
        }
        let too_long = "a".repeat(MAX_NODE_ID_LEN + 1);
        for invalid in [
            "",
            ".",
            "..",
            "../escape",
            "a/b",
            "a\\b",
            "node\0id",
            "node id",
            "node:1",
            too_long.as_str(),
        ] {
            assert!(
                matches!(validate_node_id(invalid), Err(SessionError::InvalidNodeId(_))),
                "expected InvalidNodeId for {invalid:?}"
            );
        }

        let json = serde_json::to_value(SessionError::InvalidNodeId("bad".to_string()))
            .expect("serialize SessionError");
        assert_eq!(json["code"], "invalidNodeId");
        assert_eq!(json["message"], "bad");
    }

    #[test]
    fn truncate_utf8_front_preserves_multibyte_accent_and_emoji_boundaries() {
        let text = "Olá café 🚀🔥 fim do histórico!";
        let raw = text.as_bytes();
        // Cut inside every possible byte offset and ensure result is always valid UTF-8.
        for max in 0..=raw.len() {
            let truncated = truncate_utf8_front(raw, max);
            assert!(truncated.len() <= max);
            assert!(
                std::str::from_utf8(truncated).is_ok(),
                "invalid UTF-8 at max={max}: {truncated:?}"
            );
        }

        // Above MAX_SCROLLBACK_BYTES with 4-byte emoji repeating.
        let emoji = "🚀";
        let big = emoji.repeat((MAX_SCROLLBACK_BYTES / emoji.len()) + 50);
        let capped = truncate_utf8_front(big.as_bytes(), MAX_SCROLLBACK_BYTES);
        assert!(capped.len() <= MAX_SCROLLBACK_BYTES);
        let decoded = std::str::from_utf8(capped).expect("valid utf8 after large truncation");
        assert!(decoded.starts_with('🚀'));
        assert!(decoded.ends_with('🚀'));
    }

    #[test]
    fn streaming_redactor_masks_exact_and_generic_tokens_across_chunk_splits() {
        let secret = "9f8e7d6c5b4a39281706f5e4d3c2b1a0";
        let sample = format!(
            "antes {secret} meio\r\nMAESTRINHO_TOKEN=other_secret_12345 fim\r\nmaestrinho_token=lower_val;ok\r\n"
        );

        // Feed byte-by-byte to guarantee arbitrary chunk split safety.
        let mut redactor = StreamingRedactor::new(vec![secret.to_string()]);
        let mut collected = Vec::new();
        for b in sample.as_bytes() {
            collected.extend_from_slice(&redactor.push(std::slice::from_ref(b)));
        }
        collected.extend_from_slice(&redactor.finish());
        let output = String::from_utf8(collected).expect("utf8");

        assert!(!output.contains(secret), "secret leaked: {output}");
        assert!(
            !output.contains("other_secret_12345"),
            "generic token leaked: {output}"
        );
        assert!(
            !output.contains("lower_val"),
            "lowercase generic token leaked: {output}"
        );
        assert!(output.contains("antes [REDACTED] meio"));
        assert!(output.contains("MAESTRINHO_TOKEN=[REDACTED] fim"));
        assert!(output.contains("maestrinho_token=[REDACTED];ok"));
    }

    #[test]
    fn scrollback_manager_persists_redacts_truncates_and_clears_safely() {
        let root = make_temp_dir("Área Café");
        let root_str = root.to_string_lossy().into_owned();
        let manager = SessionScrollbackManager::new(false);
        let secret = "tok_super_secret_abcdef0123456789";

        manager
            .register_session(
                "sess-1",
                &root_str,
                "floor-ground",
                "node-1",
                vec![secret.to_string()],
            )
            .expect("register session");

        // Split secret across two chunks.
        let half = secret.len() / 2;
        manager.record_output("sess-1", b"hello ");
        manager.record_output("sess-1", &secret.as_bytes()[..half]);
        manager.record_output("sess-1", &secret.as_bytes()[half..]);
        manager.record_output("sess-1", b" world\r\n");
        manager.record_output("sess-1", b"MAESTRINHO_");
        manager.record_output("sess-1", b"TOKEN=dyn99999\r\n");
        manager.unregister_session("sess-1");

        let persisted = session_read_scrollback(&root_str, "node-1")
            .expect("read scrollback")
            .expect("scrollback exists");
        assert!(!persisted.contains(secret));
        assert!(!persisted.contains("dyn99999"));
        assert!(persisted.contains("hello [REDACTED] world\r\n"));
        assert!(persisted.contains("MAESTRINHO_TOKEN=[REDACTED]\r\n"));

        // Second session appends and truncates cleanly on UTF-8 boundary above 256 KiB.
        manager
            .register_session("sess-2", &root_str, "floor-ground", "node-1", vec![])
            .expect("register session 2");
        let large_utf8 = "café🚀".repeat(40_000);
        manager.record_output("sess-2", large_utf8.as_bytes());
        manager.unregister_session("sess-2");

        let file_bytes =
            fs::read(root.join(".maestrinho").join("sessions").join("node-1.log"))
                .expect("read raw log");
        assert!(file_bytes.len() <= MAX_SCROLLBACK_BYTES);
        assert!(std::str::from_utf8(&file_bytes).is_ok());

        // Clear removes file and in-memory buffer.
        manager
            .register_session("sess-3", &root_str, "floor-ground", "node-1", vec![])
            .expect("register session 3");
        manager.record_output("sess-3", b"before clear");
        manager.clear_node(&root_str, "node-1").expect("clear node");
        assert!(session_read_scrollback(&root_str, "node-1")
            .expect("read after clear")
            .is_none());
        manager.unregister_session("sess-3");
        assert!(session_read_scrollback(&root_str, "node-1")
            .expect("read after unregister")
            .is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cleanup_orphans_removes_only_inactive_log_files() {
        let root = make_temp_dir("orphans");
        let root_str = root.to_string_lossy().into_owned();
        let sessions_dir = root.join(".maestrinho").join("sessions");
        fs::create_dir_all(&sessions_dir).expect("mkdir sessions");

        fs::write(sessions_dir.join("active-1.log"), b"keep").expect("write active");
        fs::write(sessions_dir.join("orphan-1.log"), b"remove").expect("write orphan 1");
        fs::write(sessions_dir.join("orphan-2.log"), b"remove").expect("write orphan 2");
        fs::write(sessions_dir.join("notes.txt"), b"ignore").expect("write non-log");

        let removed =
            session_cleanup_orphans(&root_str, &["active-1".to_string()]).expect("cleanup");
        assert_eq!(removed, 2);
        assert!(sessions_dir.join("active-1.log").is_file());
        assert!(!sessions_dir.join("orphan-1.log").exists());
        assert!(!sessions_dir.join("orphan-2.log").exists());
        assert!(sessions_dir.join("notes.txt").is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_and_invalid_root() {
        assert!(matches!(
            session_read_scrollback("relative/path", "node-1"),
            Err(SessionError::InvalidPath(_))
        ));
        assert!(matches!(
            session_read_scrollback("C:\\foo\\..\\bar", "node-1"),
            Err(SessionError::InvalidPath(_))
        ));

        let root = make_temp_dir("traversal");
        let root_str = root.to_string_lossy().into_owned();
        assert!(matches!(
            session_read_scrollback(&root_str, "../secret"),
            Err(SessionError::InvalidNodeId(_))
        ));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn blocks_ntfs_junction_escape_in_sessions_dir() {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};

        let root = make_temp_dir("junction-root");
        let outside = make_temp_dir("junction-outside");
        let maestrinho_dir = root.join(".maestrinho");
        fs::create_dir_all(&maestrinho_dir).expect("mkdir .maestrinho");
        let sessions_junction = maestrinho_dir.join("sessions");

        let status = Command::new("cmd.exe")
            .args([
                "/d",
                "/c",
                "mklink",
                "/J",
                &sessions_junction.to_string_lossy(),
                &outside.to_string_lossy(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .expect("create junction");
        assert!(status.success(), "mklink /J failed");

        let root_str = root.to_string_lossy().into_owned();
        assert!(matches!(
            session_read_scrollback(&root_str, "node-1"),
            Err(SessionError::InvalidPath(_))
        ));
        assert!(matches!(
            session_clear_scrollback(&root_str, "node-1"),
            Err(SessionError::InvalidPath(_))
        ));
        assert!(matches!(
            session_cleanup_orphans(&root_str, &[]),
            Err(SessionError::InvalidPath(_))
        ));

        let manager = SessionScrollbackManager::new(false);
        assert!(matches!(
            manager.register_session("s-junc", &root_str, "floor-ground", "node-1", vec![]),
            Err(SessionError::InvalidPath(_))
        ));
        manager.record_output("s-junc", b"must not escape");
        manager.unregister_session("s-junc");
        assert!(!outside.join("node-1.log").exists());

        // Remove junction itself (not target).
        let _ = fs::remove_dir(&sessions_junction);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn stale_flush_job_does_not_resurrect_cleared_scrollback_file() {
        let root = make_temp_dir("clear-race");
        let root_str = root.to_string_lossy().into_owned();
        let manager = SessionScrollbackManager::new(false);
        let log_path = root.join(".maestrinho").join("sessions").join("node-race.log");

        // Case 1: active session (ref_count > 0) — collect flush job, clear_node, then run write_and_ack_jobs.
        manager
            .register_session("sess-race-1", &root_str, "floor-ground", "node-race", vec![])
            .expect("register session 1");
        manager.record_output("sess-race-1", b"old output before clear");

        let stale_jobs = {
            let guard = manager.inner.lock().unwrap_or_else(|p| p.into_inner());
            collect_dirty_jobs(&guard)
        };
        assert_eq!(stale_jobs.len(), 1);

        manager
            .clear_node(&root_str, "node-race")
            .expect("clear node while flush job is queued");
        assert!(!log_path.exists());

        write_and_ack_jobs(&manager.inner, &manager.io_lock, stale_jobs);
        assert!(
            !log_path.exists(),
            "stale flush job must NOT recreate cleared scrollback file"
        );
        assert!(manager
            .read_node(&root_str, "node-race")
            .expect("read node")
            .is_none());

        // Case 2: also ensure post-clear new output is NOT overwritten by a stale job from before clear.
        let stale_jobs_2 = {
            manager.record_output("sess-race-1", b"stale gen");
            let guard = manager.inner.lock().unwrap_or_else(|p| p.into_inner());
            collect_dirty_jobs(&guard)
        };
        manager
            .clear_node(&root_str, "node-race")
            .expect("clear node before new output");
        manager.record_output("sess-race-1", b"fresh gen");
        write_and_ack_jobs(&manager.inner, &manager.io_lock, stale_jobs_2);
        assert!(!log_path.exists(), "stale pre-clear job must be skipped even after new output");

        // Case 3: unregister clears buffer ref_count to 0; clear_node removes entry so stale job sees None.
        let stale_jobs_3 = {
            let guard = manager.inner.lock().unwrap_or_else(|p| p.into_inner());
            collect_dirty_jobs(&guard)
        };
        {
            let mut guard = manager.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.sessions.remove("sess-race-1");
            if let Some(buf) = guard.buffers.get_mut(&stale_jobs_3[0].key) {
                buf.ref_count = 0;
            }
        }
        manager
            .clear_node(&root_str, "node-race")
            .expect("clear node with ref_count == 0");
        write_and_ack_jobs(&manager.inner, &manager.io_lock, stale_jobs_3);
        assert!(!log_path.exists(), "stale job with removed buffer must NOT recreate file");

        let _ = fs::remove_dir_all(&root);
    }
}
