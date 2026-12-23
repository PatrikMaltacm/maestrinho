use std::fmt;
use std::io::{BufRead, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::broker::protocol::{
    read_bounded_line, AckStatus, AgentNodeStatus, BrokerCommand, BrokerError, BrokerRequest,
    MessageEnvelope, MessageType, MAX_IPC_MESSAGE_BYTES,
};
use crate::broker::transport::send_ipc_request;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const MCP_SERVER_NAME: &str = "maestrinho";
pub const MAX_MCP_BODY_BYTES: usize = 512 * 1024;
pub const DEFAULT_ASK_TIMEOUT_MS: u64 = 60_000;
pub const DEFAULT_ASK_POLL_MS: u64 = 200;
pub const MIN_ASK_POLL_MS: u64 = 10;
const MAX_DERIVED_SUMMARY_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AskRequest {
    pub to: String,
    pub message_type: MessageType,
    pub summary: String,
    pub body: String,
    pub timeout_ms: u64,
    pub poll_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AskError {
    Broker(BrokerError),
    Timeout {
        timeout_ms: u64,
        sent_id: String,
        thread_id: String,
        to: String,
    },
    Protocol(String),
}

impl AskError {
    pub fn to_json(&self) -> Value {
        match self {
            Self::Broker(err) => serde_json::to_value(err)
                .unwrap_or_else(|_| json!({ "code": "brokerError", "message": err.to_string() })),
            Self::Timeout {
                timeout_ms,
                sent_id,
                thread_id,
                to,
            } => json!({
                "code": "timeout",
                "message": format!(
                    "tempo esgotado ({timeout_ms} ms) aguardando resposta de @{to} (sentId={sent_id}, threadId={thread_id})"
                ),
                "sentId": sent_id,
                "threadId": thread_id,
                "to": to,
            }),
            Self::Protocol(msg) => json!({
                "code": "protocol",
                "message": msg,
            }),
        }
    }
}

impl fmt::Display for AskError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Broker(err) => write!(f, "{err}"),
            Self::Timeout {
                timeout_ms,
                sent_id,
                thread_id,
                to,
            } => write!(
                f,
                "tempo esgotado ({timeout_ms} ms) aguardando resposta de @{to} (sentId={sent_id}, threadId={thread_id})"
            ),
            Self::Protocol(msg) => write!(f, "{msg}"),
        }
    }
}

fn is_correlated_reply(
    candidate: &MessageEnvelope,
    sent_id: &str,
    sent_thread_id: &str,
    resolved_to: &str,
) -> bool {
    if candidate.id == sent_id || candidate.from != resolved_to {
        return false;
    }
    if matches!(
        candidate.ack_status,
        AckStatus::AwaitingApproval | AckStatus::Rejected | AckStatus::Done
    ) {
        return false;
    }
    candidate.parent_message_id.as_deref() == Some(sent_id)
        || (!sent_thread_id.is_empty() && candidate.thread_id == sent_thread_id)
}

/// Sends a message to an authorized peer (by readable name or nodeId), polls the inbox for a
/// correlated reply (`parentMessageId == sent_id` or matching `threadId`), reads the Blackboard
/// markdown body, and sends `ack done` on the reply.
pub fn execute_ask<C: BrokerClient>(client: &C, req: AskRequest) -> Result<Value, AskError> {
    let sent_value = client
        .call(BrokerCommand::Send {
            to: req.to,
            message_type: req.message_type,
            summary: req.summary,
            body: req.body,
            thread_id: None,
            parent_message_id: None,
        })
        .map_err(AskError::Broker)?;

    let sent_envelope: MessageEnvelope = serde_json::from_value(sent_value)
        .map_err(|err| AskError::Protocol(format!("resposta inesperada de 'send': {err}")))?;
    let sent_id = sent_envelope.id.clone();
    let sent_thread_id = sent_envelope.thread_id.clone();
    let resolved_to = sent_envelope.to.clone();

    let poll = req.poll_ms.max(MIN_ASK_POLL_MS);
    let deadline = Instant::now() + Duration::from_millis(req.timeout_ms);

    loop {
        let inbox_value = client
            .call(BrokerCommand::Inbox {
                include_done: false,
            })
            .map_err(AskError::Broker)?;

        let messages: Vec<MessageEnvelope> = inbox_value
            .get("messages")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| serde_json::from_value::<MessageEnvelope>(item.clone()).ok())
                    .collect()
            })
            .unwrap_or_default();

        if let Some(matched) = messages
            .into_iter()
            .find(|m| is_correlated_reply(m, &sent_id, &sent_thread_id, &resolved_to))
        {
            let reply_id = matched.id.clone();
            let read_value = client
                .call(BrokerCommand::Read {
                    message_id: reply_id.clone(),
                })
                .map_err(AskError::Broker)?;

            let mut reply_envelope: MessageEnvelope = read_value
                .get("envelope")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or(matched);
            let content = read_value
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();

            let ack_value = client
                .call(BrokerCommand::Ack {
                    message_id: reply_id,
                    status: AckStatus::Done,
                })
                .map_err(AskError::Broker)?;

            if let Ok(updated) = serde_json::from_value::<MessageEnvelope>(ack_value) {
                reply_envelope = updated;
            } else {
                reply_envelope.ack_status = AckStatus::Done;
            }

            return Ok(json!({
                "sent": sent_envelope,
                "reply": reply_envelope,
                "content": content,
            }));
        }

        let now = Instant::now();
        if now >= deadline {
            return Err(AskError::Timeout {
                timeout_ms: req.timeout_ms,
                sent_id,
                thread_id: sent_thread_id,
                to: resolved_to,
            });
        }
        let remaining = deadline.saturating_duration_since(now);
        thread::sleep(Duration::from_millis(poll).min(remaining));
    }
}

