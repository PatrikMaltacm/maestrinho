pub mod mcp;
pub mod protocol;
pub mod store;
pub mod transport;
pub mod wakeup;

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::broker::protocol::{
    AckStatus, AgentNodeStatus, BrokerCommand, BrokerError, BrokerRequest, BrokerResponse,
    MessageEnvelope, PauseScope, DEFAULT_MAX_HOPS, DEFAULT_MAX_MESSAGES_PER_MINUTE,
};
use crate::broker::store::{
    load_broker_state, read_blackboard_artifact, save_broker_state, utc_now_rfc3339,
    write_blackboard_artifact, BrokerSnapshot, PersistedBrokerState, SlidingRateLimiter,
};
use crate::contracts::{CableEdge, CanvasNode};
use crate::floors::FloorResourceCleanup;

static MESSAGE_COUNTER: AtomicU64 = AtomicU64::new(0);

pub const ENV_NODE_ID: &str = "MAESTRINHO_NODE_ID";
pub const ENV_NODE_NAME: &str = "MAESTRINHO_NODE_NAME";
pub const ENV_IPC_ADDR: &str = "MAESTRINHO_IPC_ADDR";
pub const ENV_TOKEN: &str = "MAESTRINHO_TOKEN";
pub const SESSION_BOUND_EVENT_NAME: &str = "session:bound";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSessionBoundEvent {
    pub project_root: String,
    pub floor_id: String,
    pub node_id: String,
    pub provider_session_id: String,
}

pub type ProviderSessionBoundCallback = Arc<dyn Fn(ProviderSessionBoundEvent) + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrokerInfo {
    pub ipc_addr: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloorTopology {
    pub project_root: String,
    pub floor_id: String,
    pub floor_root: String,
    #[serde(default)]
    pub nodes: Vec<CanvasNode>,
    #[serde(default)]
    pub edges: Vec<CableEdge>,
}

#[derive(Debug, Clone)]
struct NodeTokenEntry {
    token: String,
    floor_id: String,
}

#[derive(Debug, Default)]
struct BrokerInner {
    ipc_addr: Option<String>,
    project_root: Option<String>,
    floors: HashMap<String, FloorTopology>,
    tokens: HashMap<String, NodeTokenEntry>,
    session_to_node: HashMap<String, String>,
    provider_sessions: BTreeMap<String, String>,
    node_statuses: BTreeMap<String, AgentNodeStatus>,
    state: PersistedBrokerState,
    rate_limiter: SlidingRateLimiter,
}

pub fn generate_short_hex(byte_len: usize) -> Result<String, BrokerError> {
    let mut bytes = vec![0u8; byte_len];
    getrandom::fill(&mut bytes)
        .map_err(|err| BrokerError::TransportFailed(format!("CSPRNG falhou: {err}")))?;
    let mut out = String::with_capacity(byte_len * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    Ok(out)
}

pub fn generate_secure_token() -> Result<String, BrokerError> {
    generate_short_hex(32)
}

/// Constant-time string comparison (XOR fold) preventing timing leaks on node tokens.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn authenticate_by_token(
    tokens: &HashMap<String, NodeTokenEntry>,
    token: &str,
) -> Option<(String, String)> {
    if token.is_empty() {
        return None;
    }
    let mut matched: Option<(String, String)> = None;
    for (node_id, entry) in tokens {
        if constant_time_eq(&entry.token, token) {
            matched = Some((node_id.clone(), entry.floor_id.clone()));
        }
    }
    matched
}

fn generate_message_id() -> String {
    let seq = MESSAGE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let rand = generate_short_hex(4).unwrap_or_else(|_| format!("{seq:08x}"));
    format!("msg-{}-{rand}", seq + 1)
}

fn find_authorized_cable<'a>(
    edges: &'a [CableEdge],
    from: &str,
    to: &str,
) -> Option<&'a CableEdge> {
    edges.iter().find(|edge| {
        edge.enabled
            && ((edge.source_node_id == from && edge.target_node_id == to)
                || (edge.bidirectional && edge.source_node_id == to && edge.target_node_id == from))
    })
}

fn sanitize_env_value(raw: &str) -> String {
    raw.chars()
        .filter(|&c| c != '\0' && c != '\r' && c != '\n')
        .collect::<String>()
        .trim()
        .to_string()
}

fn authorized_peer_cables<'a>(edges: &'a [CableEdge], from: &str) -> Vec<(&'a str, &'a CableEdge)> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for edge in edges {
        if !edge.enabled {
            continue;
        }
        let peer = if edge.source_node_id == from {
            Some(edge.target_node_id.as_str())
        } else if edge.bidirectional && edge.target_node_id == from {
            Some(edge.source_node_id.as_str())
        } else {
            None
        };
        if let Some(peer_id) = peer {
            if seen.insert(peer_id) {
                out.push((peer_id, edge));
            }
        }
    }
    out
}

fn authorized_peers(
    topology: &FloorTopology,
    node_statuses: &BTreeMap<String, AgentNodeStatus>,
    from: &str,
) -> Vec<serde_json::Value> {
    authorized_peer_cables(&topology.edges, from)
        .into_iter()
        .map(|(peer_id, edge)| {
            let node = topology.nodes.iter().find(|n| n.id == peer_id);
            let title = node
                .map(|n| n.title.as_str())
                .filter(|t| !t.trim().is_empty())
                .unwrap_or(peer_id);
            let kind = node
                .and_then(|n| serde_json::to_value(n.kind).ok())
                .unwrap_or(serde_json::Value::Null);
            let status = node_statuses
                .get(peer_id)
                .copied()
                .and_then(|s| serde_json::to_value(s).ok())
                .unwrap_or(serde_json::Value::Null);

            serde_json::json!({
                "nodeId": peer_id,
                "title": title,
                "kind": kind,
                "status": status,
                "cableId": edge.id,
                "bidirectional": edge.bidirectional,
                "manualGate": edge.manual_gate,
            })
        })
        .collect()
}

fn format_ambiguous_recipient_error(query: &str, matches: &[(&str, &CableEdge)]) -> BrokerError {
    let mut ids: Vec<&str> = matches.iter().map(|(id, _)| *id).collect();
    ids.sort_unstable();
    BrokerError::InvalidPayload(format!(
        "destinatário ambíguo '{query}': múltiplos peers autorizados possuem esse nome ({})",
        ids.join(", ")
    ))
}

