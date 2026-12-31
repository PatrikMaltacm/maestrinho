use std::fs::File;
use std::io::{IsTerminal, Read};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use maestrinho_lib::broker::mcp::{
    execute_ask, AskError, AskRequest, IpcBrokerClient, DEFAULT_ASK_POLL_MS,
    DEFAULT_ASK_TIMEOUT_MS, MIN_ASK_POLL_MS,
};
use maestrinho_lib::broker::protocol::{
    AckStatus, AgentNodeStatus, BrokerCommand, BrokerError, BrokerRequest, BrokerResponse,
    MessageEnvelope, MessageType,
};
use maestrinho_lib::broker::transport::send_ipc_request;

pub const MAX_BODY_FILE_BYTES: usize = 512 * 1024;
pub const MAX_HOOK_STDIN_BYTES: usize = 64 * 1024;
const DEFAULT_WAIT_TIMEOUT_MS: u64 = 30_000;
const DEFAULT_WAIT_POLL_MS: u64 = 200;
const MIN_WAIT_POLL_MS: u64 = MIN_ASK_POLL_MS;
const MAX_DERIVED_SUMMARY_CHARS: usize = 120;

pub const PROVIDER_SESSION_ENV_VARS: &[&str] = &[
    "ANTIGRAVITY_CONVERSATION_ID",
    "CLAUDE_SESSION_ID",
    "GEMINI_SESSION_ID",
    "CODEX_THREAD_ID",
    "OPENCODE_SESSION_ID",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HookProvider {
    Agy,
    Claude,
    Gemini,
    Codex,
    Opencode,
}

impl HookProvider {
    fn primary_env_var(self) -> &'static str {
        match self {
            HookProvider::Agy => "ANTIGRAVITY_CONVERSATION_ID",
            HookProvider::Claude => "CLAUDE_SESSION_ID",
            HookProvider::Gemini => "GEMINI_SESSION_ID",
            HookProvider::Codex => "CODEX_THREAD_ID",
            HookProvider::Opencode => "OPENCODE_SESSION_ID",
        }
    }
}

pub fn hook_stdout_for_provider(provider: Option<HookProvider>) -> &'static str {
    match provider {
        Some(HookProvider::Claude) => "",
        _ => "{}",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliEnv {
    pub node_id: String,
    pub ipc_addr: String,
    pub token: String,
}

impl CliEnv {
    pub fn from_process() -> Result<Self, String> {
        let node_id = read_required_env("MAESTRINHO_NODE_ID")?;
        let ipc_addr = read_required_env("MAESTRINHO_IPC_ADDR")?;
        let token = read_required_env("MAESTRINHO_TOKEN")?;
        Ok(Self {
            node_id,
            ipc_addr,
            token,
        })
    }

    pub fn from_process_for_session_bind() -> Result<Self, String> {
        let ipc_addr = read_required_env("MAESTRINHO_IPC_ADDR")?;
        let token = read_required_env("MAESTRINHO_TOKEN")?;
        let node_id = std::env::var("MAESTRINHO_NODE_ID")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_default();
        Ok(Self {
            node_id,
            ipc_addr,
            token,
        })
    }

    pub fn try_from_lookup<F>(lookup: &F) -> Option<Self>
    where
        F: Fn(&str) -> Option<String>,
    {
        let ipc_addr = lookup("MAESTRINHO_IPC_ADDR").filter(|v| !v.trim().is_empty())?;
        let token = lookup("MAESTRINHO_TOKEN").filter(|v| !v.trim().is_empty())?;
        let node_id = lookup("MAESTRINHO_NODE_ID")
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_default();
        Some(Self {
            node_id,
            ipc_addr,
            token,
        })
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliAction {
    Help,
    Peers,
    Send {
        to: String,
        message_type: MessageType,
        summary: Option<String>,
        body: Option<String>,
        file: Option<String>,
        thread_id: Option<String>,
        parent_message_id: Option<String>,
    },
    Ask {
        to: String,
        message_type: MessageType,
        summary: Option<String>,
        body: Option<String>,
        file: Option<String>,
        timeout_ms: u64,
        poll_ms: u64,
    },
    Read {
        message_id: String,
    },
    Inbox {
        include_done: bool,
    },
    WaitNext {
        timeout_ms: u64,
        poll_ms: u64,
    },
    Ack {
        message_id: String,
        done: bool,
    },
    Status {
        status: AgentNodeStatus,
    },
    HookSession {
        provider: Option<HookProvider>,
    },
    BindSession {
        session_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliArgs {
    pub json: bool,
    pub action: CliAction,
}

pub fn usage_text() -> &'static str {
    "maestrinho-cli — cliente A2A do Message Broker\n\
\n\
Uso:\n\
  maestrinho-cli [--json] peers\n\
  maestrinho-cli [--json] send --to <nome-ou-id> --type <task|handoff|review|blocked|status|note> [--summary <texto>] [--body <texto> | --file <md>] [--thread <id>] [--parent <id>]\n\
  maestrinho-cli [--json] ask <nome-ou-id> <mensagem> [--timeout <ms>] [--poll <ms>]\n\
  maestrinho-cli [--json] ask --to <nome-ou-id> [--type <tipo>] [--summary <texto>] [--body <texto> | --file <md>] [--timeout <ms>] [--poll <ms>]\n\
  maestrinho-cli [--json] read <id>\n\
  maestrinho-cli [--json] inbox [--include-done]\n\
  maestrinho-cli [--json] wait --next [--timeout <ms>] [--poll <ms>]\n\
  maestrinho-cli [--json] ack <id> [--done]\n\
  maestrinho-cli [--json] status <busy|idle|waiting_input|blocked>\n\
  maestrinho-cli hook-session [--provider <agy|claude|gemini|codex|opencode>]\n\
  maestrinho-cli [--json] bind-session <session-id>\n\
\n\
Variáveis de ambiente obrigatórias:\n\
  MAESTRINHO_NODE_ID, MAESTRINHO_IPC_ADDR, MAESTRINHO_TOKEN"
}

fn next_flag_value<'a>(
    flag: &str,
    iter: &mut impl Iterator<Item = &'a str>,
) -> Result<String, String> {
    match iter.next() {
        Some(value) if !value.is_empty() => Ok(value.to_string()),
        _ => Err(format!("flag '{flag}' exige um valor")),
    }
}

fn parse_message_type(raw: &str) -> Result<MessageType, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "task" => Ok(MessageType::Task),
        "handoff" => Ok(MessageType::Handoff),
        "review" => Ok(MessageType::Review),
        "blocked" => Ok(MessageType::Blocked),
        "status" => Ok(MessageType::Status),
        "note" => Ok(MessageType::Note),
        _ => Err(format!(
            "tipo inválido '{raw}' (use: task, handoff, review, blocked, status, note)"
        )),
    }
}

fn parse_agent_status(raw: &str) -> Result<AgentNodeStatus, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "busy" => Ok(AgentNodeStatus::Busy),
        "idle" => Ok(AgentNodeStatus::Idle),
        "waiting_input" | "waitinginput" => Ok(AgentNodeStatus::WaitingInput),
        "blocked" => Ok(AgentNodeStatus::Blocked),
        _ => Err(format!(
            "status inválido '{raw}' (use: busy, idle, waiting_input, blocked)"
        )),
    }
}