pub const JSONRPC_PARSE_ERROR: i64 = -32700;
pub const JSONRPC_INVALID_REQUEST: i64 = -32600;
pub const JSONRPC_METHOD_NOT_FOUND: i64 = -32601;
pub const JSONRPC_INVALID_PARAMS: i64 = -32602;

pub trait BrokerClient: Send + Sync {
    fn node_id(&self) -> &str;
    fn call(&self, command: BrokerCommand) -> Result<Value, BrokerError>;
}

#[derive(Clone)]
pub struct IpcBrokerClient {
    node_id: String,
    ipc_addr: String,
    token: String,
}

impl fmt::Debug for IpcBrokerClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IpcBrokerClient")
            .field("node_id", &self.node_id)
            .field("ipc_addr", &self.ipc_addr)
            .field("token", &"[REDACTED]")
            .finish()
    }
}

impl IpcBrokerClient {
    pub fn new(node_id: String, ipc_addr: String, token: String) -> Self {
        Self {
            node_id,
            ipc_addr,
            token,
        }
    }

    pub fn from_env() -> Result<Self, String> {
        let node_id = read_required_env("MAESTRINHO_NODE_ID")?;
        let ipc_addr = read_required_env("MAESTRINHO_IPC_ADDR")?;
        let token = read_required_env("MAESTRINHO_TOKEN")?;
        Ok(Self::new(node_id, ipc_addr, token))
    }
}

impl BrokerClient for IpcBrokerClient {
    fn node_id(&self) -> &str {
        &self.node_id
    }

    fn call(&self, command: BrokerCommand) -> Result<Value, BrokerError> {
        let request = BrokerRequest {
            token: self.token.clone(),
            from: self.node_id.clone(),
            command,
        };
        let response = send_ipc_request(&self.ipc_addr, &request)?;
        if response.ok {
            Ok(response.data.unwrap_or(Value::Null))
        } else {
            Err(response.error.unwrap_or_else(|| {
                BrokerError::TransportFailed("resposta de erro vazia".to_string())
            }))
        }
    }
}

fn read_required_env(name: &str) -> Result<String, String> {
    match std::env::var(name) {
        Ok(value) if !value.trim().is_empty() => Ok(value),
        _ => Err(format!(
            "variável de ambiente obrigatória ausente ou vazia: {name}"
        )),
    }
}

/// Builds a token-free `mcp_config.json` snippet compatible with agy, Claude Code, and Codex.
/// Credentials (`MAESTRINHO_*`) are inherited dynamically from the PTY environment.
pub fn build_mcp_config_snippet(binary_path: &Path) -> Value {
    json!({
        "mcpServers": {
            MCP_SERVER_NAME: {
                "command": binary_path.to_string_lossy().into_owned(),
                "args": []
            }
        }
    })
}

/// Builds separate argv items for `agy mcp add` so Windows paths with spaces/accents remain intact.
pub fn build_agy_mcp_add_args(binary_path: &Path) -> Vec<String> {
    vec![
        "mcp".to_string(),
        "add".to_string(),
        MCP_SERVER_NAME.to_string(),
        binary_path.to_string_lossy().into_owned(),
    ]
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "list_peers",
            "description": "Lista os nós autorizados para comunicação pela ACL de cabos do Floor ativo, incluindo title (nome legível), kind, status, nodeId, cableId, bidirectional e manualGate.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "send_message",
            "description": "Envia uma mensagem estruturada pelo Message Broker (corpo salvo no Blackboard Markdown, limite de 512 KiB). Aceita nome legível (title) ou nodeId de um peer autorizado.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": { "type": "string", "description": "Nome legível (title) ou nodeId do destinatário autorizado." },
                    "type": {
                        "type": "string",
                        "enum": ["task", "handoff", "review", "blocked", "status", "note"]
                    },
                    "summary": { "type": "string", "description": "Resumo curto de 1 linha (opcional; derivado do corpo se omitido)." },
                    "body": { "type": "string", "description": "Conteúdo Markdown completo (máx. 512 KiB)." },
                    "threadId": { "type": "string" },
                    "parentMessageId": { "type": "string" }
                },
                "required": ["to", "type"],
                "additionalProperties": false
            }
        },
        {
            "name": "ask_peer",
            "description": "Envia uma mensagem para um peer autorizado (por nome legível ou nodeId), aguarda uma resposta correlacionada (parentMessageId ou mesma threadId), lê o conteúdo Markdown e envia ack done automaticamente.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": { "type": "string", "description": "Nome legível (title) ou nodeId do destinatário autorizado." },
                    "body": { "type": "string", "description": "Conteúdo Markdown completo da pergunta ou tarefa (máx. 512 KiB)." },
                    "summary": { "type": "string", "description": "Resumo curto de 1 linha (opcional; derivado do corpo se omitido)." },
                    "type": {
                        "type": "string",
                        "enum": ["task", "handoff", "review", "blocked", "status", "note"],
                        "description": "Tipo da mensagem (padrão: task)."
                    },
                    "timeoutMs": { "type": "integer", "minimum": 0, "description": "Timeout em ms aguardando resposta (padrão: 60000)." },
                    "pollMs": { "type": "integer", "minimum": 1, "description": "Intervalo de polling em ms (padrão: 200)." }
                },
                "required": ["to", "body"],
                "additionalProperties": false
            }
        },
        {
            "name": "read_inbox",
            "description": "Lista as mensagens destinadas ao nó atual.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "includeDone": { "type": "boolean" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "read_message",
            "description": "Lê envelope e conteúdo completo no Blackboard de uma mensagem da qual o nó participa.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" }
                },
                "required": ["id"],
                "additionalProperties": false
            }
        },
        {
            "name": "ack_message",
            "description": "Confirma recebimento (acked) ou conclusão (done) de uma mensagem recebida.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "done": { "type": "boolean" }
                },
                "required": ["id"],
                "additionalProperties": false
            }
        },
        {
            "name": "update_status",
            "description": "Atualiza o status explícito deste nó no Broker (busy, idle, waiting_input ou blocked).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["busy", "idle", "waiting_input", "blocked"]
                    }
                },
                "required": ["status"],
                "additionalProperties": false
            }
        },
        {
            "name": "handoff_task",
            "description": "Atalho estruturado para passar uma tarefa adiante com type='handoff' no Blackboard Markdown. Aceita nome legível (title) ou nodeId de um peer autorizado.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": { "type": "string", "description": "Nome legível (title) ou nodeId do destinatário autorizado." },
                    "summary": { "type": "string" },
                    "body": { "type": "string" },
                    "threadId": { "type": "string" },
                    "parentMessageId": { "type": "string" }
                },
                "required": ["to", "summary", "body"],
                "additionalProperties": false
            }
        }
    ])
}