fn resolve_authorized_recipient<'a>(
    topology: &'a FloorTopology,
    from: &str,
    raw_to: &str,
) -> Result<(String, &'a CableEdge), BrokerError> {
    let query = raw_to.trim();
    if query.is_empty() || query.contains('\0') {
        return Err(BrokerError::InvalidPayload(
            "destinatário 'to' vazio ou inválido".to_string(),
        ));
    }

    // 1. Exact nodeId match among authorized cables takes highest priority.
    if let Some(cable) = find_authorized_cable(&topology.edges, from, query) {
        return Ok((query.to_string(), cable));
    }

    let peers = authorized_peer_cables(&topology.edges, from);

    // 2. Exact title match (after trim) among authorized peers.
    let exact_title_matches: Vec<(&str, &CableEdge)> = peers
        .iter()
        .copied()
        .filter(|(peer_id, _)| {
            topology
                .nodes
                .iter()
                .find(|n| n.id == *peer_id)
                .is_some_and(|n| n.title.trim() == query)
        })
        .collect();
    match exact_title_matches.as_slice() {
        [(peer_id, cable)] => return Ok(((*peer_id).to_string(), *cable)),
        [] => {}
        multiple => return Err(format_ambiguous_recipient_error(query, multiple)),
    }

    // 3. Case-insensitive title match (Unicode-aware) among authorized peers.
    let query_lower = query.to_lowercase();
    let ci_title_matches: Vec<(&str, &CableEdge)> = peers
        .iter()
        .copied()
        .filter(|(peer_id, _)| {
            topology
                .nodes
                .iter()
                .find(|n| n.id == *peer_id)
                .is_some_and(|n| n.title.trim().to_lowercase() == query_lower)
        })
        .collect();
    match ci_title_matches.as_slice() {
        [(peer_id, cable)] => return Ok(((*peer_id).to_string(), *cable)),
        [] => {}
        multiple => return Err(format_ambiguous_recipient_error(query, multiple)),
    }

    // 4. Not authorized: report clearly if matching node(s) exist without an enabled cable.
    let mut unmatched_ids: Vec<&str> = topology
        .nodes
        .iter()
        .filter(|n| {
            n.id == query
                || n.title.trim() == query
                || n.title.trim().to_lowercase() == query_lower
        })
        .map(|n| n.id.as_str())
        .collect();
    unmatched_ids.sort_unstable();
    unmatched_ids.dedup();

    if unmatched_ids.is_empty() {
        Err(BrokerError::AclDenied(format!(
            "nenhum cabo habilitado autoriza '{from}' -> '{query}'"
        )))
    } else {
        Err(BrokerError::AclDenied(format!(
            "nenhum cabo habilitado autoriza '{from}' -> '{query}' (nó(s) sem cabo: {})",
            unmatched_ids.join(", ")
        )))
    }
}

pub struct MessageBroker {
    inner: Mutex<BrokerInner>,
    on_provider_session_bound: Mutex<Option<ProviderSessionBoundCallback>>,
    max_hops: u32,
    max_messages_per_minute: usize,
}

impl Default for MessageBroker {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_HOPS, DEFAULT_MAX_MESSAGES_PER_MINUTE)
    }
}

fn normalize_root_key(path: &str) -> String {
    let resolved = std::fs::canonicalize(path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string());
    let unified = resolved.replace('\\', "/");
    let trimmed = unified
        .strip_prefix("//?/")
        .unwrap_or(&unified)
        .trim_end_matches('/');
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
}

fn validate_topology_root(path_str: &str, label: &str) -> Result<(), BrokerError> {
    if path_str.trim().is_empty() || path_str.contains('\0') {
        return Err(BrokerError::InvalidPath(format!("{label} vazio ou inválido")));
    }
    let path = std::path::Path::new(path_str);
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(BrokerError::InvalidPath(format!(
            "{label} deve ser absoluto e sem '..': {path_str}"
        )));
    }
    Ok(())
}

impl MessageBroker {
    pub fn new(max_hops: u32, max_messages_per_minute: usize) -> Self {
        Self {
            inner: Mutex::new(BrokerInner::default()),
            on_provider_session_bound: Mutex::new(None),
            max_hops,
            max_messages_per_minute,
        }
    }

    pub fn set_on_provider_session_bound(&self, callback: ProviderSessionBoundCallback) {
        *self
            .on_provider_session_bound
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some(callback);
    }

    pub fn provider_session_for_node(&self, node_id: &str) -> Option<String> {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .provider_sessions
            .get(node_id)
            .cloned()
    }

    pub fn provider_sessions(&self) -> BTreeMap<String, String> {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .provider_sessions
            .clone()
    }

    pub fn set_ipc_addr(&self, addr: String) {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .ipc_addr = Some(addr);
    }

    pub fn info(&self) -> BrokerInfo {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        BrokerInfo {
            ipc_addr: guard.ipc_addr.clone(),
        }
    }

    pub fn sync_topology(&self, topology: FloorTopology) -> Result<(), BrokerError> {
        if topology.floor_id.trim().is_empty() || topology.floor_id.contains('\0') {
            return Err(BrokerError::InvalidPayload(
                "floorId vazio ou inválido".to_string(),
            ));
        }
        validate_topology_root(&topology.project_root, "projectRoot")?;
        validate_topology_root(&topology.floor_root, "floorRoot")?;

        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let incoming_key = normalize_root_key(&topology.project_root);
        let current_key = guard.project_root.as_deref().map(normalize_root_key);
        let project_changed = current_key.as_deref() != Some(incoming_key.as_str());
        if project_changed {
            let loaded = load_broker_state(&topology.project_root)?;
            guard.project_root = Some(topology.project_root.clone());
            guard.state = loaded;
            guard.floors.clear();
            guard.tokens.clear();
            guard.session_to_node.clear();
            guard.provider_sessions.clear();
            guard.node_statuses.clear();
        }
        guard
            .floors
            .insert(topology.floor_id.clone(), topology);
        Ok(())
    }

    pub fn issue_node_token(&self, node_id: &str, floor_id: &str) -> Result<String, BrokerError> {
        if node_id.trim().is_empty() || floor_id.trim().is_empty() {
            return Err(BrokerError::InvalidPayload(
                "nodeId e floorId são obrigatórios para emitir token".to_string(),
            ));
        }
        let token = generate_secure_token()?;
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.provider_sessions.remove(node_id);
        guard.tokens.insert(
            node_id.to_string(),
            NodeTokenEntry {
                token: token.clone(),
                floor_id: floor_id.to_string(),
            },
        );
        Ok(token)
    }

    pub fn bind_session_node(&self, session_id: &str, node_id: &str) {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .session_to_node
            .insert(session_id.to_string(), node_id.to_string());
    }

    pub fn env_for_node(
        &self,
        node_id: &str,
        floor_id: &str,
    ) -> Result<BTreeMap<String, String>, BrokerError> {
        let token = self.issue_node_token(node_id, floor_id)?;
        let (ipc_addr, node_name) = {
            let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            let ipc_addr = guard.ipc_addr.clone().unwrap_or_default();
            let raw_title = guard
                .floors
                .get(floor_id)
                .and_then(|topo| topo.nodes.iter().find(|n| n.id == node_id))
                .map(|n| sanitize_env_value(&n.title))
                .filter(|t| !t.is_empty());
            let node_name = raw_title.unwrap_or_else(|| sanitize_env_value(node_id));
            (ipc_addr, node_name)
        };

        let mut env = BTreeMap::new();
        env.insert(ENV_NODE_ID.to_string(), node_id.to_string());
        env.insert(ENV_NODE_NAME.to_string(), node_name);
        env.insert(ENV_IPC_ADDR.to_string(), ipc_addr);
        env.insert(ENV_TOKEN.to_string(), token);
        Ok(env)
    }