fn parse_hook_provider(raw: &str) -> Result<HookProvider, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "agy" => Ok(HookProvider::Agy),
        "claude" => Ok(HookProvider::Claude),
        "gemini" => Ok(HookProvider::Gemini),
        "codex" => Ok(HookProvider::Codex),
        "opencode" => Ok(HookProvider::Opencode),
        _ => Err(format!(
            "provider inválido '{raw}' (use: agy, claude, gemini, codex, opencode)"
        )),
    }
}

fn parse_u64_flag(flag: &str, raw: &str) -> Result<u64, String> {
    raw.trim()
        .parse::<u64>()
        .map_err(|_| format!("valor inválido para '{flag}': '{raw}' (esperado inteiro >= 0)"))
}

pub fn parse_cli_args(raw_args: &[String]) -> Result<CliArgs, String> {
    let mut json = false;
    let mut positional: Vec<&str> = Vec::with_capacity(raw_args.len());

    for arg in raw_args {
        if arg == "--json" {
            json = true;
        } else if arg == "--help" || arg == "-h" {
            return Ok(CliArgs {
                json,
                action: CliAction::Help,
            });
        } else {
            positional.push(arg.as_str());
        }
    }

    let Some((subcmd, rest)) = positional.split_first() else {
        return Err("subcomando obrigatório ausente (use --help)".to_string());
    };

    let action = match *subcmd {
        "peers" => {
            if !rest.is_empty() {
                return Err(format!("argumento inesperado para 'peers': '{}'", rest[0]));
            }
            CliAction::Peers
        }
        "send" => {
            let mut to: Option<String> = None;
            let mut message_type: Option<MessageType> = None;
            let mut summary: Option<String> = None;
            let mut body: Option<String> = None;
            let mut file: Option<String> = None;
            let mut thread_id: Option<String> = None;
            let mut parent_message_id: Option<String> = None;

            let mut iter = rest.iter().copied();
            while let Some(flag) = iter.next() {
                match flag {
                    "--to" => to = Some(next_flag_value(flag, &mut iter)?),
                    "--type" => {
                        let raw = next_flag_value(flag, &mut iter)?;
                        message_type = Some(parse_message_type(&raw)?);
                    }
                    "--summary" => summary = Some(next_flag_value(flag, &mut iter)?),
                    "--body" => body = Some(next_flag_value(flag, &mut iter)?),
                    "--file" => file = Some(next_flag_value(flag, &mut iter)?),
                    "--thread" => thread_id = Some(next_flag_value(flag, &mut iter)?),
                    "--parent" => parent_message_id = Some(next_flag_value(flag, &mut iter)?),
                    _ => return Err(format!("flag ou argumento desconhecido em 'send': '{flag}'")),
                }
            }

            if body.is_some() && file.is_some() {
                return Err("use apenas '--body' ou '--file', não ambos".to_string());
            }
            let Some(to) = to.filter(|s| !s.trim().is_empty()) else {
                return Err("flag obrigatória '--to <node>' ausente".to_string());
            };
            let Some(message_type) = message_type else {
                return Err("flag obrigatória '--type <tipo>' ausente".to_string());
            };
            if let Some(ref s) = summary {
                if s.trim().is_empty() {
                    return Err("'--summary' não pode ser vazio".to_string());
                }
            }

            CliAction::Send {
                to,
                message_type,
                summary,
                body,
                file,
                thread_id,
                parent_message_id,
            }
        }
        "ask" => {
            let mut to: Option<String> = None;
            let mut message_type = MessageType::Task;
            let mut summary: Option<String> = None;
            let mut body: Option<String> = None;
            let mut file: Option<String> = None;
            let mut timeout_ms = DEFAULT_ASK_TIMEOUT_MS;
            let mut poll_ms = DEFAULT_ASK_POLL_MS;
            let mut positional_args: Vec<String> = Vec::new();
            let mut after_double_dash = false;

            let mut iter = rest.iter().copied();
            while let Some(token) = iter.next() {
                if after_double_dash {
                    positional_args.push(token.to_string());
                    continue;
                }
                match token {
                    "--" => after_double_dash = true,
                    "--to" => {
                        if !positional_args.is_empty() {
                            return Err(
                                "não misture '<nome-ou-id>' posicional com '--to'".to_string()
                            );
                        }
                        to = Some(next_flag_value(token, &mut iter)?);
                    }
                    "--type" => {
                        let raw = next_flag_value(token, &mut iter)?;
                        message_type = parse_message_type(&raw)?;
                    }
                    "--summary" => summary = Some(next_flag_value(token, &mut iter)?),
                    "--body" => body = Some(next_flag_value(token, &mut iter)?),
                    "--file" => file = Some(next_flag_value(token, &mut iter)?),
                    "--timeout" => {
                        let raw = next_flag_value(token, &mut iter)?;
                        timeout_ms = parse_u64_flag(token, &raw)?;
                    }
                    "--poll" => {
                        let raw = next_flag_value(token, &mut iter)?;
                        poll_ms = parse_u64_flag(token, &raw)?.max(MIN_WAIT_POLL_MS);
                    }
                    other if other.starts_with('-') => {
                        return Err(format!("flag desconhecida em 'ask': '{other}'"));
                    }
                    value => positional_args.push(value.to_string()),
                }
            }

            if body.is_some() && file.is_some() {
                return Err("use apenas '--body' ou '--file', não ambos".to_string());
            }

            let mut pos_iter = positional_args.into_iter();
            if to.is_none() {
                to = pos_iter.next();
            } else if pos_iter.len() > 0 {
                return Err("não misture argumentos posicionais com '--to'".to_string());
            }

            if let Some(pos_msg) = pos_iter.next() {
                if body.is_some() || file.is_some() {
                    return Err(
                        "não misture '<mensagem>' posicional com '--body' ou '--file'".to_string(),
                    );
                }
                body = Some(pos_msg);
            }
            if let Some(extra) = pos_iter.next() {
                return Err(format!("argumento inesperado em 'ask': '{extra}'"));
            }

            let Some(to) = to.filter(|s| !s.trim().is_empty()) else {
                return Err(
                    "uso: maestrinho-cli ask <nome-ou-id> <mensagem> | ask --to <nome-ou-id> [--body <texto> | --file <md>] [--type <tipo>] [--summary <texto>] [--timeout <ms>] [--poll <ms>]"
                        .to_string(),
                );
            };
            if let Some(ref s) = summary {
                if s.trim().is_empty() {
                    return Err("'--summary' não pode ser vazio".to_string());
                }
            }
            if body.is_none() && file.is_none() && summary.is_none() {
                return Err(
                    "informe uma mensagem posicional, '--body <texto>' ou '--file <md>'".to_string(),
                );
            }

            CliAction::Ask {
                to,
                message_type,
                summary,
                body,
                file,
                timeout_ms,
                poll_ms,
            }
        }
        "read" => {
            if rest.len() != 1 || rest[0].trim().is_empty() {
                return Err("uso: maestrinho-cli read <id>".to_string());
            }
            CliAction::Read {
                message_id: rest[0].to_string(),
            }
        }
        "inbox" => {
            let mut include_done = false;
            for flag in rest {
                match *flag {
                    "--include-done" => include_done = true,
                    _ => return Err(format!("flag desconhecida em 'inbox': '{flag}'")),
                }
            }
            CliAction::Inbox { include_done }
        }
        "wait" => {
            let mut has_next = false;
            let mut timeout_ms = DEFAULT_WAIT_TIMEOUT_MS;
            let mut poll_ms = DEFAULT_WAIT_POLL_MS;

            let mut iter = rest.iter().copied();
            while let Some(flag) = iter.next() {
                match flag {
                    "--next" => has_next = true,
                    "--timeout" => {
                        let raw = next_flag_value(flag, &mut iter)?;
                        timeout_ms = parse_u64_flag(flag, &raw)?;
                    }
                    "--poll" => {
                        let raw = next_flag_value(flag, &mut iter)?;
                        let parsed = parse_u64_flag(flag, &raw)?;
                        poll_ms = parsed.max(MIN_WAIT_POLL_MS);
                    }
                    _ => return Err(format!("flag desconhecida em 'wait': '{flag}'")),
                }
            }
            if !has_next {
                return Err("uso: maestrinho-cli wait --next [--timeout <ms>] [--poll <ms>]".to_string());
            }
            CliAction::WaitNext { timeout_ms, poll_ms }
        }
        "ack" => {
            let mut message_id: Option<String> = None;
            let mut done = false;
            for arg in rest {
                match *arg {
                    "--done" => done = true,
                    other if other.starts_with('-') => {
                        return Err(format!("flag desconhecida em 'ack': '{other}'"));
                    }
                    id if message_id.is_none() => message_id = Some(id.to_string()),
                    other => {
                        return Err(format!("argumento inesperado em 'ack': '{other}'"));
                    }
                }
            }
            let Some(message_id) = message_id.filter(|s| !s.trim().is_empty()) else {
                return Err("uso: maestrinho-cli ack <id> [--done]".to_string());
            };
            CliAction::Ack { message_id, done }
        }
        "status" => {
            if rest.len() != 1 {
                return Err(
                    "uso: maestrinho-cli status <busy|idle|waiting_input|blocked>".to_string(),
                );
            }
            CliAction::Status {
                status: parse_agent_status(rest[0])?,
            }
        }
        "hook-session" => {
            let mut provider: Option<HookProvider> = None;
            let mut iter = rest.iter().copied();
            while let Some(arg) = iter.next() {
                if arg == "--provider" {
                    let raw = next_flag_value(arg, &mut iter)?;
                    provider = Some(parse_hook_provider(&raw)?);
                } else if let Some(raw) = arg.strip_prefix("--provider=") {
                    if raw.is_empty() {
                        return Err("flag '--provider' exige um valor".to_string());
                    }
                    provider = Some(parse_hook_provider(raw)?);
                } else {
                    return Err(format!(
                        "flag ou argumento desconhecido em 'hook-session': '{arg}'"
                    ));
                }
            }
            CliAction::HookSession { provider }
        }
        "bind-session" => {
            if rest.len() != 1 || rest[0].trim().is_empty() {
                return Err("uso: maestrinho-cli bind-session <session-id>".to_string());
            }
            CliAction::BindSession {
                session_id: rest[0].trim().to_string(),
            }
        }
        other => {
            return Err(format!(
                "subcomando desconhecido '{other}' (use --help para ver as opções)"
            ));
        }
    };

    Ok(CliArgs { json, action })
}