pub struct McpServer<C: BrokerClient> {
    client: C,
}

impl<C: BrokerClient> McpServer<C> {
    pub fn new(client: C) -> Self {
        Self { client }
    }

    pub fn handle_line(&self, line: &str) -> Option<Value> {
        let parsed: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(err) => {
                return Some(jsonrpc_error(
                    Value::Null,
                    JSONRPC_PARSE_ERROR,
                    format!("JSON inválido: {err}"),
                ));
            }
        };

        self.handle_value(parsed)
    }

    pub fn handle_value(&self, message: Value) -> Option<Value> {
        let Some(obj) = message.as_object() else {
            return Some(jsonrpc_error(
                Value::Null,
                JSONRPC_INVALID_REQUEST,
                "requisição JSON-RPC deve ser um objeto",
            ));
        };

        let id = match obj.get("id") {
            None => None,
            Some(v) if v.is_string() || v.is_number() || v.is_null() => Some(v.clone()),
            Some(_) => {
                return Some(jsonrpc_error(
                    Value::Null,
                    JSONRPC_INVALID_REQUEST,
                    "campo 'id' inválido",
                ));
            }
        };

        let version_ok = obj.get("jsonrpc").and_then(Value::as_str) == Some("2.0");
        let Some(method) = obj.get("method").and_then(Value::as_str) else {
            return Some(jsonrpc_error(
                id.unwrap_or(Value::Null),
                JSONRPC_INVALID_REQUEST,
                "campo 'method' obrigatório ausente ou inválido",
            ));
        };
        if !version_ok {
            return Some(jsonrpc_error(
                id.unwrap_or(Value::Null),
                JSONRPC_INVALID_REQUEST,
                "campo 'jsonrpc' deve ser '2.0'",
            ));
        }

        // Notifications omit `id` and must never emit a response frame.
        if id.is_none() {
            return None;
        }
        let response_id = id.unwrap_or(Value::Null);
        let params = obj.get("params");

        match method {
            "initialize" => Some(jsonrpc_result(
                response_id,
                json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": MCP_SERVER_NAME,
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            )),
            "ping" => Some(jsonrpc_result(response_id, json!({}))),
            "tools/list" => Some(jsonrpc_result(
                response_id,
                json!({ "tools": mcp_tool_definitions() }),
            )),
            "tools/call" => Some(self.handle_tool_call(response_id, params)),
            other => Some(jsonrpc_error(
                response_id,
                JSONRPC_METHOD_NOT_FOUND,
                format!("método desconhecido: '{other}'"),
            )),
        }
    }

    pub fn serve_stdio<R: BufRead, W: Write>(
        &self,
        reader: &mut R,
        writer: &mut W,
    ) -> Result<(), String> {
        loop {
            match read_bounded_line(reader, MAX_IPC_MESSAGE_BYTES) {
                Ok(None) => return Ok(()),
                Ok(Some(line)) => {
                    if line.trim().is_empty() {
                        continue;
                    }
                    if let Some(response) = self.handle_line(&line) {
                        write_json_line(writer, &response)?;
                    }
                }
                Err(err) => {
                    let response = jsonrpc_error(
                        Value::Null,
                        JSONRPC_INVALID_REQUEST,
                        err.to_string(),
                    );
                    let _ = write_json_line(writer, &response);
                    return Err(err.to_string());
                }
            }
        }
    }

    fn handle_tool_call(&self, response_id: Value, params: Option<&Value>) -> Value {
        let Some(params_obj) = params.and_then(Value::as_object) else {
            return jsonrpc_error(
                response_id,
                JSONRPC_INVALID_PARAMS,
                "params de 'tools/call' deve ser um objeto",
            );
        };

        let Some(tool_name) = params_obj
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        else {
            return jsonrpc_error(
                response_id,
                JSONRPC_INVALID_PARAMS,
                "campo 'name' obrigatório ausente em 'tools/call'",
            );
        };

        let empty_args = Map::new();
        let args = match params_obj.get("arguments") {
            None => &empty_args,
            Some(Value::Object(map)) => map,
            Some(_) => {
                return jsonrpc_error(
                    response_id,
                    JSONRPC_INVALID_PARAMS,
                    "campo 'arguments' deve ser um objeto",
                );
            }
        };

        if tool_name == "ask_peer" {
            let ask_req = match self.parse_ask_request(args) {
                Ok(req) => req,
                Err(msg) => return jsonrpc_error(response_id, JSONRPC_INVALID_PARAMS, msg),
            };
            return match execute_ask(&self.client, ask_req) {
                Ok(data) => {
                    let text =
                        serde_json::to_string_pretty(&data).unwrap_or_else(|_| data.to_string());
                    let mut result = json!({
                        "content": [{ "type": "text", "text": text }],
                        "isError": false
                    });
                    if data.is_object() {
                        if let Some(obj) = result.as_object_mut() {
                            obj.insert("structuredContent".to_string(), data);
                        }
                    }
                    jsonrpc_result(response_id, result)
                }
                Err(err) => {
                    let text = serde_json::to_string(&err.to_json())
                        .unwrap_or_else(|_| err.to_string());
                    jsonrpc_result(
                        response_id,
                        json!({
                            "content": [{ "type": "text", "text": text }],
                            "isError": true
                        }),
                    )
                }
            };
        }

        let command = match self.parse_tool_command(tool_name, args) {
            Ok(cmd) => cmd,
            Err(msg) => {
                return jsonrpc_error(response_id, JSONRPC_INVALID_PARAMS, msg);
            }
        };

        match self.client.call(command) {
            Ok(data) => {
                let text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| data.to_string());
                let mut result = json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": false
                });
                if data.is_object() {
                    if let Some(obj) = result.as_object_mut() {
                        obj.insert("structuredContent".to_string(), data);
                    }
                }
                jsonrpc_result(response_id, result)
            }
            Err(err) => {
                let text = serde_json::to_string(&err).unwrap_or_else(|_| err.to_string());
                jsonrpc_result(
                    response_id,
                    json!({
                        "content": [{ "type": "text", "text": text }],
                        "isError": true
                    }),
                )
            }
        }
    }

    fn parse_ask_request(&self, args: &Map<String, Value>) -> Result<AskRequest, String> {
        let to = require_non_empty_string(args, "to")?;
        let body = require_string(args, "body")?;
        validate_body_size(&body)?;
        let message_type = match optional_non_empty_string(args, "type")? {
            Some(raw) => parse_message_type(&raw)?,
            None => MessageType::Task,
        };
        let summary = match optional_string(args, "summary")? {
            Some(s) if !s.trim().is_empty() => s,
            Some(_) => return Err("campo 'summary' não pode ser vazio".to_string()),
            None => derive_summary(&body, message_type, self.client.node_id()),
        };
        let timeout_ms = optional_u64(args, "timeoutMs")?.unwrap_or(DEFAULT_ASK_TIMEOUT_MS);
        let poll_ms = optional_u64(args, "pollMs")?.unwrap_or(DEFAULT_ASK_POLL_MS);
        Ok(AskRequest {
            to,
            message_type,
            summary,
            body,
            timeout_ms,
            poll_ms,
        })
    }

    fn parse_tool_command(
        &self,
        name: &str,
        args: &Map<String, Value>,
    ) -> Result<BrokerCommand, String> {
        match name {
            "list_peers" => Ok(BrokerCommand::Peers),
            "send_message" => {
                let to = require_non_empty_string(args, "to")?;
                let raw_type = require_non_empty_string(args, "type")?;
                let message_type = parse_message_type(&raw_type)?;
                let body = optional_string(args, "body")?.unwrap_or_default();
                validate_body_size(&body)?;
                let summary = match optional_string(args, "summary")? {
                    Some(s) if !s.trim().is_empty() => s,
                    Some(_) => return Err("campo 'summary' não pode ser vazio".to_string()),
                    None => derive_summary(&body, message_type, self.client.node_id()),
                };
                let thread_id = optional_non_empty_string(args, "threadId")?;
                let parent_message_id = optional_non_empty_string(args, "parentMessageId")?;
                Ok(BrokerCommand::Send {
                    to,
                    message_type,
                    summary,
                    body,
                    thread_id,
                    parent_message_id,
                })
            }
            "read_inbox" => {
                let include_done = optional_bool(args, "includeDone")?.unwrap_or(false);
                Ok(BrokerCommand::Inbox { include_done })
            }
            "read_message" => {
                let message_id = require_non_empty_string(args, "id")?;
                Ok(BrokerCommand::Read { message_id })
            }
            "ack_message" => {
                let message_id = require_non_empty_string(args, "id")?;
                let done = optional_bool(args, "done")?.unwrap_or(false);
                Ok(BrokerCommand::Ack {
                    message_id,
                    status: if done {
                        AckStatus::Done
                    } else {
                        AckStatus::Acked
                    },
                })
            }
            "update_status" => {
                let raw_status = require_non_empty_string(args, "status")?;
                let status = parse_agent_status(&raw_status)?;
                Ok(BrokerCommand::UpdateStatus { status })
            }
            "handoff_task" => {
                let to = require_non_empty_string(args, "to")?;
                let summary = require_non_empty_string(args, "summary")?;
                let body = require_string(args, "body")?;
                validate_body_size(&body)?;
                let thread_id = optional_non_empty_string(args, "threadId")?;
                let parent_message_id = optional_non_empty_string(args, "parentMessageId")?;
                Ok(BrokerCommand::Send {
                    to,
                    message_type: MessageType::Handoff,
                    summary,
                    body,
                    thread_id,
                    parent_message_id,
                })
            }
            other => Err(format!("tool desconhecida: '{other}'")),
        }
    }
}

