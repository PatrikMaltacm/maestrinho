use std::io::BufRead;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MAX_IPC_MESSAGE_BYTES: usize = 1024 * 1024;
pub const DEFAULT_MAX_HOPS: u32 = 8;
pub const DEFAULT_MAX_MESSAGES_PER_MINUTE: usize = 30;
pub const BROKER_STATE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum BrokerError {
    #[error("não autorizado: {0}")]
    Unauthorized(String),
    #[error("acesso negado pela ACL de cabos: {0}")]
    AclDenied(String),
    #[error("payload inválido: {0}")]
    InvalidPayload(String),
    #[error("caminho inseguro ou inválido: {0}")]
    InvalidPath(String),
    #[error("recurso não encontrado: {0}")]
    NotFound(String),
    #[error("transição de estado inválida: {0}")]
    InvalidTransition(String),
    #[error("limite de saltos (maxHops) excedido: {0}")]
    MaxHopsExceeded(String),
    #[error("limite de taxa excedido: {0}")]
    RateLimited(String),
    #[error("fila pausada: {0}")]
    QueuePaused(String),
    #[error("estado do broker corrompido: {0}")]
    Corrupted(String),
    #[error("erro de I/O: {0}")]
    Io(String),
    #[error("erro de transporte IPC: {0}")]
    TransportFailed(String),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MessageType {
    Task,
    Handoff,
    Review,
    Blocked,
    Status,
    Note,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AckStatus {
    AwaitingApproval,
    Queued,
    Delivered,
    Acked,
    Done,
    Rejected,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AgentNodeStatus {
    Busy,
    Idle,
    WaitingInput,
    Blocked,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MessageEnvelope {
    pub id: String,
    pub floor_id: String,
    pub from: String,
    pub to: String,
    pub cable_id: String,
    #[serde(rename = "type")]
    pub message_type: MessageType,
    pub summary: String,
    pub artifact_path: String,
    pub thread_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_message_id: Option<String>,
    pub hop_count: u32,
    pub max_hops: u32,
    pub ack_status: AckStatus,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum BrokerCommand {
    Peers,
    Send {
        to: String,
        #[serde(rename = "type")]
        message_type: MessageType,
        summary: String,
        body: String,
        #[serde(default)]
        thread_id: Option<String>,
        #[serde(default)]
        parent_message_id: Option<String>,
    },
    Read {
        message_id: String,
    },
    Inbox {
        #[serde(default)]
        include_done: bool,
    },
    Ack {
        message_id: String,
        status: AckStatus,
    },
    UpdateStatus {
        status: AgentNodeStatus,
    },
    BindProviderSession {
        provider_session_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrokerRequest {
    pub token: String,
    pub from: String,
    #[serde(flatten)]
    pub command: BrokerCommand,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrokerResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<BrokerError>,
}

impl BrokerResponse {
    pub fn success(data: serde_json::Value) -> Self {
        Self {
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn failure(err: BrokerError) -> Self {
        Self {
            ok: false,
            data: None,
            error: Some(err),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "scope", content = "id", rename_all = "camelCase")]
pub enum PauseScope {
    Global,
    Floor(String),
    Cable(String),
}

/// Reads a single UTF-8 line capped at `max_bytes` to prevent memory exhaustion on IPC sockets/pipes.
/// Returns `Ok(None)` on clean EOF before any byte is read.
pub fn read_bounded_line(
    reader: &mut impl BufRead,
    max_bytes: usize,
) -> Result<Option<String>, BrokerError> {
    let mut buf = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .map_err(|err| BrokerError::TransportFailed(format!("falha ao ler IPC: {err}")))?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            break;
        }

        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let chunk = &available[..pos];
            if buf.len().saturating_add(chunk.len()) > max_bytes {
                reader.consume(pos + 1);
                return Err(BrokerError::InvalidPayload(format!(
                    "mensagem excede o limite de {max_bytes} bytes"
                )));
            }
            buf.extend_from_slice(chunk);
            reader.consume(pos + 1);
            break;
        }

        let len = available.len();
        if buf.len().saturating_add(len) > max_bytes {
            return Err(BrokerError::InvalidPayload(format!(
                "mensagem excede o limite de {max_bytes} bytes"
            )));
        }
        buf.extend_from_slice(available);
        reader.consume(len);
    }

    while buf.last() == Some(&b'\r') {
        buf.pop();
    }

    String::from_utf8(buf)
        .map(Some)
        .map_err(|err| BrokerError::InvalidPayload(format!("JSON UTF-8 inválido: {err}")))
}