fn read_body_file(path: &str) -> Result<String, String> {
    let file_path = Path::new(path);
    let file = File::open(file_path)
        .map_err(|err| format!("falha ao abrir arquivo '{path}': {err}"))?;
    let mut bytes = Vec::new();
    file.take((MAX_BODY_FILE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("falha ao ler arquivo '{path}': {err}"))?;

    if bytes.len() > MAX_BODY_FILE_BYTES {
        return Err(format!(
            "arquivo '{path}' excede o limite de {MAX_BODY_FILE_BYTES} bytes"
        ));
    }

    String::from_utf8(bytes)
        .map_err(|err| format!("arquivo '{path}' não é UTF-8 válido: {err}"))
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
        let label = message_type_label(message_type);
        format!("{label} de @{from}")
    } else {
        trimmed.to_string()
    }
}

fn message_type_label(message_type: MessageType) -> &'static str {
    match message_type {
        MessageType::Task => "task",
        MessageType::Handoff => "handoff",
        MessageType::Review => "review",
        MessageType::Blocked => "blocked",
        MessageType::Status => "status",
        MessageType::Note => "note",
    }
}

fn ack_status_label(status: AckStatus) -> &'static str {
    match status {
        AckStatus::AwaitingApproval => "awaitingApproval",
        AckStatus::Queued => "queued",
        AckStatus::Delivered => "delivered",
        AckStatus::Acked => "acked",
        AckStatus::Done => "done",
        AckStatus::Rejected => "rejected",
    }
}

fn send_command(env: &CliEnv, command: BrokerCommand) -> Result<serde_json::Value, BrokerError> {
    let request = BrokerRequest {
        token: env.token.clone(),
        from: env.node_id.clone(),
        command,
    };
    let response: BrokerResponse = send_ipc_request(&env.ipc_addr, &request)?;
    if response.ok {
        Ok(response.data.unwrap_or(serde_json::Value::Null))
    } else {
        Err(response
            .error
            .unwrap_or_else(|| BrokerError::TransportFailed("resposta de erro vazia".to_string())))
    }
}

fn format_error(err: &BrokerError, json: bool) -> String {
    if json {
        serde_json::json!({ "ok": false, "error": err }).to_string()
    } else {
        format!("erro [{}]: {err}", error_code_label(err))
    }
}

fn error_code_label(err: &BrokerError) -> &'static str {
    match err {
        BrokerError::Unauthorized(_) => "unauthorized",
        BrokerError::AclDenied(_) => "aclDenied",
        BrokerError::InvalidPayload(_) => "invalidPayload",
        BrokerError::InvalidPath(_) => "invalidPath",
        BrokerError::NotFound(_) => "notFound",
        BrokerError::InvalidTransition(_) => "invalidTransition",
        BrokerError::MaxHopsExceeded(_) => "maxHopsExceeded",
        BrokerError::RateLimited(_) => "rateLimited",
        BrokerError::QueuePaused(_) => "queuePaused",
        BrokerError::Corrupted(_) => "corrupted",
        BrokerError::Io(_) => "io",
        BrokerError::TransportFailed(_) => "transportFailed",
    }
}

fn format_json_pretty(value: &serde_json::Value) -> Result<String, (i32, String)> {
    serde_json::to_string_pretty(value)
        .map_err(|err| (1, format!("erro ao serializar saída JSON: {err}")))
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PeerEntry {
    node_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    status: Option<String>,
    cable_id: String,
    #[serde(default)]
    bidirectional: bool,
    #[serde(default)]
    manual_gate: bool,
}

fn format_peer_line(p: &PeerEntry) -> String {
    let mut details = Vec::new();
    if let Some(ref kind) = p.kind {
        if !kind.trim().is_empty() {
            details.push(kind.as_str());
        }
    }
    if let Some(ref status) = p.status {
        if !status.trim().is_empty() {
            details.push(status.as_str());
        }
    }
    details.push(p.cable_id.as_str());
    details.push(if p.bidirectional {
        "bidirecional"
    } else {
        "direcional"
    });
    if p.manual_gate {
        details.push("gate manual");
    }

    let clean_title = p
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty() && *t != p.node_id.as_str());
    match clean_title {
        Some(title) => format!("{title} (@{}, {})", p.node_id, details.join(", ")),
        None => format!("@{} ({})", p.node_id, details.join(", ")),
    }
}