fn write_json_line<W: Write>(writer: &mut W, value: &Value) -> Result<(), String> {
    let mut encoded = serde_json::to_vec(value)
        .map_err(|err| format!("falha ao serializar resposta MCP: {err}"))?;
    encoded.push(b'\n');
    writer
        .write_all(&encoded)
        .map_err(|err| format!("falha ao escrever resposta MCP: {err}"))?;
    writer
        .flush()
        .map_err(|err| format!("falha ao dar flush na resposta MCP: {err}"))
}

fn jsonrpc_result(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn require_string(args: &Map<String, Value>, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .ok_or_else(|| format!("campo obrigatório '{key}' deve ser string"))
}

fn require_non_empty_string(args: &Map<String, Value>, key: &str) -> Result<String, String> {
    let value = require_string(args, key)?;
    if value.trim().is_empty() {
        return Err(format!("campo obrigatório '{key}' não pode ser vazio"));
    }
    Ok(value)
}

fn optional_string(args: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(format!("campo '{key}' deve ser string")),
    }
}

fn optional_non_empty_string(
    args: &Map<String, Value>,
    key: &str,
) -> Result<Option<String>, String> {
    match optional_string(args, key)? {
        None => Ok(None),
        Some(s) if !s.trim().is_empty() => Ok(Some(s)),
        Some(_) => Err(format!("campo '{key}' não pode ser vazio")),
    }
}

