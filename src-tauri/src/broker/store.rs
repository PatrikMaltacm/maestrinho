use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::broker::protocol::{
    AgentNodeStatus, BrokerError, MessageEnvelope, BROKER_STATE_SCHEMA_VERSION,
};
use crate::contracts::MAESTRINHO_DIR_NAME;

pub const MESSAGES_DIR_NAME: &str = "messages";
pub const BROKER_STATE_FILE_NAME: &str = "broker-state.json";
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedBrokerState {
    pub schema_version: u32,
    #[serde(default)]
    pub paused_global: bool,
    #[serde(default)]
    pub paused_floors: BTreeSet<String>,
    #[serde(default)]
    pub paused_cables: BTreeSet<String>,
    #[serde(default)]
    pub messages: Vec<MessageEnvelope>,
}

impl Default for PersistedBrokerState {
    fn default() -> Self {
        Self {
            schema_version: BROKER_STATE_SCHEMA_VERSION,
            paused_global: false,
            paused_floors: BTreeSet::new(),
            paused_cables: BTreeSet::new(),
            messages: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrokerSnapshot {
    pub ipc_addr: Option<String>,
    pub paused_global: bool,
    pub paused_floors: Vec<String>,
    pub paused_cables: Vec<String>,
    pub messages: Vec<MessageEnvelope>,
    pub node_statuses: BTreeMap<String, AgentNodeStatus>,
    pub active_nodes: Vec<String>,
}

#[derive(Debug, Default)]
pub struct SlidingRateLimiter {
    buckets: HashMap<(String, String), VecDeque<Instant>>,
}

impl SlidingRateLimiter {
    pub fn check_and_record(
        &mut self,
        from: &str,
        cable_id: &str,
        now: Instant,
        max_per_minute: usize,
    ) -> Result<(), BrokerError> {
        let key = (from.to_string(), cable_id.to_string());
        let queue = self.buckets.entry(key).or_default();
        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= RATE_LIMIT_WINDOW {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= max_per_minute {
            return Err(BrokerError::RateLimited(format!(
                "nó '{from}' excedeu {max_per_minute} msg/min no cabo '{cable_id}'"
            )));
        }
        queue.push_back(now);
        Ok(())
    }
}

pub fn utc_now_rfc3339() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = duration.as_secs();
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Validates every existing prefix component against symlinks and Windows NTFS junctions.
pub fn resolve_safe_message_path(
    base_root: &str,
    relative_ref: &str,
    must_exist: bool,
) -> Result<(PathBuf, String), BrokerError> {
    if base_root.trim().is_empty() || base_root.contains('\0') {
        return Err(BrokerError::InvalidPath("diretório base vazio".to_string()));
    }
    let root = PathBuf::from(base_root);
    if !root.is_absolute() || root.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(BrokerError::InvalidPath(format!(
            "diretório base inválido: {base_root}"
        )));
    }
    let canonical_root = fs::canonicalize(&root).map_err(|err| {
        BrokerError::InvalidPath(format!("não foi possível acessar '{base_root}': {err}"))
    })?;
    if !canonical_root.is_dir() {
        return Err(BrokerError::InvalidPath(format!(
            "diretório base não é uma pasta: {base_root}"
        )));
    }

    let normalized = relative_ref.replace('\\', "/");
    let rel_path = Path::new(&normalized);
    if rel_path.is_absolute() {
        return Err(BrokerError::InvalidPath(format!(
            "artifactPath deve ser relativo: {relative_ref}"
        )));
    }

    let mut cursor = root;
    let mut segments = Vec::new();
    for component in rel_path.components() {
        match component {
            Component::CurDir => continue,
            Component::Normal(seg) => {
                cursor.push(seg);
                if fs::symlink_metadata(&cursor).is_ok() {
                    let canonical = fs::canonicalize(&cursor).map_err(|err| {
                        BrokerError::InvalidPath(format!(
                            "caminho inválido '{}': {err}",
                            cursor.display()
                        ))
                    })?;
                    if !canonical.starts_with(&canonical_root) {
                        return Err(BrokerError::InvalidPath(format!(
                            "caminho escapa da raiz via symlink/junction: {relative_ref}"
                        )));
                    }
                }
                segments.push(seg.to_string_lossy().into_owned());
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(BrokerError::InvalidPath(format!(
                    "componente proibido em artifactPath: {relative_ref}"
                )));
            }
        }
    }

    if segments.is_empty() {
        return Err(BrokerError::InvalidPath("artifactPath vazio".to_string()));
    }

    if must_exist {
        if fs::symlink_metadata(&cursor).is_err() {
            return Err(BrokerError::NotFound(relative_ref.to_string()));
        }
        let canonical = fs::canonicalize(&cursor).map_err(|err| {
            BrokerError::InvalidPath(format!("artefato inacessível: {err}"))
        })?;
        if !canonical.starts_with(&canonical_root) || !canonical.is_file() {
            return Err(BrokerError::InvalidPath(format!(
                "artefato fora da raiz ou inválido: {relative_ref}"
            )));
        }
    }

    Ok((cursor, segments.join("/")))
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), BrokerError> {
    let parent = target.parent().ok_or_else(|| {
        BrokerError::InvalidPath(format!("caminho sem diretório pai: {}", target.display()))
    })?;
    fs::create_dir_all(parent).map_err(|err| {
        BrokerError::Io(format!("falha ao criar '{}': {err}", parent.display()))
    })?;

    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = parent.join(format!(".broker.{pid}.{nanos}.{seq}.tmp"));

    let res = (|| -> Result<(), BrokerError> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|err| BrokerError::Io(format!("falha ao criar temp: {err}")))?;
        file.write_all(bytes)
            .map_err(|err| BrokerError::Io(format!("falha ao gravar temp: {err}")))?;
        file.flush()
            .map_err(|err| BrokerError::Io(format!("falha ao dar flush: {err}")))?;
        file.sync_all()
            .map_err(|err| BrokerError::Io(format!("falha ao sincronizar temp: {err}")))?;
        drop(file);
        fs::rename(&temp_path, target)
            .map_err(|err| BrokerError::Io(format!("falha no rename atômico: {err}")))?;
        Ok(())
    })();

    if res.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    res
}

pub fn write_blackboard_artifact(
    floor_root: &str,
    envelope: &MessageEnvelope,
    body: &str,
) -> Result<String, BrokerError> {
    let relative = format!(
        "{MAESTRINHO_DIR_NAME}/{MESSAGES_DIR_NAME}/{}.md",
        envelope.id
    );
    let (path, clean_ref) = resolve_safe_message_path(floor_root, &relative, false)?;

    let type_label = serde_json::to_value(envelope.message_type)
        .ok()
        .and_then(|v| v.as_str().map(ToOwned::to_owned))
        .unwrap_or_else(|| "note".to_string());

    let markdown = format!(
        "---\nid: {}\nfloorId: {}\nfrom: {}\nto: {}\ncableId: {}\ntype: {}\nthreadId: {}\nhopCount: {}\nmaxHops: {}\nsummary: {}\ncreatedAt: {}\n---\n\n{}\n",
        envelope.id,
        envelope.floor_id,
        envelope.from,
        envelope.to,
        envelope.cable_id,
        type_label,
        envelope.thread_id,
        envelope.hop_count,
        envelope.max_hops,
        envelope.summary.replace(['\r', '\n'], " "),
        envelope.created_at,
        body
    );

    atomic_write_bytes(&path, markdown.as_bytes())?;
    Ok(clean_ref)
}

pub fn read_blackboard_artifact(floor_root: &str, artifact_path: &str) -> Result<String, BrokerError> {
    let (path, _) = resolve_safe_message_path(floor_root, artifact_path, true)?;
    fs::read_to_string(&path)
        .map_err(|err| BrokerError::Io(format!("falha ao ler artefato '{artifact_path}': {err}")))
}

pub fn load_broker_state(project_root: &str) -> Result<PersistedBrokerState, BrokerError> {
    let relative = format!("{MAESTRINHO_DIR_NAME}/{MESSAGES_DIR_NAME}/{BROKER_STATE_FILE_NAME}");
    let (path, _) = resolve_safe_message_path(project_root, &relative, false)?;
    if fs::symlink_metadata(&path).is_err() {
        return Ok(PersistedBrokerState::default());
    }

    let raw = fs::read_to_string(&path)
        .map_err(|err| BrokerError::Io(format!("falha ao ler broker-state.json: {err}")))?;
    let state: PersistedBrokerState = serde_json::from_str(&raw).map_err(|err| {
        BrokerError::Corrupted(format!("broker-state.json inválido: {err}"))
    })?;
    if state.schema_version != BROKER_STATE_SCHEMA_VERSION {
        return Err(BrokerError::Corrupted(format!(
            "versão de schema broker-state.json não suportada: {}",
            state.schema_version
        )));
    }
    Ok(state)
}

pub fn save_broker_state(
    project_root: &str,
    state: &PersistedBrokerState,
) -> Result<(), BrokerError> {
    let relative = format!("{MAESTRINHO_DIR_NAME}/{MESSAGES_DIR_NAME}/{BROKER_STATE_FILE_NAME}");
    let (path, _) = resolve_safe_message_path(project_root, &relative, false)?;
    if fs::symlink_metadata(&path).is_ok() {
        // Refuse to overwrite a corrupted existing state file silently.
        let _ = load_broker_state(project_root)?;
    }

    let mut payload = serde_json::to_vec_pretty(state)
        .map_err(|err| BrokerError::Io(format!("falha ao serializar broker-state.json: {err}")))?;
    payload.push(b'\n');
    atomic_write_bytes(&path, &payload)
}