fn format_envelope_line(env: &MessageEnvelope) -> String {
    format!(
        "#{} [@{}] {} {}: {}",
        env.id,
        env.from,
        message_type_label(env.message_type),
        ack_status_label(env.ack_status),
        env.summary
    )
}

fn extract_session_id_from_json(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let obj = parsed.as_object()?;
    for key in [
        "conversationId",
        "session_id",
        "sessionId",
        "conversation_id",
        "thread_id",
        "threadId",
    ] {
        if let Some(value) = obj.get(key).and_then(|v| v.as_str()) {
            let candidate = value.trim();
            if !candidate.is_empty() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

fn read_bounded_hook_stdin(reader: &mut dyn Read) -> Option<String> {
    let mut bytes = Vec::new();
    reader
        .take((MAX_HOOK_STDIN_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.is_empty() || bytes.len() > MAX_HOOK_STDIN_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn detect_session_id_from_env<F>(lookup: &F, provider: Option<HookProvider>) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    if let Some(p) = provider {
        let primary = p.primary_env_var();
        if let Some(val) = lookup(primary) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    for name in PROVIDER_SESSION_ENV_VARS {
        if let Some(val) = lookup(name) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub fn run_hook_session_with<F>(
    provider: Option<HookProvider>,
    stdin_reader: Option<&mut dyn Read>,
    lookup_env: &F,
) -> &'static str
where
    F: Fn(&str) -> Option<String>,
{
    let stdout = hook_stdout_for_provider(provider);

    let Some(env) = CliEnv::try_from_lookup(lookup_env) else {
        return stdout;
    };

    let from_stdin = stdin_reader
        .and_then(read_bounded_hook_stdin)
        .and_then(|raw| extract_session_id_from_json(&raw));

    let session_id = from_stdin.or_else(|| detect_session_id_from_env(lookup_env, provider));

    if let Some(provider_session_id) = session_id {
        let _ = send_command(
            &env,
            BrokerCommand::BindProviderSession {
                provider_session_id,
            },
        );
    }

    stdout
}

fn try_opportunistic_bind_session<F>(env: &CliEnv, lookup_env: &F)
where
    F: Fn(&str) -> Option<String>,
{
    if let Some(provider_session_id) = detect_session_id_from_env(lookup_env, None) {
        let _ = send_command(
            env,
            BrokerCommand::BindProviderSession {
                provider_session_id,
            },
        );
    }
}

pub fn run_with_env(raw_args: &[String], env: &CliEnv) -> Result<String, (i32, String)> {
    run_with_env_and_lookup(raw_args, env, &|name| std::env::var(name).ok())
}

pub fn run_with_env_and_lookup<F>(
    raw_args: &[String],
    env: &CliEnv,
    lookup_env: &F,
) -> Result<String, (i32, String)>
where
    F: Fn(&str) -> Option<String>,
{
    let cli = parse_cli_args(raw_args).map_err(|msg| (2, msg))?;
    execute_action(cli, env, lookup_env)
}

fn execute_action<F>(
    cli: CliArgs,
    env: &CliEnv,
    lookup_env: &F,
) -> Result<String, (i32, String)>
where
    F: Fn(&str) -> Option<String>,
{
    let json = cli.json;
    if matches!(
        cli.action,
        CliAction::Peers
            | CliAction::Send { .. }
            | CliAction::Ask { .. }
            | CliAction::Read { .. }
            | CliAction::Inbox { .. }
            | CliAction::Ack { .. }
            | CliAction::Status { .. }
    ) {
        try_opportunistic_bind_session(env, lookup_env);
    }

    match cli.action {
        CliAction::Help => Ok(usage_text().to_string()),
        CliAction::Peers => {
            let data = send_command(env, BrokerCommand::Peers)
                .map_err(|err| (1, format_error(&err, json)))?;
            if json {
                return format_json_pretty(&data);
            }
            let peers: Vec<PeerEntry> = data
                .get("peers")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            if peers.is_empty() {
                Ok("(nenhum peer autorizado)".to_string())
            } else {
                Ok(peers
                    .iter()
                    .map(format_peer_line)
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        CliAction::Send {
            to,
            message_type,
            summary,
            body,
            file,
            thread_id,
            parent_message_id,
        } => {
            let resolved_body = match (body, file) {
                (Some(text), None) => text,
                (None, Some(path)) => read_body_file(&path).map_err(|msg| (2, msg))?,
                (None, None) => String::new(),
                (Some(_), Some(_)) => {
                    return Err((2, "use apenas '--body' ou '--file', não ambos".to_string()));
                }
            };
            let resolved_summary = match summary {
                Some(s) => s,
                None => derive_summary(&resolved_body, message_type, &env.node_id),
            };
            let data = send_command(
                env,
                BrokerCommand::Send {
                    to,
                    message_type,
                    summary: resolved_summary,
                    body: resolved_body,
                    thread_id,
                    parent_message_id,
                },
            )
            .map_err(|err| (1, format_error(&err, json)))?;

            if json {
                return format_json_pretty(&data);
            }
            let envelope: MessageEnvelope = serde_json::from_value(data)
                .map_err(|err| (1, format!("resposta inesperada de 'send': {err}")))?;
            Ok(format!(
                "enviada #{} -> @{} [{}] ({})",
                envelope.id,
                envelope.to,
                ack_status_label(envelope.ack_status),
                envelope.artifact_path
            ))
        }
        CliAction::Ask {
            to,
            message_type,
            summary,
            body,
            file,
            timeout_ms,
            poll_ms,
        } => {
            let resolved_body = match (body, file) {
                (Some(text), None) => text,
                (None, Some(path)) => read_body_file(&path).map_err(|msg| (2, msg))?,
                (None, None) => String::new(),
                (Some(_), Some(_)) => {
                    return Err((2, "use apenas '--body' ou '--file', não ambos".to_string()));
                }
            };
            let resolved_summary = match summary {
                Some(s) => s,
                None => derive_summary(&resolved_body, message_type, &env.node_id),
            };
            let client = IpcBrokerClient::new(
                env.node_id.clone(),
                env.ipc_addr.clone(),
                env.token.clone(),
            );
            let data = execute_ask(
                &client,
                AskRequest {
                    to,
                    message_type,
                    summary: resolved_summary,
                    body: resolved_body,
                    timeout_ms,
                    poll_ms,
                },
            )
            .map_err(|err| {
                let msg = match err {
                    AskError::Broker(broker_err) => format_error(&broker_err, json),
                    other if json => serde_json::json!({
                        "ok": false,
                        "error": other.to_json()
                    })
                    .to_string(),
                    other => format!("erro: {other}"),
                };
                (1, msg)
            })?;

            if json {
                return format_json_pretty(&data);
            }
            let reply: MessageEnvelope = data
                .get("reply")
                .ok_or_else(|| (1, "resposta de 'ask' sem campo reply".to_string()))
                .and_then(|v| {
                    serde_json::from_value(v.clone())
                        .map_err(|err| (1, format!("envelope inválido em 'ask': {err}")))
                })?;
            let content = data.get("content").and_then(|v| v.as_str()).unwrap_or("");
            Ok(format!(
                "#{} @{} -> @{} [{} | {}]\n{}\n\n{}",
                reply.id,
                reply.from,
                reply.to,
                message_type_label(reply.message_type),
                ack_status_label(reply.ack_status),
                reply.summary,
                content
            ))
        }
        CliAction::Read { message_id } => {
            let data = send_command(env, BrokerCommand::Read { message_id })
                .map_err(|err| (1, format_error(&err, json)))?;
            if json {
                return format_json_pretty(&data);
            }
            let envelope: MessageEnvelope = data
                .get("envelope")
                .ok_or_else(|| (1, "resposta de 'read' sem campo envelope".to_string()))
                .and_then(|v| {
                    serde_json::from_value(v.clone())
                        .map_err(|err| (1, format!("envelope inválido em 'read': {err}")))
                })?;
            let content = data
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            Ok(format!(
                "#{} @{} -> @{} [{} | {}]\n{}\n\n{}",
                envelope.id,
                envelope.from,
                envelope.to,
                message_type_label(envelope.message_type),
                ack_status_label(envelope.ack_status),
                envelope.summary,
                content
            ))
        }
        CliAction::Inbox { include_done } => {
            let data = send_command(env, BrokerCommand::Inbox { include_done })
                .map_err(|err| (1, format_error(&err, json)))?;
            if json {
                return format_json_pretty(&data);
            }
            let messages: Vec<MessageEnvelope> = data
                .get("messages")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            if messages.is_empty() {
                Ok("(inbox vazia)".to_string())
            } else {
                Ok(messages
                    .iter()
                    .map(format_envelope_line)
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        CliAction::WaitNext { timeout_ms, poll_ms } => {
            let deadline = Instant::now() + Duration::from_millis(timeout_ms);
            loop {
                let data = send_command(env, BrokerCommand::Inbox { include_done: false })
                    .map_err(|err| (1, format_error(&err, json)))?;
                let messages: Vec<MessageEnvelope> = data
                    .get("messages")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                if let Some(next_msg) = messages.into_iter().find(|m| {
                    matches!(m.ack_status, AckStatus::Queued | AckStatus::Delivered)
                }) {
                    if json {
                        let value = serde_json::to_value(&next_msg)
                            .map_err(|err| (1, format!("erro ao serializar mensagem: {err}")))?;
                        return format_json_pretty(&value);
                    }
                    return Ok(format_envelope_line(&next_msg));
                }

                let now = Instant::now();
                if now >= deadline {
                    let msg = format!(
                        "tempo esgotado ({timeout_ms} ms) aguardando próxima mensagem"
                    );
                    if json {
                        return Err((
                            1,
                            serde_json::json!({
                                "ok": false,
                                "error": { "code": "timeout", "message": msg }
                            })
                            .to_string(),
                        ));
                    }
                    return Err((1, msg));
                }
                let remaining = deadline.saturating_duration_since(now);
                thread::sleep(Duration::from_millis(poll_ms).min(remaining));
            }
        }
        CliAction::Ack { message_id, done } => {
            let status = if done {
                AckStatus::Done
            } else {
                AckStatus::Acked
            };
            let data = send_command(env, BrokerCommand::Ack { message_id, status })
                .map_err(|err| (1, format_error(&err, json)))?;
            if json {
                return format_json_pretty(&data);
            }
            let envelope: MessageEnvelope = serde_json::from_value(data)
                .map_err(|err| (1, format!("resposta inesperada de 'ack': {err}")))?;
            Ok(format!(
                "ack #{} -> {}",
                envelope.id,
                ack_status_label(envelope.ack_status)
            ))
        }
        CliAction::Status { status } => {
            let data = send_command(env, BrokerCommand::UpdateStatus { status })
                .map_err(|err| (1, format_error(&err, json)))?;
            if json {
                return format_json_pretty(&data);
            }
            let label = data
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            Ok(format!("status @{} -> {label}", env.node_id))
        }
        CliAction::HookSession { provider } => {
            let stdout = run_hook_session_with(provider, None, lookup_env);
            Ok(stdout.to_string())
        }
        CliAction::BindSession { session_id } => {
            let data = send_command(
                env,
                BrokerCommand::BindProviderSession {
                    provider_session_id: session_id,
                },
            )
            .map_err(|err| (1, format_error(&err, json)))?;
            if json {
                return format_json_pretty(&data);
            }
            let node_id = data
                .get("nodeId")
                .and_then(|v| v.as_str())
                .unwrap_or(&env.node_id);
            let bound_id = data
                .get("providerSessionId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            Ok(format!("sessão vinculada @{node_id} -> {bound_id}"))
        }
    }
}

fn main() {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let parsed = match parse_cli_args(&raw_args) {
        Ok(cli) => cli,
        Err(msg) => {
            eprintln!("{msg}");
            std::process::exit(2);
        }
    };

    if matches!(parsed.action, CliAction::Help) {
        println!("{}", usage_text());
        return;
    }

    let process_env = |name: &str| std::env::var(name).ok();

    if let CliAction::HookSession { provider } = parsed.action {
        let mut stdin = std::io::stdin();
        let reader: Option<&mut dyn Read> = if stdin.is_terminal() {
            None
        } else {
            Some(&mut stdin)
        };
        let output = run_hook_session_with(provider, reader, &process_env);
        if !output.is_empty() {
            println!("{output}");
        }
        return;
    }

    let env = match parsed.action {
        CliAction::BindSession { .. } => CliEnv::from_process_for_session_bind(),
        _ => CliEnv::from_process(),
    };
    let env = match env {
        Ok(env) => env,
        Err(msg) => {
            eprintln!("{msg}");
            std::process::exit(2);
        }
    };

    match execute_action(parsed, &env, &process_env) {
        Ok(output) => {
            if !output.is_empty() {
                println!("{output}");
            }
        }
        Err((code, msg)) => {
            eprintln!("{msg}");
            std::process::exit(code);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};

    use maestrinho_lib::broker::transport::BrokerServer;
    use maestrinho_lib::broker::{FloorTopology, MessageBroker};
    use maestrinho_lib::contracts::{CableEdge, CableKind, CanvasNode, NodeKind};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-cli-{prefix}-{}-{nanos}",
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

    fn make_node(id: &str, title: &str) -> CanvasNode {
        CanvasNode {
            id: id.to_string(),
            title: title.to_string(),
            kind: NodeKind::Terminal,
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

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|i| (*i).to_string()).collect()
    }

    #[test]
    fn parses_all_subcommands_and_rejects_invalid_flags() {
        assert_eq!(
            parse_cli_args(&s(&["--json", "peers"])).expect("peers"),
            CliArgs {
                json: true,
                action: CliAction::Peers,
            }
        );
        assert!(parse_cli_args(&s(&[
            "send",
            "--to",
            "dev",
            "--type",
            "handoff",
            "--body",
            "a",
            "--file",
            "b.md"
        ]))
        .is_err());
        assert!(parse_cli_args(&s(&["wait"])).is_err());
        assert_eq!(
            parse_cli_args(&s(&["status", "waiting_input"])).expect("status"),
            CliArgs {
                json: false,
                action: CliAction::Status {
                    status: AgentNodeStatus::WaitingInput,
                },
            }
        );
        assert_eq!(
            parse_cli_args(&s(&["ack", "msg-1", "--done"])).expect("ack"),
            CliArgs {
                json: false,
                action: CliAction::Ack {
                    message_id: "msg-1".to_string(),
                    done: true,
                },
            }
        );
        assert_eq!(
            parse_cli_args(&s(&["ask", "QA", "Revisar o PR #47"])).expect("ask positional"),
            CliArgs {
                json: false,
                action: CliAction::Ask {
                    to: "QA".to_string(),
                    message_type: MessageType::Task,
                    summary: None,
                    body: Some("Revisar o PR #47".to_string()),
                    file: None,
                    timeout_ms: DEFAULT_ASK_TIMEOUT_MS,
                    poll_ms: DEFAULT_ASK_POLL_MS,
                },
            }
        );
        assert_eq!(
            parse_cli_args(&s(&[
                "--json",
                "ask",
                "--to",
                "Dev Café",
                "--type",
                "review",
                "--summary",
                "Check",
                "--file",
                "nota.md",
                "--timeout",
                "5000",
                "--poll",
                "5",
            ]))
            .expect("ask flags"),
            CliArgs {
                json: true,
                action: CliAction::Ask {
                    to: "Dev Café".to_string(),
                    message_type: MessageType::Review,
                    summary: Some("Check".to_string()),
                    body: None,
                    file: Some("nota.md".to_string()),
                    timeout_ms: 5000,
                    poll_ms: MIN_WAIT_POLL_MS,
                },
            }
        );
        assert_eq!(
            parse_cli_args(&s(&["ask", "--", "QA", "-texto-com-hifen"])).expect("ask --"),
            CliArgs {
                json: false,
                action: CliAction::Ask {
                    to: "QA".to_string(),
                    message_type: MessageType::Task,
                    summary: None,
                    body: Some("-texto-com-hifen".to_string()),
                    file: None,
                    timeout_ms: DEFAULT_ASK_TIMEOUT_MS,
                    poll_ms: DEFAULT_ASK_POLL_MS,
                },
            }
        );
        assert!(parse_cli_args(&s(&["ask", "QA"])).is_err());
        assert!(parse_cli_args(&s(&["ask", "QA", "msg", "--to", "dev"])).is_err());
        assert!(parse_cli_args(&s(&["ask", "QA", "msg", "--body", "dup"])).is_err());
        assert!(parse_cli_args(&s(&["ask", "--to", "QA", "--body", "a", "--file", "b.md"])).is_err());
        assert_eq!(
            parse_cli_args(&s(&["hook-session"])).expect("hook-session default"),
            CliArgs {
                json: false,
                action: CliAction::HookSession { provider: None },
            }
        );
        assert_eq!(
            parse_cli_args(&s(&["hook-session", "--provider", "claude"]))
                .expect("hook-session claude"),
            CliArgs {
                json: false,
                action: CliAction::HookSession {
                    provider: Some(HookProvider::Claude),
                },
            }
        );
        assert_eq!(
            parse_cli_args(&s(&["hook-session", "--provider=codex"]))
                .expect("hook-session codex"),
            CliArgs {
                json: false,
                action: CliAction::HookSession {
                    provider: Some(HookProvider::Codex),
                },
            }
        );
        assert!(parse_cli_args(&s(&["hook-session", "--provider", "invalid"])).is_err());
        assert_eq!(
            parse_cli_args(&s(&["--json", "bind-session", "sess-123"]))
                .expect("bind-session"),
            CliArgs {
                json: true,
                action: CliAction::BindSession {
                    session_id: "sess-123".to_string(),
                },
            }
        );
        assert!(parse_cli_args(&s(&["bind-session"])).is_err());
        assert!(parse_cli_args(&s(&["unknown"])).is_err());
    }

    #[test]
    fn read_body_file_rejects_oversized_file() {
        let dir = TempDirGuard::new("oversized");
        let path = dir.0.join("big.md");
        fs::write(&path, vec![b'a'; MAX_BODY_FILE_BYTES + 1]).expect("write big file");
        let err = read_body_file(path.to_string_lossy().as_ref()).expect_err("must reject");
        assert!(err.contains("excede o limite"));
    }

    #[test]
    fn cli_end_to_end_roundtrip_over_real_broker_pipe() {
        let dir = TempDirGuard::new("roundtrip");
        let project_root = dir.0.to_string_lossy().into_owned();
        let md_path = dir.0.join("briefing.md");
        fs::write(&md_path, "Plano café 🚀\nDetalhes técnicos em anexo.").expect("write md");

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
        let dev_token = broker
            .issue_node_token("dev", "floor-ground")
            .expect("dev token");
        let mut server = BrokerServer::start(Arc::clone(&broker)).expect("start server");
        let ipc_addr = server.ipc_addr().to_string();

        let qa_env = CliEnv {
            node_id: "qa".to_string(),
            ipc_addr: ipc_addr.clone(),
            token: qa_token.clone(),
        };
        let dev_env = CliEnv {
            node_id: "dev".to_string(),
            ipc_addr,
            token: dev_token,
        };

        // peers (JSON + plain text including title, kind, status, direction)
        let peers_out = run_with_env(&s(&["--json", "peers"]), &qa_env).expect("peers");
        let peers_json: serde_json::Value = serde_json::from_str(&peers_out).expect("json");
        assert_eq!(peers_json["peers"][0]["nodeId"], "dev");
        assert_eq!(peers_json["peers"][0]["title"], "Dev");
        assert_eq!(peers_json["peers"][0]["kind"], "terminal");
        assert_eq!(peers_json["peers"][0]["cableId"], "edge-qa-dev");
        let peers_plain = run_with_env(&s(&["peers"]), &qa_env).expect("peers plain");
        assert!(peers_plain.contains("Dev (@dev"), "got: {peers_plain}");
        assert!(peers_plain.contains("terminal"), "got: {peers_plain}");
        assert!(peers_plain.contains("bidirecional"), "got: {peers_plain}");

        // wait --next times out cleanly when inbox is empty
        let timeout_err = run_with_env(
            &s(&["wait", "--next", "--timeout", "60", "--poll", "20"]),
            &dev_env,
        )
        .expect_err("must timeout");
        assert_eq!(timeout_err.0, 1);
        assert!(timeout_err.1.contains("tempo esgotado"));

        // send --file (summary derived from first line)
        let md_str = md_path.to_string_lossy().into_owned();
        let send_out = run_with_env(
            &s(&["--json", "send", "--to", "dev", "--type", "handoff", "--file", &md_str]),
            &qa_env,
        )
        .expect("send");
        let sent_env: MessageEnvelope = serde_json::from_str(&send_out).expect("envelope");
        assert_eq!(sent_env.summary, "Plano café 🚀");

        // wait --next finds the newly queued message immediately
        let wait_out = run_with_env(
            &s(&["--json", "wait", "--next", "--timeout", "500", "--poll", "20"]),
            &dev_env,
        )
        .expect("wait next");
        let waited: MessageEnvelope = serde_json::from_str(&wait_out).expect("waited");
        assert_eq!(waited.id, sent_env.id);

        // inbox lists message
        let inbox_out = run_with_env(&s(&["inbox"]), &dev_env).expect("inbox");
        assert!(inbox_out.contains(&sent_env.id));

        // read returns envelope + blackboard markdown content
        let read_out = run_with_env(&s(&["read", &sent_env.id]), &dev_env).expect("read");
        assert!(read_out.contains("Detalhes técnicos em anexo."));

        // ack then ack --done
        let ack_out = run_with_env(&s(&["ack", &sent_env.id]), &dev_env).expect("ack");
        assert!(ack_out.contains("acked"));
        let done_out = run_with_env(&s(&["ack", &sent_env.id, "--done"]), &dev_env).expect("done");
        assert!(done_out.contains("done"));

        // inbox hides done by default and shows with --include-done
        let empty_inbox = run_with_env(&s(&["inbox"]), &dev_env).expect("empty inbox");
        assert!(empty_inbox.contains("inbox vazia"));
        let all_inbox = run_with_env(&s(&["inbox", "--include-done"]), &dev_env).expect("all");
        assert!(all_inbox.contains(&sent_env.id));

        // status update
        let status_out = run_with_env(&s(&["status", "busy"]), &dev_env).expect("status");
        assert!(status_out.contains("busy"));

        // invalid token error must never leak token value
        let bad_env = CliEnv {
            token: "segredo-invalido-123".to_string(),
            ..qa_env
        };
        let auth_err = run_with_env(&s(&["peers"]), &bad_env).expect_err("must fail auth");
        assert!(!auth_err.1.contains("segredo-invalido-123"));

        server.stop();
    }

    #[test]
    fn cli_ask_e2e_over_named_pipe_supports_parent_thread_and_timeout() {
        let dir = TempDirGuard::new("ask-cli");
        let project_root = dir.0.to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::default());
        broker
            .sync_topology(FloorTopology {
                project_root: project_root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: project_root,
                nodes: vec![
                    make_node("n-qa", "QA"),
                    make_node("n-dev", "Dev Revisão"),
                ],
                edges: vec![CableEdge {
                    id: "edge-qa-dev".to_string(),
                    source_node_id: "n-qa".to_string(),
                    target_node_id: "n-dev".to_string(),
                    kind: CableKind::Data,
                    label: None,
                    enabled: true,
                    bidirectional: true,
                    manual_gate: false,
                }],
            })
            .expect("sync");

        let qa_token = broker.issue_node_token("n-qa", "floor-ground").expect("qa");
        let dev_token = broker.issue_node_token("n-dev", "floor-ground").expect("dev");
        let mut server = BrokerServer::start(Arc::clone(&broker)).expect("start server");
        let ipc_addr = server.ipc_addr().to_string();

        let qa_env = CliEnv {
            node_id: "n-qa".to_string(),
            ipc_addr: ipc_addr.clone(),
            token: qa_token,
        };
        let dev_env = CliEnv {
            node_id: "n-dev".to_string(),
            ipc_addr,
            token: dev_token,
        };

        // Timeout case returns exit code 1 with sentId and threadId in JSON mode.
        let timeout_err = run_with_env(
            &s(&[
                "--json",
                "ask",
                "dev revisão",
                "ninguém responde",
                "--timeout",
                "60",
                "--poll",
                "15",
            ]),
            &qa_env,
        )
        .expect_err("must timeout");
        assert_eq!(timeout_err.0, 1);
        let err_json: serde_json::Value = serde_json::from_str(&timeout_err.1).expect("err json");
        assert_eq!(err_json["ok"], false);
        assert_eq!(err_json["error"]["code"], "timeout");
        assert!(err_json["error"]["sentId"].as_str().is_some());
        assert!(err_json["error"]["threadId"].as_str().is_some());

        // Case 1: responder replies using parent_message_id.
        let dev_env_parent = dev_env.clone();
        let t1 = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if let Ok(out) = run_with_env(&s(&["--json", "inbox"]), &dev_env_parent) {
                    let parsed: serde_json::Value = serde_json::from_str(&out).unwrap();
                    if let Some(msg) = parsed["messages"]
                        .as_array()
                        .and_then(|arr| arr.iter().find(|m| m["summary"] == "Pergunta 1"))
                    {
                        let parent_id = msg["id"].as_str().unwrap().to_string();
                        run_with_env(
                            &s(&[
                                "send",
                                "--to",
                                "QA",
                                "--type",
                                "review",
                                "--summary",
                                "Resp 1",
                                "--body",
                                "OK via parent",
                                "--parent",
                                &parent_id,
                            ]),
                            &dev_env_parent,
                        )
                        .expect("reply parent");
                        return;
                    }
                }
                thread::sleep(Duration::from_millis(15));
            }
            panic!("peer did not receive Pergunta 1");
        });

        let ask_parent_out = run_with_env(
            &s(&[
                "ask",
                "dev revisão",
                "Pergunta 1",
                "--timeout",
                "3000",
                "--poll",
                "20",
            ]),
            &qa_env,
        )
        .expect("ask parent");
        t1.join().expect("t1 join");
        assert!(ask_parent_out.contains("OK via parent"), "got: {ask_parent_out}");
        assert!(ask_parent_out.contains("done"), "got: {ask_parent_out}");

        // Case 2: responder replies using matching thread_id (without parent_message_id).
        let dev_env_thread = dev_env.clone();
        let t2 = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if let Ok(out) = run_with_env(&s(&["--json", "inbox"]), &dev_env_thread) {
                    let parsed: serde_json::Value = serde_json::from_str(&out).unwrap();
                    if let Some(msg) = parsed["messages"]
                        .as_array()
                        .and_then(|arr| arr.iter().find(|m| m["summary"] == "Pergunta 2"))
                    {
                        let thread_id = msg["threadId"].as_str().unwrap().to_string();
                        run_with_env(
                            &s(&[
                                "send",
                                "--to",
                                "qa",
                                "--type",
                                "note",
                                "--summary",
                                "Resp 2",
                                "--body",
                                "OK via thread",
                                "--thread",
                                &thread_id,
                            ]),
                            &dev_env_thread,
                        )
                        .expect("reply thread");
                        return;
                    }
                }
                thread::sleep(Duration::from_millis(15));
            }
            panic!("peer did not receive Pergunta 2");
        });

        let ask_thread_json_out = run_with_env(
            &s(&[
                "--json",
                "ask",
                "--to",
                "Dev Revisão",
                "--body",
                "Pergunta 2",
                "--timeout",
                "3000",
                "--poll",
                "20",
            ]),
            &qa_env,
        )
        .expect("ask thread");
        t2.join().expect("t2 join");
        let parsed_ask: serde_json::Value =
            serde_json::from_str(&ask_thread_json_out).expect("ask json");
        assert_eq!(parsed_ask["sent"]["to"], "n-dev");
        assert_eq!(parsed_ask["reply"]["from"], "n-dev");
        assert_eq!(parsed_ask["reply"]["ackStatus"], "done");
        assert!(parsed_ask["content"]
            .as_str()
            .unwrap()
            .contains("OK via thread"));

        server.stop();
    }

    #[test]
    fn hook_session_stdout_contract_noop_stdin_fallback_and_fail_open() {
        use std::collections::HashMap;
        use std::io::Cursor;

        // Outside Maestrinho (no MAESTRINHO_IPC_ADDR / MAESTRINHO_TOKEN): instant no-op with strict stdout contract.
        let empty_env = |_name: &str| -> Option<String> { None };
        assert_eq!(
            run_hook_session_with(Some(HookProvider::Claude), None, &empty_env),
            ""
        );
        assert_eq!(
            run_hook_session_with(Some(HookProvider::Agy), None, &empty_env),
            "{}"
        );
        assert_eq!(
            run_hook_session_with(Some(HookProvider::Gemini), None, &empty_env),
            "{}"
        );
        assert_eq!(
            run_hook_session_with(Some(HookProvider::Codex), None, &empty_env),
            "{}"
        );
        assert_eq!(
            run_hook_session_with(Some(HookProvider::Opencode), None, &empty_env),
            "{}"
        );
        assert_eq!(run_hook_session_with(None, None, &empty_env), "{}");

        let dir = TempDirGuard::new("hook-session");
        let project_root = dir.0.to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::default());
        broker
            .sync_topology(FloorTopology {
                project_root: project_root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: project_root,
                nodes: vec![make_node("n-agy", "Agy"), make_node("n-claude", "Claude")],
                edges: vec![],
            })
            .expect("sync");

        let agy_token = broker.issue_node_token("n-agy", "floor-ground").expect("agy");
        let claude_token = broker
            .issue_node_token("n-claude", "floor-ground")
            .expect("claude");
        let mut server = BrokerServer::start(Arc::clone(&broker)).expect("start server");
        let ipc_addr = server.ipc_addr().to_string();

        // Stdin JSON with conversationId binds exact token owner even without MAESTRINHO_NODE_ID.
        let agy_env_map = HashMap::from([
            ("MAESTRINHO_IPC_ADDR".to_string(), ipc_addr.clone()),
            ("MAESTRINHO_TOKEN".to_string(), agy_token.clone()),
        ]);
        let mut agy_stdin =
            Cursor::new(br#"{"conversationId":"550e8400-e29b-41d4-a716-446655440000"}"#.to_vec());
        let agy_out = run_hook_session_with(
            Some(HookProvider::Agy),
            Some(&mut agy_stdin),
            &|k| agy_env_map.get(k).cloned(),
        );
        assert_eq!(agy_out, "{}");
        assert_eq!(
            broker.provider_session_for_node("n-agy").as_deref(),
            Some("550e8400-e29b-41d4-a716-446655440000")
        );

        // Stdin JSON with session_id for Claude returns EMPTY stdout ("") and binds n-claude.
        let claude_env_map = HashMap::from([
            ("MAESTRINHO_IPC_ADDR".to_string(), ipc_addr.clone()),
            ("MAESTRINHO_TOKEN".to_string(), claude_token.clone()),
        ]);
        let mut claude_stdin = Cursor::new(br#"{"session_id":"claude-sess-42"}"#.to_vec());
        let claude_out = run_hook_session_with(
            Some(HookProvider::Claude),
            Some(&mut claude_stdin),
            &|k| claude_env_map.get(k).cloned(),
        );
        assert_eq!(claude_out, "");
        assert_eq!(
            broker.provider_session_for_node("n-claude").as_deref(),
            Some("claude-sess-42")
        );

        // Empty stdin or oversized (>64 KiB) stdin falls back to provider env var.
        let fallback_env_map = HashMap::from([
            ("MAESTRINHO_IPC_ADDR".to_string(), ipc_addr.clone()),
            ("MAESTRINHO_TOKEN".to_string(), agy_token),
            (
                "ANTIGRAVITY_CONVERSATION_ID".to_string(),
                "agy-env-fallback-99".to_string(),
            ),
        ]);
        let mut oversized_stdin = Cursor::new(vec![b'x'; MAX_HOOK_STDIN_BYTES + 32]);
        let fallback_out = run_hook_session_with(
            Some(HookProvider::Agy),
            Some(&mut oversized_stdin),
            &|k| fallback_env_map.get(k).cloned(),
        );
        assert_eq!(fallback_out, "{}");
        assert_eq!(
            broker.provider_session_for_node("n-agy").as_deref(),
            Some("agy-env-fallback-99")
        );

        // Fail-open when IPC address is unreachable: returns stdout contract without error.
        let broken_ipc_env = HashMap::from([
            (
                "MAESTRINHO_IPC_ADDR".to_string(),
                r"\\.\pipe\maestrinho-nonexistent-test-pipe".to_string(),
            ),
            ("MAESTRINHO_TOKEN".to_string(), claude_token),
            ("CLAUDE_SESSION_ID".to_string(), "sess-fail-open".to_string()),
        ]);
        let fail_open_out = run_hook_session_with(
            Some(HookProvider::Claude),
            None,
            &|k| broken_ipc_env.get(k).cloned(),
        );
        assert_eq!(fail_open_out, "");

        server.stop();
    }

    #[test]
    fn bind_session_and_opportunistic_bind_on_normal_commands() {
        use std::collections::HashMap;

        let dir = TempDirGuard::new("bind-and-opp");
        let project_root = dir.0.to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::default());
        broker
            .sync_topology(FloorTopology {
                project_root: project_root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: project_root,
                nodes: vec![make_node("n-op", "OpenCode"), make_node("n-dev", "Dev")],
                edges: vec![CableEdge {
                    id: "e-1".to_string(),
                    source_node_id: "n-op".to_string(),
                    target_node_id: "n-dev".to_string(),
                    kind: CableKind::Data,
                    label: None,
                    enabled: true,
                    bidirectional: true,
                    manual_gate: false,
                }],
            })
            .expect("sync");

        let op_token = broker.issue_node_token("n-op", "floor-ground").expect("op");
        let dev_token = broker
            .issue_node_token("n-dev", "floor-ground")
            .expect("dev");
        let mut server = BrokerServer::start(Arc::clone(&broker)).expect("start server");
        let ipc_addr = server.ipc_addr().to_string();

        let op_env = CliEnv {
            node_id: String::new(),
            ipc_addr: ipc_addr.clone(),
            token: op_token.clone(),
        };
        let empty_lookup = |_k: &str| -> Option<String> { None };

        // Explicit bind-session works even without MAESTRINHO_NODE_ID and outputs JSON.
        let bind_out = run_with_env_and_lookup(
            &s(&["--json", "bind-session", "opencode-sess-7"]),
            &op_env,
            &empty_lookup,
        )
        .expect("bind-session");
        let bind_json: serde_json::Value = serde_json::from_str(&bind_out).expect("json");
        assert_eq!(bind_json["nodeId"], "n-op");
        assert_eq!(bind_json["providerSessionId"], "opencode-sess-7");
        assert_eq!(
            broker.provider_session_for_node("n-op").as_deref(),
            Some("opencode-sess-7")
        );

        // Normal command (`peers`) opportunistically binds session from env var without altering output.
        let dev_env = CliEnv {
            node_id: "n-dev".to_string(),
            ipc_addr,
            token: dev_token,
        };
        let opp_env = HashMap::from([(
            "CODEX_THREAD_ID".to_string(),
            "codex-thread-99".to_string(),
        )]);
        let peers_out = run_with_env_and_lookup(
            &s(&["peers"]),
            &dev_env,
            &|k| opp_env.get(k).cloned(),
        )
        .expect("peers");
        assert!(peers_out.contains("OpenCode (@n-op"));
        assert_eq!(
            broker.provider_session_for_node("n-dev").as_deref(),
            Some("codex-thread-99")
        );

        // Invalid opportunistic env var does NOT fail or alter normal command output.
        let invalid_opp_env =
            HashMap::from([("GEMINI_SESSION_ID".to_string(), "-invalid & bad".to_string())]);
        let status_out = run_with_env_and_lookup(
            &s(&["status", "idle"]),
            &dev_env,
            &|k| invalid_opp_env.get(k).cloned(),
        )
        .expect("status must still succeed");
        assert!(status_out.contains("idle"));
        assert_eq!(
            broker.provider_session_for_node("n-dev").as_deref(),
            Some("codex-thread-99")
        );

        server.stop();
    }
}