    pub fn node_title_in_floor(&self, floor_id: &str, node_id: &str) -> Option<String> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .floors
            .get(floor_id)
            .and_then(|topo| topo.nodes.iter().find(|n| n.id == node_id))
            .map(|n| n.title.trim().to_string())
            .filter(|t| !t.is_empty())
    }

    pub fn revoke_node_token(&self, node_id: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.tokens.remove(node_id);
        guard.provider_sessions.remove(node_id);
        guard.node_statuses.remove(node_id);
        guard.session_to_node.retain(|_, n| n != node_id);
    }

    pub fn revoke_by_session(&self, session_id: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(node_id) = guard.session_to_node.remove(session_id) {
            guard.tokens.remove(&node_id);
            guard.provider_sessions.remove(&node_id);
            guard.node_statuses.remove(&node_id);
        }
    }

    pub fn session_id_for_node(&self, node_id: &str) -> Option<String> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .session_to_node
            .iter()
            .find(|(_, n)| n.as_str() == node_id)
            .map(|(sid, _)| sid.clone())
    }

    pub fn node_explicit_status(&self, node_id: &str) -> Option<AgentNodeStatus> {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .node_statuses
            .get(node_id)
            .copied()
    }

    pub fn pending_deliverable_messages(&self) -> Vec<MessageEnvelope> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if guard.state.paused_global {
            return Vec::new();
        }
        guard
            .state
            .messages
            .iter()
            .filter(|m| {
                m.ack_status == AckStatus::Queued
                    && !guard.state.paused_floors.contains(&m.floor_id)
                    && !guard.state.paused_cables.contains(&m.cable_id)
            })
            .cloned()
            .collect()
    }

    pub fn mark_delivered(&self, message_id: &str) -> Result<MessageEnvelope, BrokerError> {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let project_root = guard.project_root.clone();
        let idx = guard
            .state
            .messages
            .iter()
            .position(|m| m.id == message_id)
            .ok_or_else(|| BrokerError::NotFound(message_id.to_string()))?;

        if guard.state.messages[idx].ack_status != AckStatus::Queued {
            return Err(BrokerError::InvalidTransition(format!(
                "mensagem '{message_id}' não está em queued"
            )));
        }

        let updated = {
            let msg = &mut guard.state.messages[idx];
            msg.ack_status = AckStatus::Delivered;
            msg.updated_at = utc_now_rfc3339();
            msg.clone()
        };

        if let Some(ref root) = project_root {
            save_broker_state(root, &guard.state)?;
        }
        Ok(updated)
    }

    pub fn revoke_floor_tokens(&self, floor_id: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let removed_nodes: Vec<String> = guard
            .tokens
            .iter()
            .filter(|(_, entry)| entry.floor_id == floor_id)
            .map(|(node_id, _)| node_id.clone())
            .collect();
        for node_id in removed_nodes {
            guard.tokens.remove(&node_id);
            guard.provider_sessions.remove(&node_id);
            guard.node_statuses.remove(&node_id);
            guard.session_to_node.retain(|_, n| n != &node_id);
        }
        guard.floors.remove(floor_id);
    }

    pub fn snapshot(&self) -> BrokerSnapshot {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut active_nodes: Vec<String> = guard.tokens.keys().cloned().collect();
        active_nodes.sort();
        BrokerSnapshot {
            ipc_addr: guard.ipc_addr.clone(),
            paused_global: guard.state.paused_global,
            paused_floors: guard.state.paused_floors.iter().cloned().collect(),
            paused_cables: guard.state.paused_cables.iter().cloned().collect(),
            messages: guard.state.messages.clone(),
            node_statuses: guard.node_statuses.clone(),
            active_nodes,
        }
    }

    pub fn set_paused(&self, scope: PauseScope, paused: bool) -> Result<BrokerSnapshot, BrokerError> {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        match scope {
            PauseScope::Global => guard.state.paused_global = paused,
            PauseScope::Floor(floor_id) => {
                if paused {
                    guard.state.paused_floors.insert(floor_id);
                } else {
                    guard.state.paused_floors.remove(&floor_id);
                }
            }
            PauseScope::Cable(cable_id) => {
                if paused {
                    guard.state.paused_cables.insert(cable_id);
                } else {
                    guard.state.paused_cables.remove(&cable_id);
                }
            }
        }
        if let Some(ref project_root) = guard.project_root {
            save_broker_state(project_root, &guard.state)?;
        }
        let mut active_nodes: Vec<String> = guard.tokens.keys().cloned().collect();
        active_nodes.sort();
        Ok(BrokerSnapshot {
            ipc_addr: guard.ipc_addr.clone(),
            paused_global: guard.state.paused_global,
            paused_floors: guard.state.paused_floors.iter().cloned().collect(),
            paused_cables: guard.state.paused_cables.iter().cloned().collect(),
            messages: guard.state.messages.clone(),
            node_statuses: guard.node_statuses.clone(),
            active_nodes,
        })
    }

    pub fn approve_message(&self, message_id: &str) -> Result<MessageEnvelope, BrokerError> {
        self.decide_gated_message(message_id, AckStatus::Queued)
    }

    pub fn reject_message(&self, message_id: &str) -> Result<MessageEnvelope, BrokerError> {
        self.decide_gated_message(message_id, AckStatus::Rejected)
    }

    fn decide_gated_message(
        &self,
        message_id: &str,
        next_status: AckStatus,
    ) -> Result<MessageEnvelope, BrokerError> {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let project_root = guard.project_root.clone();
        let idx = guard
            .state
            .messages
            .iter()
            .position(|m| m.id == message_id)
            .ok_or_else(|| BrokerError::NotFound(message_id.to_string()))?;

        if guard.state.messages[idx].ack_status != AckStatus::AwaitingApproval {
            return Err(BrokerError::InvalidTransition(format!(
                "mensagem '{message_id}' não está em awaitingApproval"
            )));
        }

        let updated = {
            let msg = &mut guard.state.messages[idx];
            msg.ack_status = next_status;
            msg.updated_at = utc_now_rfc3339();
            msg.clone()
        };

        if let Some(ref root) = project_root {
            save_broker_state(root, &guard.state)?;
        }
        Ok(updated)
    }

    pub fn handle_request(&self, req: BrokerRequest) -> BrokerResponse {
        match self.dispatch(req) {
            Ok(val) => BrokerResponse::success(val),
            Err(err) => BrokerResponse::failure(err),
        }
    }

    fn dispatch(&self, req: BrokerRequest) -> Result<serde_json::Value, BrokerError> {
        if let BrokerCommand::BindProviderSession {
            provider_session_id,
        } = req.command
        {
            return self.handle_bind_provider_session(&req.token, &provider_session_id);
        }

        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());

        // Constant-time authentication bound to exact `from` node ID (prevents spoofing).
        let floor_id = match guard.tokens.get(&req.from) {
            Some(entry) if constant_time_eq(&entry.token, &req.token) => entry.floor_id.clone(),
            _ => {
                return Err(BrokerError::Unauthorized(
                    "token inválido ou ausente para o nó informado".to_string(),
                ));
            }
        };

        match req.command {
            BrokerCommand::Peers => {
                let peers = guard
                    .floors
                    .get(&floor_id)
                    .map(|topo| authorized_peers(topo, &guard.node_statuses, &req.from))
                    .unwrap_or_default();
                Ok(serde_json::json!({ "peers": peers }))
            }
            BrokerCommand::Send {
                to,
                message_type,
                summary,
                body,
                thread_id,
                parent_message_id,
            } => {
                if summary.trim().is_empty() {
                    return Err(BrokerError::InvalidPayload("summary vazio".to_string()));
                }
                if guard.state.paused_global {
                    return Err(BrokerError::QueuePaused("fila global pausada".to_string()));
                }
                if guard.state.paused_floors.contains(&floor_id) {
                    return Err(BrokerError::QueuePaused(format!(
                        "fila do floor '{floor_id}' pausada"
                    )));
                }

                let topo = guard.floors.get(&floor_id).ok_or_else(|| {
                    BrokerError::NotFound(format!("topologia do floor '{floor_id}' não sincronizada"))
                })?;
                let (resolved_to, cable) =
                    resolve_authorized_recipient(topo, &req.from, &to)?;
                let cable_id = cable.id.clone();
                let manual_gate = cable.manual_gate;
                let floor_root = topo.floor_root.clone();

                if guard.state.paused_cables.contains(&cable_id) {
                    return Err(BrokerError::QueuePaused(format!(
                        "fila do cabo '{}' pausada",
                        cable_id
                    )));
                }

                let (resolved_thread_id, hop_count) = match parent_message_id {
                    Some(ref parent_id) => {
                        let parent = guard
                            .state
                            .messages
                            .iter()
                            .find(|m| m.id == *parent_id)
                            .ok_or_else(|| BrokerError::NotFound(parent_id.clone()))?;
                        if parent.from != req.from && parent.to != req.from {
                            return Err(BrokerError::AclDenied(format!(
                                "nó '{}' não participa da mensagem pai '{}'",
                                req.from, parent.id
                            )));
                        }
                        (parent.thread_id.clone(), parent.hop_count.saturating_add(1))
                    }
                    None => (
                        thread_id
                            .filter(|t| !t.trim().is_empty())
                            .unwrap_or_else(generate_message_id),
                        0,
                    ),
                };

                if hop_count >= self.max_hops {
                    return Err(BrokerError::MaxHopsExceeded(format!(
                        "hopCount {hop_count} atingiu maxHops {}",
                        self.max_hops
                    )));
                }

                guard.rate_limiter.check_and_record(
                    &req.from,
                    &cable_id,
                    Instant::now(),
                    self.max_messages_per_minute,
                )?;

                let now = utc_now_rfc3339();
                let id = generate_message_id();
                let initial_status = if manual_gate {
                    AckStatus::AwaitingApproval
                } else {
                    AckStatus::Queued
                };
                let mut envelope = MessageEnvelope {
                    id: id.clone(),
                    floor_id: floor_id.clone(),
                    from: req.from,
                    to: resolved_to,
                    cable_id,
                    message_type,
                    summary: summary.trim().to_string(),
                    artifact_path: format!(".maestrinho/messages/{id}.md"),
                    thread_id: resolved_thread_id,
                    parent_message_id,
                    hop_count,
                    max_hops: self.max_hops,
                    ack_status: initial_status,
                    created_at: now.clone(),
                    updated_at: now,
                };

                let artifact_path = write_blackboard_artifact(&floor_root, &envelope, &body)?;
                envelope.artifact_path = artifact_path;

                guard.state.messages.push(envelope.clone());
                if let Some(ref project_root) = guard.project_root {
                    if let Err(err) = save_broker_state(project_root, &guard.state) {
                        guard.state.messages.pop();
                        return Err(err);
                    }
                }

                serde_json::to_value(envelope).map_err(|err| BrokerError::Io(err.to_string()))
            }
            BrokerCommand::Read { message_id } => {
                let envelope = guard
                    .state
                    .messages
                    .iter()
                    .find(|m| m.id == message_id)
                    .cloned()
                    .ok_or_else(|| BrokerError::NotFound(message_id))?;

                if req.from != envelope.from && req.from != envelope.to {
                    return Err(BrokerError::AclDenied(format!(
                        "nó '{}' não participa da mensagem '{}'",
                        req.from, envelope.id
                    )));
                }
                if envelope.ack_status == AckStatus::AwaitingApproval && req.from == envelope.to {
                    return Err(BrokerError::AclDenied(
                        "mensagem aguardando aprovação manual no cabo".to_string(),
                    ));
                }

                let floor_root = guard
                    .floors
                    .get(&envelope.floor_id)
                    .map(|t| t.floor_root.clone())
                    .ok_or_else(|| BrokerError::NotFound(envelope.floor_id.clone()))?;
                let content = read_blackboard_artifact(&floor_root, &envelope.artifact_path)?;
                Ok(serde_json::json!({
                    "envelope": envelope,
                    "content": content,
                }))
            }
            BrokerCommand::Inbox { include_done } => {
                let messages: Vec<MessageEnvelope> = guard
                    .state
                    .messages
                    .iter()
                    .filter(|m| {
                        m.to == req.from
                            && m.ack_status != AckStatus::AwaitingApproval
                            && m.ack_status != AckStatus::Rejected
                            && (include_done || m.ack_status != AckStatus::Done)
                    })
                    .cloned()
                    .collect();
                Ok(serde_json::json!({ "messages": messages }))
            }
            BrokerCommand::Ack { message_id, status } => {
                let project_root = guard.project_root.clone();
                let idx = guard
                    .state
                    .messages
                    .iter()
                    .position(|m| m.id == message_id)
                    .ok_or_else(|| BrokerError::NotFound(message_id.clone()))?;

                if guard.state.messages[idx].to != req.from {
                    return Err(BrokerError::AclDenied(format!(
                        "somente o destinatário '{}' pode dar ack",
                        guard.state.messages[idx].to
                    )));
                }

                let current = guard.state.messages[idx].ack_status;
                let valid = matches!(
                    (current, status),
                    (AckStatus::Queued | AckStatus::Delivered, AckStatus::Acked)
                        | (
                            AckStatus::Queued | AckStatus::Delivered | AckStatus::Acked,
                            AckStatus::Done
                        )
                );
                if !valid {
                    return Err(BrokerError::InvalidTransition(format!(
                        "transição inválida de {:?} para {:?}",
                        current, status
                    )));
                }

                let updated = {
                    let msg = &mut guard.state.messages[idx];
                    msg.ack_status = status;
                    msg.updated_at = utc_now_rfc3339();
                    msg.clone()
                };
                if let Some(ref root) = project_root {
                    save_broker_state(root, &guard.state)?;
                }
                serde_json::to_value(updated).map_err(|err| BrokerError::Io(err.to_string()))
            }
            BrokerCommand::UpdateStatus { status } => {
                guard.node_statuses.insert(req.from.clone(), status);
                Ok(serde_json::json!({ "nodeId": req.from, "status": status }))
            }
            BrokerCommand::BindProviderSession { .. } => unreachable!("handled above"),
        }
    }

    fn handle_bind_provider_session(
        &self,
        token: &str,
        raw_provider_session_id: &str,
    ) -> Result<serde_json::Value, BrokerError> {
        let (event, response) = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());

            // Authenticate exclusively via MAESTRINHO_TOKEN in constant time (1:1 node_id & floor_id).
            let Some((node_id, floor_id)) = authenticate_by_token(&guard.tokens, token) else {
                return Err(BrokerError::Unauthorized(
                    "token inválido ou ausente para vincular sessão".to_string(),
                ));
            };

            let validated_id = crate::providers::validate_session_id(raw_provider_session_id)
                .map_err(|err| BrokerError::InvalidPayload(err.to_string()))?;

            // Guarantee uniqueness across the workspace/floor by clearing stale associations.
            guard
                .provider_sessions
                .retain(|existing_node, existing_sid| {
                    existing_node == &node_id || existing_sid != &validated_id
                });
            guard
                .provider_sessions
                .insert(node_id.clone(), validated_id.clone());

            let project_root = guard
                .floors
                .get(&floor_id)
                .map(|topo| topo.project_root.clone())
                .or_else(|| guard.project_root.clone())
                .unwrap_or_default();

            let event = ProviderSessionBoundEvent {
                project_root,
                floor_id: floor_id.clone(),
                node_id: node_id.clone(),
                provider_session_id: validated_id.clone(),
            };
            let response = serde_json::json!({
                "nodeId": node_id,
                "floorId": floor_id,
                "providerSessionId": validated_id,
            });
            (event, response)
        };

        let callback = self
            .on_provider_session_bound
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        if let Some(cb) = callback {
            cb(event);
        }

        Ok(response)
    }
}