fn optional_bool(args: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(format!("campo '{key}' deve ser booleano")),
    }
}

fn optional_u64(args: &Map<String, Value>, key: &str) -> Result<Option<u64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n
            .as_u64()
            .map(Some)
            .ok_or_else(|| format!("campo '{key}' deve ser inteiro >= 0")),
        Some(_) => Err(format!("campo '{key}' deve ser inteiro >= 0")),
    }
}

fn validate_body_size(body: &str) -> Result<(), String> {
    if body.len() > MAX_MCP_BODY_BYTES {
        return Err(format!(
            "campo 'body' excede o limite de {MAX_MCP_BODY_BYTES} bytes"
        ));
    }
    Ok(())
}

fn parse_message_type(raw: &str) -> Result<MessageType, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "task" => Ok(MessageType::Task),
        "handoff" => Ok(MessageType::Handoff),
        "review" => Ok(MessageType::Review),
        "blocked" => Ok(MessageType::Blocked),
        "status" => Ok(MessageType::Status),
        "note" => Ok(MessageType::Note),
        _ => Err(format!("tipo inválido '{raw}'")),
    }
}

fn parse_agent_status(raw: &str) -> Result<AgentNodeStatus, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "busy" => Ok(AgentNodeStatus::Busy),
        "idle" => Ok(AgentNodeStatus::Idle),
        "waiting_input" | "waitinginput" => Ok(AgentNodeStatus::WaitingInput),
        "blocked" => Ok(AgentNodeStatus::Blocked),
        _ => Err(format!("status inválido '{raw}'")),
    }
}

fn derive_summary(body: &str, message_type: MessageType, from: &str) -> String {
    let first_line = body
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let sanitized: String = first_line
        .chars()
        .filter(|ch| !ch.is_control())
        .take(MAX_DERIVED_SUMMARY_CHARS)
        .collect();
    let trimmed = sanitized.trim();
    if trimmed.is_empty() {
        let label = match message_type {
            MessageType::Task => "task",
            MessageType::Handoff => "handoff",
            MessageType::Review => "review",
            MessageType::Blocked => "blocked",
            MessageType::Status => "status",
            MessageType::Note => "note",
        };
        format!("{label} de @{from}")
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Cursor;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    use crate::broker::protocol::MessageEnvelope;
    use crate::broker::transport::BrokerServer;
    use crate::broker::{FloorTopology, MessageBroker};
    use crate::contracts::{CableEdge, CableKind, CanvasNode, NodeKind};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-mcp-{prefix}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    struct RecordingClient {
        node: String,
        commands: Mutex<Vec<BrokerCommand>>,
        fail_next: Mutex<Option<BrokerError>>,
    }

    impl RecordingClient {
        fn new(node: &str) -> Self {
            Self {
                node: node.to_string(),
                commands: Mutex::new(Vec::new()),
                fail_next: Mutex::new(None),
            }
        }
    }

    impl BrokerClient for RecordingClient {
        fn node_id(&self) -> &str {
            &self.node
        }

        fn call(&self, command: BrokerCommand) -> Result<Value, BrokerError> {
            if let Some(err) = self.fail_next.lock().unwrap().take() {
                return Err(err);
            }
            self.commands.lock().unwrap().push(command);
            Ok(json!({ "ok": true }))
        }
    }

    fn make_node(id: &str, title: &str) -> CanvasNode {
        CanvasNode {
            id: id.to_string(),
            title: title.to_string(),
            kind: NodeKind::Agent,
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 200.0,
            provider: None,
            content_ref: None,
            role_id: None,
            metadata: Default::default(),
        }
    }

    #[test]
    fn mcp_contract_handles_lifecycle_errors_and_all_seven_tools() {
        let server = McpServer::new(RecordingClient::new("qa"));

        // Invalid JSON -> -32700
        let parse_err = server.handle_line("{bad").expect("parse error");
        assert_eq!(parse_err["error"]["code"], JSONRPC_PARSE_ERROR);

        // Initialize
        let init = server
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {}
            }))
            .expect("init response");
        assert_eq!(init["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
        assert_eq!(init["result"]["serverInfo"]["name"], "maestrinho");
        assert!(init["result"]["capabilities"]["tools"].is_object());

        // Notification emits no response
        assert!(server
            .handle_value(json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }))
            .is_none());

        // Ping
        let ping = server
            .handle_value(json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }))
            .expect("ping");
        assert_eq!(ping["result"], json!({}));

        // tools/list exposes all 8 tools
        let list = server
            .handle_value(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }))
            .expect("tools/list");
        let names: Vec<&str> = list["result"]["tools"]
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            names,
            vec![
                "list_peers",
                "send_message",
                "ask_peer",
                "read_inbox",
                "read_message",
                "ack_message",
                "update_status",
                "handoff_task",
            ]
        );

        // Unknown method -> -32601
        let unknown = server
            .handle_value(json!({ "jsonrpc": "2.0", "id": 4, "method": "foo/bar" }))
            .expect("method not found");
        assert_eq!(unknown["error"]["code"], JSONRPC_METHOD_NOT_FOUND);

        // Invalid params & oversized body -> -32602
        let bad_params = server
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "send_message", "arguments": { "to": "dev", "type": "task", "body": "a".repeat(MAX_MCP_BODY_BYTES + 1) } }
            }))
            .expect("oversized");
        assert_eq!(bad_params["error"]["code"], JSONRPC_INVALID_PARAMS);

        // Call every tool cleanly via stdio framing
        let calls = [
            json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": { "name": "list_peers", "arguments": {} } }),
            json!({ "jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": { "name": "send_message", "arguments": { "to": "dev", "type": "review", "body": "Primeira linha café\ndetalhes" } } }),
            json!({ "jsonrpc": "2.0", "id": 12, "method": "tools/call", "params": { "name": "read_inbox", "arguments": { "includeDone": true } } }),
            json!({ "jsonrpc": "2.0", "id": 13, "method": "tools/call", "params": { "name": "read_message", "arguments": { "id": "msg-1" } } }),
            json!({ "jsonrpc": "2.0", "id": 14, "method": "tools/call", "params": { "name": "ack_message", "arguments": { "id": "msg-1", "done": true } } }),
            json!({ "jsonrpc": "2.0", "id": 15, "method": "tools/call", "params": { "name": "update_status", "arguments": { "status": "waiting_input" } } }),
            json!({ "jsonrpc": "2.0", "id": 16, "method": "tools/call", "params": { "name": "handoff_task", "arguments": { "to": "dev", "summary": "Implementar X", "body": "Detalhes MD" } } }),
        ];
        let input = calls
            .iter()
            .map(|c| c.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        let mut cursor = Cursor::new(input.as_bytes());
        let mut out = Vec::new();
        server.serve_stdio(&mut cursor, &mut out).expect("serve stdio");
        let out_str = String::from_utf8(out).expect("utf8");
        assert_eq!(out_str.lines().count(), 7);

        let recorded = server.client.commands.lock().unwrap();
        assert_eq!(recorded.len(), 7);
        assert!(matches!(recorded[0], BrokerCommand::Peers));
        assert!(matches!(
            &recorded[1],
            BrokerCommand::Send { message_type: MessageType::Review, summary, .. } if summary == "Primeira linha café"
        ));
        assert!(matches!(recorded[2], BrokerCommand::Inbox { include_done: true }));
        assert!(matches!(&recorded[3], BrokerCommand::Read { message_id } if message_id == "msg-1"));
        assert!(matches!(recorded[4], BrokerCommand::Ack { status: AckStatus::Done, .. }));
        assert!(matches!(recorded[5], BrokerCommand::UpdateStatus { status: AgentNodeStatus::WaitingInput }));
        assert!(matches!(
            &recorded[6],
            BrokerCommand::Send { message_type: MessageType::Handoff, summary, .. } if summary == "Implementar X"
        ));

        // Broker errors surface as isError: true
        *server.client.fail_next.lock().unwrap() =
            Some(BrokerError::AclDenied("sem cabo".to_string()));
        let acl_resp = server
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": { "name": "list_peers", "arguments": {} }
            }))
            .expect("acl err");
        assert_eq!(acl_resp["result"]["isError"], true);
    }

    #[test]
    fn config_helpers_preserve_windows_paths_and_omit_static_tokens() {
        let bin = Path::new(r"C:\Users\USUÁRIO\Área Café\maestrinho-mcp.exe");
        let snippet = build_mcp_config_snippet(bin);
        let serialized = snippet.to_string();
        assert_eq!(
            snippet["mcpServers"]["maestrinho"]["command"],
            r"C:\Users\USUÁRIO\Área Café\maestrinho-mcp.exe"
        );
        assert_eq!(snippet["mcpServers"]["maestrinho"]["args"], json!([]));
        assert!(snippet["mcpServers"]["maestrinho"].get("env").is_none());
        assert!(!serialized.contains("MAESTRINHO_TOKEN"));

        let agy_args = build_agy_mcp_add_args(bin);
        assert_eq!(
            agy_args,
            vec![
                "mcp",
                "add",
                "maestrinho",
                r"C:\Users\USUÁRIO\Área Café\maestrinho-mcp.exe"
            ]
        );
    }

    #[test]
    fn mcp_e2e_roundtrip_over_real_broker_named_pipe() {
        let dir = TempDirGuard::new("Área Café");
        let project_root = dir.0.to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::default());
        broker
            .sync_topology(FloorTopology {
                project_root: project_root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: project_root,
                nodes: vec![make_node("qa", "QA"), make_node("dev", "Dev")],
                edges: vec![CableEdge {
                    id: "edge-qa-dev".to_string(),
                    source_node_id: "qa".to_string(),
                    target_node_id: "dev".to_string(),
                    kind: CableKind::Data,
                    label: None,
                    enabled: true,
                    bidirectional: true,
                    manual_gate: false,
                }],
            })
            .expect("sync");

        let qa_token = broker.issue_node_token("qa", "floor-ground").expect("qa token");
        let dev_token = broker.issue_node_token("dev", "floor-ground").expect("dev token");
        let mut pipe_server = BrokerServer::start(Arc::clone(&broker)).expect("start pipe");
        let ipc_addr = pipe_server.ipc_addr().to_string();

        let qa_mcp = McpServer::new(IpcBrokerClient::new(
            "qa".to_string(),
            ipc_addr.clone(),
            qa_token.clone(),
        ));
        let dev_mcp = McpServer::new(IpcBrokerClient::new(
            "dev".to_string(),
            ipc_addr.clone(),
            dev_token,
        ));

        // Debug representation must never leak token.
        assert!(!format!("{:?}", qa_mcp.client).contains(&qa_token));

        let peers = qa_mcp
            .handle_value(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "list_peers" } }))
            .expect("peers");
        assert_eq!(peers["result"]["isError"], false);
        assert_eq!(peers["result"]["structuredContent"]["peers"][0]["nodeId"], "dev");

        let handoff = qa_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "handoff_task",
                    "arguments": { "to": "dev", "summary": "Fix Área Café", "body": "Corpo detalhado 🚀" }
                }
            }))
            .expect("handoff");
        assert_eq!(handoff["result"]["isError"], false);
        let env: MessageEnvelope = serde_json::from_value(
            handoff["result"]["structuredContent"].clone(),
        )
        .expect("envelope");

        let inbox = dev_mcp
            .handle_value(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "read_inbox" } }))
            .expect("inbox");
        assert_eq!(inbox["result"]["structuredContent"]["messages"][0]["id"], env.id);

        let read_msg = dev_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "read_message", "arguments": { "id": env.id } }
            }))
            .expect("read_message");
        assert!(read_msg["result"]["structuredContent"]["content"]
            .as_str()
            .expect("content")
            .contains("Corpo detalhado 🚀"));

        let ack = dev_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "ack_message", "arguments": { "id": env.id, "done": true } }
            }))
            .expect("ack");
        assert_eq!(ack["result"]["structuredContent"]["ackStatus"], "done");

        let status = dev_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "update_status", "arguments": { "status": "idle" } }
            }))
            .expect("status");
        assert_eq!(status["result"]["structuredContent"]["status"], "idle");

        pipe_server.stop();
    }

    #[test]
    fn ask_peer_mock_correlates_by_parent_message_id_reads_and_acks_done() {
        struct ScriptedAskClient {
            calls: Mutex<Vec<BrokerCommand>>,
            inbox_polls: Mutex<usize>,
        }

        impl BrokerClient for ScriptedAskClient {
            fn node_id(&self) -> &str {
                "qa"
            }

            fn call(&self, command: BrokerCommand) -> Result<Value, BrokerError> {
                self.calls.lock().unwrap().push(command.clone());
                match command {
                    BrokerCommand::Send { to, .. } => {
                        assert_eq!(to, "Dev Café");
                        Ok(json!({
                            "id": "msg-q1",
                            "floorId": "floor-ground",
                            "from": "qa",
                            "to": "node-dev",
                            "cableId": "edge-1",
                            "type": "task",
                            "summary": "pergunta",
                            "artifactPath": ".maestrinho/messages/msg-q1.md",
                            "threadId": "thr-q1",
                            "hopCount": 0,
                            "maxHops": 8,
                            "ackStatus": "queued",
                            "createdAt": "2026-01-01T00:00:00Z",
                            "updatedAt": "2026-01-01T00:00:00Z"
                        }))
                    }
                    BrokerCommand::Inbox { .. } => {
                        let mut polls = self.inbox_polls.lock().unwrap();
                        *polls += 1;
                        if *polls == 1 {
                            Ok(json!({ "messages": [] }))
                        } else {
                            // Unrelated message + correlated reply via parentMessageId (even with different threadId).
                            Ok(json!({
                                "messages": [
                                    {
                                        "id": "msg-other",
                                        "floorId": "floor-ground",
                                        "from": "node-dev",
                                        "to": "qa",
                                        "cableId": "edge-1",
                                        "type": "note",
                                        "summary": "ruido",
                                        "artifactPath": ".maestrinho/messages/msg-other.md",
                                        "threadId": "thr-other",
                                        "hopCount": 0,
                                        "maxHops": 8,
                                        "ackStatus": "queued",
                                        "createdAt": "2026-01-01T00:00:01Z",
                                        "updatedAt": "2026-01-01T00:00:01Z"
                                    },
                                    {
                                        "id": "msg-a1",
                                        "floorId": "floor-ground",
                                        "from": "node-dev",
                                        "to": "qa",
                                        "cableId": "edge-1",
                                        "type": "review",
                                        "summary": "resposta certa",
                                        "artifactPath": ".maestrinho/messages/msg-a1.md",
                                        "threadId": "thr-custom",
                                        "parentMessageId": "msg-q1",
                                        "hopCount": 1,
                                        "maxHops": 8,
                                        "ackStatus": "queued",
                                        "createdAt": "2026-01-01T00:00:02Z",
                                        "updatedAt": "2026-01-01T00:00:02Z"
                                    }
                                ]
                            }))
                        }
                    }
                    BrokerCommand::Read { message_id } => {
                        assert_eq!(message_id, "msg-a1");
                        Ok(json!({
                            "envelope": {
                                "id": "msg-a1",
                                "floorId": "floor-ground",
                                "from": "node-dev",
                                "to": "qa",
                                "cableId": "edge-1",
                                "type": "review",
                                "summary": "resposta certa",
                                "artifactPath": ".maestrinho/messages/msg-a1.md",
                                "threadId": "thr-custom",
                                "parentMessageId": "msg-q1",
                                "hopCount": 1,
                                "maxHops": 8,
                                "ackStatus": "queued",
                                "createdAt": "2026-01-01T00:00:02Z",
                                "updatedAt": "2026-01-01T00:00:02Z"
                            },
                            "content": "Tudo pronto!"
                        }))
                    }
                    BrokerCommand::Ack { message_id, status } => {
                        assert_eq!(message_id, "msg-a1");
                        assert_eq!(status, AckStatus::Done);
                        Ok(json!({
                            "id": "msg-a1",
                            "floorId": "floor-ground",
                            "from": "node-dev",
                            "to": "qa",
                            "cableId": "edge-1",
                            "type": "review",
                            "summary": "resposta certa",
                            "artifactPath": ".maestrinho/messages/msg-a1.md",
                            "threadId": "thr-custom",
                            "parentMessageId": "msg-q1",
                            "hopCount": 1,
                            "maxHops": 8,
                            "ackStatus": "done",
                            "createdAt": "2026-01-01T00:00:02Z",
                            "updatedAt": "2026-01-01T00:00:03Z"
                        }))
                    }
                    other => panic!("unexpected command: {other:?}"),
                }
            }
        }

        let server = McpServer::new(ScriptedAskClient {
            calls: Mutex::new(Vec::new()),
            inbox_polls: Mutex::new(0),
        });
        let resp = server
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 77,
                "method": "tools/call",
                "params": {
                    "name": "ask_peer",
                    "arguments": {
                        "to": "Dev Café",
                        "body": "Pode revisar?",
                        "timeoutMs": 500,
                        "pollMs": 10
                    }
                }
            }))
            .expect("ask_peer response");
        assert_eq!(resp["result"]["isError"], false);
        assert_eq!(resp["result"]["structuredContent"]["sent"]["id"], "msg-q1");
        assert_eq!(resp["result"]["structuredContent"]["reply"]["id"], "msg-a1");
        assert_eq!(
            resp["result"]["structuredContent"]["reply"]["ackStatus"],
            "done"
        );
        assert_eq!(
            resp["result"]["structuredContent"]["content"],
            "Tudo pronto!"
        );
    }

    #[test]
    fn ask_peer_e2e_over_named_pipe_supports_names_ambiguity_and_timeout() {
        let dir = TempDirGuard::new("ask-e2e");
        let project_root = dir.0.to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::default());
        broker
            .sync_topology(FloorTopology {
                project_root: project_root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: project_root,
                nodes: vec![
                    make_node("n-qa", "QA"),
                    make_node("n-dev", "Dev Café"),
                    make_node("n-dup-1", "Helper"),
                    make_node("n-dup-2", "helper"),
                ],
                edges: vec![
                    CableEdge {
                        id: "e-dev".to_string(),
                        source_node_id: "n-qa".to_string(),
                        target_node_id: "n-dev".to_string(),
                        kind: CableKind::Data,
                        label: None,
                        enabled: true,
                        bidirectional: true,
                        manual_gate: false,
                    },
                    CableEdge {
                        id: "e-h1".to_string(),
                        source_node_id: "n-qa".to_string(),
                        target_node_id: "n-dup-1".to_string(),
                        kind: CableKind::Data,
                        label: None,
                        enabled: true,
                        bidirectional: true,
                        manual_gate: false,
                    },
                    CableEdge {
                        id: "e-h2".to_string(),
                        source_node_id: "n-qa".to_string(),
                        target_node_id: "n-dup-2".to_string(),
                        kind: CableKind::Data,
                        label: None,
                        enabled: true,
                        bidirectional: true,
                        manual_gate: false,
                    },
                ],
            })
            .expect("sync");

        let qa_token = broker.issue_node_token("n-qa", "floor-ground").expect("qa");
        let dev_token = broker.issue_node_token("n-dev", "floor-ground").expect("dev");
        let mut pipe_server = BrokerServer::start(Arc::clone(&broker)).expect("start pipe");
        let ipc_addr = pipe_server.ipc_addr().to_string();

        let qa_mcp = McpServer::new(IpcBrokerClient::new(
            "n-qa".to_string(),
            ipc_addr.clone(),
            qa_token,
        ));

        // 1. Ambiguous recipient surfaces isError: true with both nodeIds.
        let ambig = qa_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "ask_peer",
                    "arguments": { "to": "HELPER", "body": "oi", "timeoutMs": 100, "pollMs": 10 }
                }
            }))
            .expect("ambig");
        assert_eq!(ambig["result"]["isError"], true);
        let ambig_text = ambig["result"]["content"][0]["text"].as_str().unwrap();
        assert!(ambig_text.contains("n-dup-1"), "got: {ambig_text}");
        assert!(ambig_text.contains("n-dup-2"), "got: {ambig_text}");

        // 2. Timeout surfaces isError: true with sentId and threadId.
        let timed_out = qa_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "ask_peer",
                    "arguments": { "to": "dev café", "body": "sem resposta", "timeoutMs": 60, "pollMs": 15 }
                }
            }))
            .expect("timeout");
        assert_eq!(timed_out["result"]["isError"], true);
        let timeout_json: Value =
            serde_json::from_str(timed_out["result"]["content"][0]["text"].as_str().unwrap())
                .expect("timeout json");
        assert_eq!(timeout_json["code"], "timeout");
        assert!(timeout_json["sentId"].as_str().is_some());
        assert!(timeout_json["threadId"].as_str().is_some());

        // 3. Roundtrip: responder replies with parent_message_id using readable name "qa".
        let responder_addr = ipc_addr.clone();
        let responder = std::thread::spawn(move || {
            let dev = IpcBrokerClient::new("n-dev".to_string(), responder_addr, dev_token);
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if let Ok(inbox) = dev.call(BrokerCommand::Inbox { include_done: false }) {
                    if let Some(msg) = inbox["messages"]
                        .as_array()
                        .and_then(|arr| arr.iter().find(|m| m["summary"] == "Pergunta E2E"))
                    {
                        let parent_id = msg["id"].as_str().unwrap().to_string();
                        dev.call(BrokerCommand::Send {
                            to: "qa".to_string(),
                            message_type: MessageType::Review,
                            summary: "Resposta E2E".to_string(),
                            body: "Aprovado com sucesso 🚀".to_string(),
                            thread_id: None,
                            parent_message_id: Some(parent_id),
                        })
                        .expect("reply");
                        return;
                    }
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            panic!("responder never received question");
        });

        let ok = qa_mcp
            .handle_value(json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "ask_peer",
                    "arguments": {
                        "to": "dev café",
                        "summary": "Pergunta E2E",
                        "body": "Revisar PR #47",
                        "timeoutMs": 3000,
                        "pollMs": 20
                    }
                }
            }))
            .expect("ok");
        responder.join().expect("responder join");

        assert_eq!(ok["result"]["isError"], false, "unexpected error: {ok}");
        assert_eq!(ok["result"]["structuredContent"]["sent"]["to"], "n-dev");
        assert_eq!(
            ok["result"]["structuredContent"]["reply"]["from"],
            "n-dev"
        );
        assert_eq!(
            ok["result"]["structuredContent"]["reply"]["ackStatus"],
            "done"
        );
        assert!(ok["result"]["structuredContent"]["content"]
            .as_str()
            .unwrap()
            .contains("Aprovado com sucesso 🚀"));

        pipe_server.stop();
    }
}