pub struct BrokerFloorCleanup {
    broker: Arc<MessageBroker>,
}

impl BrokerFloorCleanup {
    pub fn new(broker: Arc<MessageBroker>) -> Self {
        Self { broker }
    }
}

impl FloorResourceCleanup for BrokerFloorCleanup {
    fn cleanup_floor(&self, floor_id: &str) -> Result<(), String> {
        self.broker.revoke_floor_tokens(floor_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::broker::protocol::MessageType;
    use crate::broker::transport::{send_ipc_request, BrokerServer};
    use crate::contracts::{CableKind, NodeKind};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-broker-{label}-{}-{nanos}",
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

    fn make_node(id: &str) -> CanvasNode {
        CanvasNode {
            id: id.to_string(),
            title: id.to_string(),
            kind: NodeKind::Agent,
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 200.0,
            provider: None,
            content_ref: None,
            role_id: None,
            metadata: BTreeMap::new(),
        }
    }

    fn setup_topology(root: &Path, edges: Vec<CableEdge>) -> FloorTopology {
        let root_str = root.to_string_lossy().into_owned();
        FloorTopology {
            project_root: root_str.clone(),
            floor_id: "floor-ground".to_string(),
            floor_root: root_str,
            nodes: vec![make_node("qa"), make_node("sm"), make_node("dev")],
            edges,
        }
    }

    fn edge(id: &str, from: &str, to: &str, bidirectional: bool, manual_gate: bool) -> CableEdge {
        CableEdge {
            id: id.to_string(),
            source_node_id: from.to_string(),
            target_node_id: to.to_string(),
            kind: CableKind::Control,
            label: None,
            enabled: true,
            bidirectional,
            manual_gate,
        }
    }

    #[test]
    fn named_pipe_roundtrip_acl_blackboard_ack_and_status() {
        let dir = TempDirGuard::new("Área Café");
        let broker = Arc::new(MessageBroker::new(4, 20));
        broker
            .sync_topology(setup_topology(
                dir.path(),
                vec![
                    edge("e-qa-sm", "qa", "sm", false, false),
                    edge("e-sm-dev", "sm", "dev", true, false),
                ],
            ))
            .expect("sync topology");

        let qa_tok = broker.issue_node_token("qa", "floor-ground").expect("qa token");
        let sm_tok = broker.issue_node_token("sm", "floor-ground").expect("sm token");
        let dev_tok = broker.issue_node_token("dev", "floor-ground").expect("dev token");
        assert!(constant_time_eq(&qa_tok, &qa_tok));
        assert!(!constant_time_eq(&qa_tok, &sm_tok));

        let mut server = BrokerServer::start(Arc::clone(&broker)).expect("start pipe server");
        let addr = server.ipc_addr().to_string();

        // Wrong token / spoofing rejected.
        let bad_auth = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: sm_tok.clone(),
                from: "qa".to_string(),
                command: BrokerCommand::Peers,
            },
        )
        .expect("ipc response");
        assert!(!bad_auth.ok);
        assert!(matches!(bad_auth.error, Some(BrokerError::Unauthorized(_))));

        // Peers obey directional and bidirectional ACL.
        let qa_peers = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: qa_tok.clone(),
                from: "qa".to_string(),
                command: BrokerCommand::Peers,
            },
        )
        .expect("qa peers");
        assert!(qa_peers.ok);
        assert_eq!(qa_peers.data.unwrap()["peers"].as_array().unwrap().len(), 1);

        let dev_peers = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: dev_tok.clone(),
                from: "dev".to_string(),
                command: BrokerCommand::Peers,
            },
        )
        .expect("dev peers");
        assert_eq!(dev_peers.data.unwrap()["peers"].as_array().unwrap().len(), 1);

        // Unauthorized send (qa -> dev has no cable).
        let denied = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: qa_tok.clone(),
                from: "qa".to_string(),
                command: BrokerCommand::Send {
                    to: "dev".to_string(),
                    message_type: MessageType::Task,
                    summary: "nope".to_string(),
                    body: "blocked".to_string(),
                    thread_id: None,
                    parent_message_id: None,
                },
            },
        )
        .expect("denied send");
        assert!(matches!(denied.error, Some(BrokerError::AclDenied(_))));

        // Authorized send qa -> sm writes Blackboard markdown file.
        let sent = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: qa_tok,
                from: "qa".to_string(),
                command: BrokerCommand::Send {
                    to: "sm".to_string(),
                    message_type: MessageType::Handoff,
                    summary: "Revisar bug".to_string(),
                    body: "Detalhes longos do bug com acentuação: ação!".to_string(),
                    thread_id: None,
                    parent_message_id: None,
                },
            },
        )
        .expect("sent");
        assert!(sent.ok);
        let env: MessageEnvelope =
            serde_json::from_value(sent.data.unwrap()).expect("deserialize envelope");
        assert_eq!(env.ack_status, AckStatus::Queued);
        assert!(dir.path().join(&env.artifact_path).is_file());

        // Non-participant cannot read message.
        let dev_read = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: dev_tok,
                from: "dev".to_string(),
                command: BrokerCommand::Read {
                    message_id: env.id.clone(),
                },
            },
        )
        .expect("dev read");
        assert!(matches!(dev_read.error, Some(BrokerError::AclDenied(_))));

        // Recipient reads Blackboard content and transitions queued -> acked -> done.
        let sm_read = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: sm_tok.clone(),
                from: "sm".to_string(),
                command: BrokerCommand::Read {
                    message_id: env.id.clone(),
                },
            },
        )
        .expect("sm read");
        assert!(sm_read.ok);
        assert!(sm_read.data.unwrap()["content"]
            .as_str()
            .unwrap()
            .contains("Detalhes longos"));

        let acked = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: sm_tok.clone(),
                from: "sm".to_string(),
                command: BrokerCommand::Ack {
                    message_id: env.id.clone(),
                    status: AckStatus::Acked,
                },
            },
        )
        .expect("ack");
        assert!(acked.ok);

        let done = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: sm_tok.clone(),
                from: "sm".to_string(),
                command: BrokerCommand::Ack {
                    message_id: env.id.clone(),
                    status: AckStatus::Done,
                },
            },
        )
        .expect("done");
        assert!(done.ok);

        let status_res = send_ipc_request(
            &addr,
            &BrokerRequest {
                token: sm_tok,
                from: "sm".to_string(),
                command: BrokerCommand::UpdateStatus {
                    status: AgentNodeStatus::Idle,
                },
            },
        )
        .expect("update status");
        assert!(status_res.ok);
        assert_eq!(
            broker.snapshot().node_statuses.get("sm"),
            Some(&AgentNodeStatus::Idle)
        );

        server.stop();
    }

    #[test]
    fn enforces_manual_gate_max_hops_rate_limit_pause_and_persistence_reload() {
        let dir = TempDirGuard::new("guards");
        let broker = MessageBroker::new(2, 2);
        broker
            .sync_topology(setup_topology(
                dir.path(),
                vec![
                    edge("e-gated", "qa", "sm", false, true),
                    edge("e-fast", "sm", "dev", true, false),
                ],
            ))
            .expect("sync");

        let qa_tok = broker.issue_node_token("qa", "floor-ground").expect("qa");
        let sm_tok = broker.issue_node_token("sm", "floor-ground").expect("sm");
        let dev_tok = broker.issue_node_token("dev", "floor-ground").expect("dev");

        // Manual gate puts message in awaitingApproval, hidden from recipient inbox until approved.
        let gated = broker.handle_request(BrokerRequest {
            token: qa_tok.clone(),
            from: "qa".to_string(),
            command: BrokerCommand::Send {
                to: "sm".to_string(),
                message_type: MessageType::Task,
                summary: "Abrir issue".to_string(),
                body: "corpo".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        let gated_env: MessageEnvelope =
            serde_json::from_value(gated.data.unwrap()).expect("gated envelope");
        assert_eq!(gated_env.ack_status, AckStatus::AwaitingApproval);

        let inbox_before = broker.handle_request(BrokerRequest {
            token: sm_tok.clone(),
            from: "sm".to_string(),
            command: BrokerCommand::Inbox { include_done: false },
        });
        assert_eq!(
            inbox_before.data.unwrap()["messages"].as_array().unwrap().len(),
            0
        );

        let approved = broker.approve_message(&gated_env.id).expect("approve");
        assert_eq!(approved.ack_status, AckStatus::Queued);

        // Second gated message gets rejected.
        let gated2 = broker.handle_request(BrokerRequest {
            token: qa_tok,
            from: "qa".to_string(),
            command: BrokerCommand::Send {
                to: "sm".to_string(),
                message_type: MessageType::Note,
                summary: "Rejeitar".to_string(),
                body: "corpo".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        let gated2_env: MessageEnvelope =
            serde_json::from_value(gated2.data.unwrap()).expect("gated2");
        assert_eq!(
            broker.reject_message(&gated2_env.id).expect("reject").ack_status,
            AckStatus::Rejected
        );

        // max_hops == 2: hop 0 OK, hop 1 OK, hop 2 rejected.
        let h0: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: sm_tok.clone(),
                    from: "sm".to_string(),
                    command: BrokerCommand::Send {
                        to: "dev".to_string(),
                        message_type: MessageType::Task,
                        summary: "h0".to_string(),
                        body: "b".to_string(),
                        thread_id: None,
                        parent_message_id: None,
                    },
                })
                .data
                .unwrap(),
        )
        .expect("h0");
        let h1: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: dev_tok.clone(),
                    from: "dev".to_string(),
                    command: BrokerCommand::Send {
                        to: "sm".to_string(),
                        message_type: MessageType::Review,
                        summary: "h1".to_string(),
                        body: "b".to_string(),
                        thread_id: None,
                        parent_message_id: Some(h0.id),
                    },
                })
                .data
                .unwrap(),
        )
        .expect("h1");
        let h2 = broker.handle_request(BrokerRequest {
            token: sm_tok.clone(),
            from: "sm".to_string(),
            command: BrokerCommand::Send {
                to: "dev".to_string(),
                message_type: MessageType::Task,
                summary: "h2".to_string(),
                body: "b".to_string(),
                thread_id: None,
                parent_message_id: Some(h1.id),
            },
        });
        assert!(matches!(h2.error, Some(BrokerError::MaxHopsExceeded(_))));

        // Rate limit == 2/min for sm on e-fast: send 1 more OK, then 3rd fails RateLimited.
        assert!(broker
            .handle_request(BrokerRequest {
                token: sm_tok.clone(),
                from: "sm".to_string(),
                command: BrokerCommand::Send {
                    to: "dev".to_string(),
                    message_type: MessageType::Status,
                    summary: "s2".to_string(),
                    body: "b".to_string(),
                    thread_id: None,
                    parent_message_id: None,
                },
            })
            .ok);
        let limited = broker.handle_request(BrokerRequest {
            token: sm_tok.clone(),
            from: "sm".to_string(),
            command: BrokerCommand::Send {
                to: "dev".to_string(),
                message_type: MessageType::Status,
                summary: "s3".to_string(),
                body: "b".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        assert!(matches!(limited.error, Some(BrokerError::RateLimited(_))));

        // Pause global blocks send; resume restores.
        broker.set_paused(PauseScope::Global, true).expect("pause");
        let paused = broker.handle_request(BrokerRequest {
            token: dev_tok,
            from: "dev".to_string(),
            command: BrokerCommand::Send {
                to: "sm".to_string(),
                message_type: MessageType::Note,
                summary: "blocked".to_string(),
                body: "b".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        assert!(matches!(paused.error, Some(BrokerError::QueuePaused(_))));

        // Reload persisted broker-state.json into a brand-new MessageBroker instance.
        let reloaded = MessageBroker::default();
        reloaded
            .sync_topology(setup_topology(dir.path(), vec![]))
            .expect("reload state");
        let snap = reloaded.snapshot();
        assert!(snap.paused_global);
        assert!(snap.messages.iter().any(|m| m.id == gated_env.id && m.ack_status == AckStatus::Queued));
        assert!(snap.active_nodes.is_empty());
    }

    #[test]
    fn refuses_corrupted_broker_state_and_ntfs_junction_escape() {
        let dir = TempDirGuard::new("corrupt");
        let messages_dir = dir.path().join(".maestrinho").join("messages");
        fs::create_dir_all(&messages_dir).expect("create messages dir");
        let state_file = messages_dir.join("broker-state.json");
        fs::write(&state_file, "{broken").expect("write corrupted state");

        let broker = MessageBroker::default();
        assert!(matches!(
            broker.sync_topology(setup_topology(dir.path(), vec![])),
            Err(BrokerError::Corrupted(_))
        ));
        assert_eq!(fs::read_to_string(&state_file).expect("read back"), "{broken");

        #[cfg(windows)]
        {
            use std::process::Command;

            let proj = TempDirGuard::new("junc-proj");
            let ext = TempDirGuard::new("junc-ext");
            let link = proj.path().join(".maestrinho");
            let status = Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(ext.path())
                .status()
                .expect("mklink /J");
            assert!(status.success());

            let res = store::resolve_safe_message_path(
                &proj.path().to_string_lossy(),
                ".maestrinho/messages/m1.md",
                false,
            );
            let _ = fs::remove_dir(&link);
            assert!(matches!(res, Err(BrokerError::InvalidPath(_))));
        }
    }

    #[test]
    fn sync_topology_preserves_tokens_across_casing_and_slash_variants_and_validates_roots() {
        let dir = TempDirGuard::new("sync-norm");
        let broker = MessageBroker::default();
        let raw_path = dir.path().to_string_lossy().into_owned();
        let alt_path = raw_path.replace('\\', "/").to_ascii_lowercase();

        broker
            .sync_topology(FloorTopology {
                project_root: raw_path.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: raw_path.clone(),
                nodes: vec![make_node("qa"), make_node("sm")],
                edges: vec![edge("e1", "qa", "sm", false, false)],
            })
            .expect("initial sync");
        let tok = broker.issue_node_token("qa", "floor-ground").expect("token");

        // Equivalent path with different casing/separators must NOT wipe active tokens.
        broker
            .sync_topology(FloorTopology {
                project_root: alt_path.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: alt_path,
                nodes: vec![make_node("qa"), make_node("sm")],
                edges: vec![edge("e1", "qa", "sm", false, false)],
            })
            .expect("normalized sync");
        assert!(broker.snapshot().active_nodes.contains(&"qa".to_string()));
        assert!(broker
            .handle_request(BrokerRequest {
                token: tok,
                from: "qa".to_string(),
                command: BrokerCommand::Peers,
            })
            .ok);

        // Relative or traversal floor_root must fail validation.
        assert!(matches!(
            broker.sync_topology(FloorTopology {
                project_root: raw_path.clone(),
                floor_id: "floor-x".to_string(),
                floor_root: "relative/floor".to_string(),
                nodes: vec![],
                edges: vec![],
            }),
            Err(BrokerError::InvalidPath(_))
        ));
        assert!(matches!(
            broker.sync_topology(FloorTopology {
                project_root: raw_path.clone(),
                floor_id: "floor-x".to_string(),
                floor_root: format!("{raw_path}\\..\\escape"),
                nodes: vec![],
                edges: vec![],
            }),
            Err(BrokerError::InvalidPath(_))
        ));
    }

    #[test]
    fn rejects_parent_message_from_non_participant() {
        let dir = TempDirGuard::new("parent-acl");
        let broker = MessageBroker::new(4, 10);
        broker
            .sync_topology(setup_topology(
                dir.path(),
                vec![
                    edge("e-qa-sm", "qa", "sm", false, false),
                    edge("e-dev-sm", "dev", "sm", false, false),
                ],
            ))
            .expect("sync");
        let qa_tok = broker.issue_node_token("qa", "floor-ground").expect("qa");
        let dev_tok = broker.issue_node_token("dev", "floor-ground").expect("dev");

        let sent: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: qa_tok,
                    from: "qa".to_string(),
                    command: BrokerCommand::Send {
                        to: "sm".to_string(),
                        message_type: MessageType::Task,
                        summary: "msg privada".to_string(),
                        body: "detalhe".to_string(),
                        thread_id: None,
                        parent_message_id: None,
                    },
                })
                .data
                .unwrap(),
        )
        .expect("envelope");

        let spoof_reply = broker.handle_request(BrokerRequest {
            token: dev_tok,
            from: "dev".to_string(),
            command: BrokerCommand::Send {
                to: "sm".to_string(),
                message_type: MessageType::Review,
                summary: "tentando entrar na thread".to_string(),
                body: "nope".to_string(),
                thread_id: None,
                parent_message_id: Some(sent.id),
            },
        });
        assert!(matches!(spoof_reply.error, Some(BrokerError::AclDenied(_))));
    }

    fn make_titled_node(id: &str, title: &str, kind: NodeKind) -> CanvasNode {
        CanvasNode {
            id: id.to_string(),
            title: title.to_string(),
            kind,
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 200.0,
            provider: None,
            content_ref: None,
            role_id: None,
            metadata: BTreeMap::new(),
        }
    }

    #[test]
    fn env_for_node_and_peers_include_sanitized_titles_kind_status_and_rename_updates() {
        let dir = TempDirGuard::new("named-env");
        let root = dir.path().to_string_lossy().into_owned();
        let broker = MessageBroker::default();
        broker.set_ipc_addr(r"\\.\pipe\test-maestrinho".to_string());
        broker
            .sync_topology(FloorTopology {
                project_root: root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: root.clone(),
                nodes: vec![
                    make_titled_node("n-qa", "  QA Revisão\r\n\0  ", NodeKind::Agent),
                    make_titled_node("n-dev", "Dev Backend", NodeKind::Terminal),
                ],
                edges: vec![edge("e1", "n-qa", "n-dev", true, true)],
            })
            .expect("sync");

        let qa_env = broker.env_for_node("n-qa", "floor-ground").expect("env");
        assert_eq!(
            qa_env.get(ENV_NODE_NAME).map(String::as_str),
            Some("QA Revisão")
        );
        let qa_tok = qa_env.get(ENV_TOKEN).expect("qa tok").clone();
        let dev_tok = broker.issue_node_token("n-dev", "floor-ground").expect("dev");

        // Explicit status surfaces in list_peers.
        assert!(broker
            .handle_request(BrokerRequest {
                token: dev_tok,
                from: "n-dev".to_string(),
                command: BrokerCommand::UpdateStatus {
                    status: AgentNodeStatus::WaitingInput,
                },
            })
            .ok);

        let peers = broker.handle_request(BrokerRequest {
            token: qa_tok.clone(),
            from: "n-qa".to_string(),
            command: BrokerCommand::Peers,
        });
        assert!(peers.ok);
        let p0 = &peers.data.unwrap()["peers"][0];
        assert_eq!(p0["nodeId"], "n-dev");
        assert_eq!(p0["title"], "Dev Backend");
        assert_eq!(p0["kind"], "terminal");
        assert_eq!(p0["status"], "waitingInput");
        assert_eq!(p0["cableId"], "e1");
        assert_eq!(p0["bidirectional"], true);
        assert_eq!(p0["manualGate"], true);

        // Renaming via sync_topology updates both env_for_node and list_peers immediately.
        broker
            .sync_topology(FloorTopology {
                project_root: root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: root,
                nodes: vec![
                    make_titled_node("n-qa", "QA Senior", NodeKind::Agent),
                    make_titled_node("n-dev", "Dev Café", NodeKind::Agent),
                ],
                edges: vec![edge("e1", "n-qa", "n-dev", true, false)],
            })
            .expect("rename sync");

        let renamed_env = broker.env_for_node("n-qa", "floor-ground").expect("env2");
        assert_eq!(
            renamed_env.get(ENV_NODE_NAME).map(String::as_str),
            Some("QA Senior")
        );
        let renamed_tok = renamed_env.get(ENV_TOKEN).expect("tok2").clone();
        let peers2 = broker.handle_request(BrokerRequest {
            token: renamed_tok,
            from: "n-qa".to_string(),
            command: BrokerCommand::Peers,
        });
        let p0_2 = &peers2.data.unwrap()["peers"][0];
        assert_eq!(p0_2["title"], "Dev Café");
        assert_eq!(p0_2["kind"], "agent");
        assert_eq!(p0_2["manualGate"], false);
        assert_eq!(
            broker.node_title_in_floor("floor-ground", "n-dev").as_deref(),
            Some("Dev Café")
        );
    }

    #[test]
    fn resolves_recipient_by_id_exact_title_case_insensitive_ambiguity_and_acl() {
        let dir = TempDirGuard::new("resolve-name");
        let root = dir.path().to_string_lossy().into_owned();
        let broker = MessageBroker::new(8, 30);
        broker
            .sync_topology(FloorTopology {
                project_root: root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: root,
                nodes: vec![
                    make_titled_node("n-sm", "SM", NodeKind::Agent),
                    make_titled_node("n-rev-1", "Área Café", NodeKind::Agent),
                    make_titled_node("n-dup-a", "Worker", NodeKind::Agent),
                    make_titled_node("n-dup-b", "worker", NodeKind::Agent),
                    make_titled_node("n-unconn", "Área Café", NodeKind::Agent),
                    make_titled_node("n-isolated", "Isolado", NodeKind::Agent),
                ],
                edges: vec![
                    edge("e-rev", "n-sm", "n-rev-1", true, false),
                    edge("e-da", "n-sm", "n-dup-a", true, false),
                    edge("e-db", "n-sm", "n-dup-b", true, false),
                ],
            })
            .expect("sync");

        let sm_tok = broker.issue_node_token("n-sm", "floor-ground").expect("sm");
        let rev_tok = broker
            .issue_node_token("n-rev-1", "floor-ground")
            .expect("rev");

        // Exact nodeId.
        let by_id: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: sm_tok.clone(),
                    from: "n-sm".to_string(),
                    command: BrokerCommand::Send {
                        to: "n-rev-1".to_string(),
                        message_type: MessageType::Task,
                        summary: "por id".to_string(),
                        body: "ok".to_string(),
                        thread_id: None,
                        parent_message_id: None,
                    },
                })
                .data
                .unwrap(),
        )
        .expect("by id");
        assert_eq!(by_id.to, "n-rev-1");

        // Exact title match (ignores unauthorized node with same title "Área Café").
        let by_title: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: sm_tok.clone(),
                    from: "n-sm".to_string(),
                    command: BrokerCommand::Send {
                        to: "  Área Café  ".to_string(),
                        message_type: MessageType::Task,
                        summary: "por nome exato".to_string(),
                        body: "ok".to_string(),
                        thread_id: None,
                        parent_message_id: None,
                    },
                })
                .data
                .unwrap(),
        )
        .expect("by exact title");
        assert_eq!(by_title.to, "n-rev-1");

        // Case-insensitive Unicode title match + parent_message_id persisted on reply envelope.
        let by_ci: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: sm_tok.clone(),
                    from: "n-sm".to_string(),
                    command: BrokerCommand::Send {
                        to: "área café".to_string(),
                        message_type: MessageType::Task,
                        summary: "por nome ci".to_string(),
                        body: "ok".to_string(),
                        thread_id: None,
                        parent_message_id: None,
                    },
                })
                .data
                .unwrap(),
        )
        .expect("by ci title");
        assert_eq!(by_ci.to, "n-rev-1");

        let reply: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: rev_tok,
                    from: "n-rev-1".to_string(),
                    command: BrokerCommand::Send {
                        to: "sm".to_string(),
                        message_type: MessageType::Review,
                        summary: "resposta".to_string(),
                        body: "feito".to_string(),
                        thread_id: None,
                        parent_message_id: Some(by_ci.id.clone()),
                    },
                })
                .data
                .unwrap(),
        )
        .expect("reply");
        assert_eq!(reply.to, "n-sm");
        assert_eq!(reply.parent_message_id.as_deref(), Some(by_ci.id.as_str()));
        assert_eq!(reply.thread_id, by_ci.thread_id);

        // Exact title wins when distinct casing exists ("Worker" -> n-dup-a).
        let exact_worker: MessageEnvelope = serde_json::from_value(
            broker
                .handle_request(BrokerRequest {
                    token: sm_tok.clone(),
                    from: "n-sm".to_string(),
                    command: BrokerCommand::Send {
                        to: "Worker".to_string(),
                        message_type: MessageType::Task,
                        summary: "worker exato".to_string(),
                        body: "ok".to_string(),
                        thread_id: None,
                        parent_message_id: None,
                    },
                })
                .data
                .unwrap(),
        )
        .expect("exact worker");
        assert_eq!(exact_worker.to, "n-dup-a");

        // Ambiguous case-insensitive match ("WORKER") fails clearly listing both nodeIds.
        let ambig = broker.handle_request(BrokerRequest {
            token: sm_tok.clone(),
            from: "n-sm".to_string(),
            command: BrokerCommand::Send {
                to: "WORKER".to_string(),
                message_type: MessageType::Task,
                summary: "ambíguo".to_string(),
                body: "nope".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        match ambig.error {
            Some(BrokerError::InvalidPayload(msg)) => {
                assert!(msg.contains("n-dup-a"), "got: {msg}");
                assert!(msg.contains("n-dup-b"), "got: {msg}");
            }
            other => panic!("expected InvalidPayload ambiguity error, got {other:?}"),
        }

        // Unconnected node returns clear AclDenied naming the unconnected nodeId.
        let denied = broker.handle_request(BrokerRequest {
            token: sm_tok,
            from: "n-sm".to_string(),
            command: BrokerCommand::Send {
                to: "isolado".to_string(),
                message_type: MessageType::Task,
                summary: "sem cabo".to_string(),
                body: "nope".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        match denied.error {
            Some(BrokerError::AclDenied(msg)) => {
                assert!(msg.contains("n-isolated"), "got: {msg}");
            }
            other => panic!("expected AclDenied, got {other:?}"),
        }
    }

    #[test]
    fn bind_provider_session_authenticates_by_token_validates_deduplicates_and_emits() {
        let dir = TempDirGuard::new("bind-session");
        let root = dir.path().to_string_lossy().into_owned();
        let broker = MessageBroker::default();
        let received = Arc::new(Mutex::new(Vec::<ProviderSessionBoundEvent>::new()));
        let received_cb = Arc::clone(&received);
        broker.set_on_provider_session_bound(Arc::new(move |event| {
            received_cb.lock().unwrap().push(event);
        }));

        broker
            .sync_topology(setup_topology(dir.path(), vec![]))
            .expect("sync");
        let qa_tok = broker.issue_node_token("qa", "floor-ground").expect("qa");
        let dev_tok = broker.issue_node_token("dev", "floor-ground").expect("dev");

        // Invalid token is rejected.
        let bad_tok = broker.handle_request(BrokerRequest {
            token: "invalid-token".to_string(),
            from: "qa".to_string(),
            command: BrokerCommand::BindProviderSession {
                provider_session_id: "550e8400-e29b-41d4-a716-446655440000".to_string(),
            },
        });
        assert!(!bad_tok.ok);
        assert!(matches!(bad_tok.error, Some(BrokerError::Unauthorized(_))));

        // Invalid session IDs (leading dash, whitespace, batch metachars) are rejected.
        for invalid in ["", "-resume", "has space", "abc&calc", "abc|dir"] {
            let res = broker.handle_request(BrokerRequest {
                token: qa_tok.clone(),
                from: String::new(),
                command: BrokerCommand::BindProviderSession {
                    provider_session_id: invalid.to_string(),
                },
            });
            assert!(!res.ok, "expected failure for '{invalid}'");
            assert!(matches!(res.error, Some(BrokerError::InvalidPayload(_))));
        }
        assert!(received.lock().unwrap().is_empty());

        // Authenticates strictly via token: even with spoofed `from: "dev"`, binds to `qa`.
        let sid = "550e8400-e29b-41d4-a716-446655440000";
        let bound_qa = broker.handle_request(BrokerRequest {
            token: qa_tok.clone(),
            from: "dev".to_string(),
            command: BrokerCommand::BindProviderSession {
                provider_session_id: sid.to_string(),
            },
        });
        assert!(bound_qa.ok);
        let data = bound_qa.data.unwrap();
        assert_eq!(data["nodeId"], "qa");
        assert_eq!(data["floorId"], "floor-ground");
        assert_eq!(data["providerSessionId"], sid);
        assert_eq!(broker.provider_session_for_node("qa").as_deref(), Some(sid));
        assert_eq!(broker.provider_session_for_node("dev"), None);

        // Binding the same session ID on `dev` removes stale association from `qa`.
        let bound_dev = broker.handle_request(BrokerRequest {
            token: dev_tok,
            from: String::new(),
            command: BrokerCommand::BindProviderSession {
                provider_session_id: sid.to_string(),
            },
        });
        assert!(bound_dev.ok);
        assert_eq!(broker.provider_session_for_node("qa"), None);
        assert_eq!(broker.provider_session_for_node("dev").as_deref(), Some(sid));

        let events = received.lock().unwrap().clone();
        assert_eq!(events.len(), 2);
        assert_eq!(
            events[0],
            ProviderSessionBoundEvent {
                project_root: root.clone(),
                floor_id: "floor-ground".to_string(),
                node_id: "qa".to_string(),
                provider_session_id: sid.to_string(),
            }
        );
        assert_eq!(
            events[1],
            ProviderSessionBoundEvent {
                project_root: root,
                floor_id: "floor-ground".to_string(),
                node_id: "dev".to_string(),
                provider_session_id: sid.to_string(),
            }
        );

        // Revoking token clears provider_sessions entry.
        broker.revoke_node_token("dev");
        assert!(broker.provider_sessions().is_empty());
    }
}
