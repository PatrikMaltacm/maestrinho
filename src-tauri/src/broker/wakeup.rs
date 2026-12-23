use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::broker::protocol::{AgentNodeStatus, MessageEnvelope};
use crate::broker::MessageBroker;
use crate::pty::PtyManager;

pub const ROLLING_TAIL_MAX_BYTES: usize = 4096;
pub const MAX_SUMMARY_CHARS: usize = 120;
pub const DEFAULT_IDLE_SILENCE: Duration = Duration::from_millis(1500);
pub const DEFAULT_SUBMIT_DELAY: Duration = Duration::from_millis(40);
pub const DEFAULT_DISPATCH_INTERVAL: Duration = Duration::from_millis(200);

const BRACKETED_PASTE_ON: &[u8] = b"\x1b[?2004h";
const BRACKETED_PASTE_OFF: &[u8] = b"\x1b[?2004l";
const MODE_WINDOW_BYTES: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeupProfile {
    Agy,
    PowerShell,
    UnixShell,
    Generic,
}

impl WakeupProfile {
    pub fn infer_from_command(command: Option<&str>) -> Self {
        let Some(cmd) = command else {
            return if cfg!(windows) {
                Self::PowerShell
            } else {
                Self::UnixShell
            };
        };
        let lower = cmd.to_ascii_lowercase();
        if lower.contains("agy") {
            Self::Agy
        } else if lower.contains("pwsh") || lower.contains("powershell") {
            Self::PowerShell
        } else if lower.ends_with("sh") || lower.contains("/bin/") {
            Self::UnixShell
        } else {
            Self::Generic
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WakeupConfig {
    pub idle_silence: Duration,
    pub submit_delay: Duration,
    pub dispatch_interval: Duration,
    pub max_summary_chars: usize,
}

impl Default for WakeupConfig {
    fn default() -> Self {
        Self {
            idle_silence: DEFAULT_IDLE_SILENCE,
            submit_delay: DEFAULT_SUBMIT_DELAY,
            dispatch_interval: DEFAULT_DISPATCH_INTERVAL,
            max_summary_chars: MAX_SUMMARY_CHARS,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct TerminalOutputState {
    pub bracketed_paste: bool,
    mode_window: Vec<u8>,
    tail: Vec<u8>,
    pub last_output_at: Option<Instant>,
}

impl TerminalOutputState {
    /// Feeds raw PTY output chunks, detecting split `?2004h`/`?2004l` toggles and keeping a bounded tail.
    pub fn push_bytes(&mut self, bytes: &[u8], now: Instant) {
        if bytes.is_empty() {
            return;
        }
        self.last_output_at = Some(now);

        for &b in bytes {
            self.mode_window.push(b);
            if self.mode_window.len() > MODE_WINDOW_BYTES {
                let overflow = self.mode_window.len() - MODE_WINDOW_BYTES;
                self.mode_window.drain(0..overflow);
            }
            if self.mode_window.ends_with(BRACKETED_PASTE_ON) {
                self.bracketed_paste = true;
            } else if self.mode_window.ends_with(BRACKETED_PASTE_OFF) {
                self.bracketed_paste = false;
            }
        }

        self.tail.extend_from_slice(bytes);
        if self.tail.len() > ROLLING_TAIL_MAX_BYTES {
            let overflow = self.tail.len() - ROLLING_TAIL_MAX_BYTES;
            self.tail.drain(0..overflow);
        }
    }

    pub fn tail_bytes(&self) -> &[u8] {
        &self.tail
    }
}

/// Strips ANSI CSI, OSC, and 2-byte escape sequences from raw terminal bytes.
pub fn strip_ansi(bytes: &[u8]) -> String {
    let input = String::from_utf8_lossy(bytes);
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\x1b' {
            if i + 1 >= chars.len() {
                break;
            }
            match chars[i + 1] {
                // CSI sequence: ESC [ ... final byte 0x40..=0x7E
                '[' => {
                    i += 2;
                    while i < chars.len() {
                        let code = chars[i] as u32;
                        i += 1;
                        if (0x40..=0x7E).contains(&code) {
                            break;
                        }
                    }
                    continue;
                }
                // OSC sequence: ESC ] ... BEL (\x07) or ST (ESC \)
                ']' => {
                    i += 2;
                    while i < chars.len() {
                        if chars[i] == '\x07' {
                            i += 1;
                            break;
                        }
                        if chars[i] == '\x1b' && i + 1 < chars.len() && chars[i + 1] == '\\' {
                            i += 2;
                            break;
                        }
                        i += 1;
                    }
                    continue;
                }
                // Generic 2-byte escape (ESC @ .. ESC _)
                c if (0x40..=0x5F).contains(&(c as u32)) => {
                    i += 2;
                    continue;
                }
                _ => {
                    i += 1;
                    continue;
                }
            }
        }
        out.push(ch);
        i += 1;
    }

    out
}

pub fn looks_like_prompt(clean_text: &str, profile: WakeupProfile) -> bool {
    let Some(last_line) = clean_text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
    else {
        return false;
    };

    match profile {
        WakeupProfile::PowerShell => {
            last_line.starts_with("PS ") && last_line.ends_with('>')
        }
        WakeupProfile::UnixShell => {
            last_line.ends_with('$') || last_line.ends_with('#') || last_line.ends_with('%')
        }
        WakeupProfile::Agy => {
            last_line.ends_with('>') || last_line.ends_with('›') || last_line.ends_with('❯')
        }
        WakeupProfile::Generic => {
            last_line.ends_with('>')
                || last_line.ends_with('$')
                || last_line.ends_with('#')
                || last_line.ends_with('›')
        }
    }
}

/// Evaluates idle eligibility in strict priority order:
/// 1) Explicit Broker status (`updateStatus`) always takes precedence.
/// 2) Silence duration + profile prompt heuristic (with stable-silence fallback for `agy`).
pub fn is_node_idle(
    explicit_status: Option<AgentNodeStatus>,
    output: Option<&TerminalOutputState>,
    profile: WakeupProfile,
    now: Instant,
    config: WakeupConfig,
) -> bool {
    if let Some(status) = explicit_status {
        return matches!(status, AgentNodeStatus::Idle);
    }

    let Some(state) = output else {
        return false;
    };
    let Some(last_at) = state.last_output_at else {
        return false;
    };

    let silence = now.saturating_duration_since(last_at);
    if silence < config.idle_silence {
        return false;
    }

    let clean = strip_ansi(state.tail_bytes());
    if looks_like_prompt(&clean, profile) {
        return true;
    }

    // `agy` TUIs may settle quietly without an ASCII `>` prompt at the end of the tail.
    matches!(profile, WakeupProfile::Agy) && silence >= config.idle_silence.saturating_mul(2)
}

/// Removes ANSI/CSI/OSC escapes, bracketed-paste markers, C0/C1 control chars, and newlines,
/// collapses whitespace, and truncates safely on UTF-8 character boundaries.
pub fn sanitize_single_line(raw: &str, max_chars: usize) -> String {
    let pre_stripped = raw
        .replace("\x1b[200~", " ")
        .replace("\x1b[201~", " ");
    let no_ansi = strip_ansi(pre_stripped.as_bytes());

    let mut collapsed = String::with_capacity(no_ansi.len());
    let mut prev_space = true;
    for ch in no_ansi.chars() {
        let code = ch as u32;
        if ch == '\r' || ch == '\n' || ch == '\t' || ch == ' ' {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
            continue;
        }
        // Strip C0 (< 0x20), DEL (0x7F), and C1 (0x80..=0x9F) control characters.
        if code < 0x20 || code == 0x7F || (0x80..=0x9F).contains(&code) {
            continue;
        }
        collapsed.push(ch);
        prev_space = false;
    }

    let trimmed = collapsed.trim();
    let mut truncated = String::new();
    for ch in trimmed.chars().take(max_chars) {
        truncated.push(ch);
    }
    truncated
}

pub fn format_wakeup_notice(envelope: &MessageEnvelope, max_summary_chars: usize) -> String {
    format_wakeup_notice_with_sender(envelope, None, max_summary_chars)
}

pub fn format_wakeup_notice_with_sender(
    envelope: &MessageEnvelope,
    from_title: Option<&str>,
    max_summary_chars: usize,
) -> String {
    let id = sanitize_single_line(&envelope.id, 64);
    let from_id = sanitize_single_line(&envelope.from, 64);
    let clean_title = from_title
        .map(|t| sanitize_single_line(t, 64))
        .filter(|t| !t.is_empty() && t != &from_id);
    let sender = match clean_title {
        Some(title) => format!("{title} ({from_id})"),
        None => format!("@{from_id}"),
    };
    let msg_type_raw = serde_json::to_value(envelope.message_type)
        .ok()
        .and_then(|v| v.as_str().map(ToOwned::to_owned))
        .unwrap_or_else(|| "note".to_string());
    let msg_type = sanitize_single_line(&msg_type_raw, 24);
    let summary = sanitize_single_line(&envelope.summary, max_summary_chars);

    format!(
        "[maestrinho] Nova msg #{id} de {sender} ({msg_type}): {summary}. Leia com maestrinho-cli read {id}."
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeupPayload {
    pub paste_bytes: Vec<u8>,
    pub submit_bytes: Vec<u8>,
    pub bracketed_paste: bool,
}

pub fn build_wakeup_payload(
    envelope: &MessageEnvelope,
    bracketed_paste: bool,
    max_summary_chars: usize,
) -> WakeupPayload {
    build_wakeup_payload_with_sender(envelope, None, bracketed_paste, max_summary_chars)
}

pub fn build_wakeup_payload_with_sender(
    envelope: &MessageEnvelope,
    from_title: Option<&str>,
    bracketed_paste: bool,
    max_summary_chars: usize,
) -> WakeupPayload {
    let notice = format_wakeup_notice_with_sender(envelope, from_title, max_summary_chars);
    let paste_bytes = if bracketed_paste {
        format!("\x1b[200~{notice}\x1b[201~").into_bytes()
    } else {
        notice.into_bytes()
    };

    WakeupPayload {
        paste_bytes,
        submit_bytes: b"\r".to_vec(),
        bracketed_paste,
    }
}

pub trait PtyWriter: Send + Sync {
    fn write_bytes(&self, session_id: &str, bytes: &[u8]) -> Result<(), String>;
}

impl PtyWriter for PtyManager {
    fn write_bytes(&self, session_id: &str, bytes: &[u8]) -> Result<(), String> {
        self.write(session_id, bytes).map_err(|err| err.to_string())
    }
}

struct DispatcherState {
    outputs: HashMap<String, TerminalOutputState>,
    profiles: HashMap<String, WakeupProfile>,
}

pub struct WakeupDispatcher {
    broker: Arc<MessageBroker>,
    writer: Arc<dyn PtyWriter>,
    config: WakeupConfig,
    state: Mutex<DispatcherState>,
    shutdown: Arc<AtomicBool>,
    wake_pair: Arc<(Mutex<bool>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl WakeupDispatcher {
    pub fn new(
        broker: Arc<MessageBroker>,
        writer: Arc<dyn PtyWriter>,
        config: WakeupConfig,
    ) -> Self {
        Self {
            broker,
            writer,
            config,
            state: Mutex::new(DispatcherState {
                outputs: HashMap::new(),
                profiles: HashMap::new(),
            }),
            shutdown: Arc::new(AtomicBool::new(false)),
            wake_pair: Arc::new((Mutex::new(false), Condvar::new())),
            worker: Mutex::new(None),
        }
    }

    pub fn record_output(&self, session_id: &str, bytes: &[u8], now: Instant) {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .outputs
            .entry(session_id.to_string())
            .or_default()
            .push_bytes(bytes, now);
    }

    pub fn set_session_profile(&self, session_id: &str, profile: WakeupProfile) {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.profiles.insert(session_id.to_string(), profile);
    }

    pub fn clear_session(&self, session_id: &str) {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.outputs.remove(session_id);
        guard.profiles.remove(session_id);
    }

    /// Runs a single deterministic delivery pass. Returns how many messages transitioned to `delivered`.
    pub fn dispatch_once(&self, now: Instant) -> usize {
        let candidates = self.broker.pending_deliverable_messages();
        let mut delivered_count = 0usize;
        let mut touched_nodes = HashSet::new();

        for msg in candidates {
            // Deliver at most one wake-up notice per recipient node per pass to avoid flooding.
            if touched_nodes.contains(&msg.to) {
                continue;
            }
            let Some(session_id) = self.broker.session_id_for_node(&msg.to) else {
                continue;
            };
            let explicit_status = self.broker.node_explicit_status(&msg.to);

            let (eligible, bracketed_paste) = {
                let guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
                let output = guard.outputs.get(&session_id);
                let profile = guard
                    .profiles
                    .get(&session_id)
                    .copied()
                    .unwrap_or(WakeupProfile::Generic);
                let idle = is_node_idle(explicit_status, output, profile, now, self.config);
                let bp = output.is_some_and(|s| s.bracketed_paste);
                (idle, bp)
            };

            if !eligible {
                continue;
            }

            let from_title = self.broker.node_title_in_floor(&msg.floor_id, &msg.from);
            let payload = build_wakeup_payload_with_sender(
                &msg,
                from_title.as_deref(),
                bracketed_paste,
                self.config.max_summary_chars,
            );

            if self
                .writer
                .write_bytes(&session_id, &payload.paste_bytes)
                .is_err()
            {
                continue;
            }

            if payload.bracketed_paste && !self.config.submit_delay.is_zero() {
                thread::sleep(self.config.submit_delay);
            }

            if self
                .writer
                .write_bytes(&session_id, &payload.submit_bytes)
                .is_err()
            {
                continue;
            }

            if self.broker.mark_delivered(&msg.id).is_ok() {
                delivered_count += 1;
                touched_nodes.insert(msg.to);
            }
        }

        delivered_count
    }

    pub fn start(self: &Arc<Self>) {
        let mut slot = self.worker.lock().unwrap_or_else(|p| p.into_inner());
        if slot.is_some() {
            return;
        }
        self.shutdown.store(false, Ordering::Release);

        let dispatcher = Arc::clone(self);
        let shutdown = Arc::clone(&self.shutdown);
        let wake_pair = Arc::clone(&self.wake_pair);
        let interval = self.config.dispatch_interval;

        if let Ok(handle) = thread::Builder::new()
            .name("broker-wakeup".to_string())
            .spawn(move || loop {
                if shutdown.load(Ordering::Acquire) {
                    return;
                }
                let _ = dispatcher.dispatch_once(Instant::now());
                let (lock, cvar) = &*wake_pair;
                let guard = lock.lock().unwrap_or_else(|p| p.into_inner());
                if shutdown.load(Ordering::Acquire) {
                    return;
                }
                let _ = cvar.wait_timeout(guard, interval);
            })
        {
            *slot = Some(handle);
        }
    }

    pub fn stop(&self) {
        self.shutdown.store(true, Ordering::Release);
        {
            let (lock, cvar) = &*self.wake_pair;
            let mut flag = lock.lock().unwrap_or_else(|p| p.into_inner());
            *flag = true;
            cvar.notify_all();
        }
        let handle = self.worker.lock().unwrap_or_else(|p| p.into_inner()).take();
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

impl Drop for WakeupDispatcher {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::broker::protocol::{AckStatus, BrokerCommand, BrokerRequest, MessageType, PauseScope};
    use crate::broker::FloorTopology;
    use crate::contracts::{CableEdge, CableKind, CanvasNode, NodeKind};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-wakeup-{label}-{}-{nanos}",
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
    struct RecordingWriter {
        writes: Mutex<Vec<(String, Vec<u8>)>>,
        fail: AtomicBool,
    }

    impl RecordingWriter {
        fn writes(&self) -> Vec<(String, Vec<u8>)> {
            self.writes
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        }

        fn clear(&self) {
            self.writes.lock().unwrap_or_else(|p| p.into_inner()).clear();
        }
    }

    impl PtyWriter for RecordingWriter {
        fn write_bytes(&self, session_id: &str, bytes: &[u8]) -> Result<(), String> {
            if self.fail.load(Ordering::Acquire) {
                return Err("pty busy/closed".to_string());
            }
            self.writes
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push((session_id.to_string(), bytes.to_vec()));
            Ok(())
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

    fn make_edge(id: &str, from: &str, to: &str, manual_gate: bool) -> CableEdge {
        CableEdge {
            id: id.to_string(),
            source_node_id: from.to_string(),
            target_node_id: to.to_string(),
            kind: CableKind::Control,
            label: None,
            enabled: true,
            bidirectional: false,
            manual_gate,
        }
    }

    #[test]
    fn strips_ansi_and_detects_split_bracketed_paste_sequences() {
        let now = Instant::now();
        let mut state = TerminalOutputState::default();
        assert!(!state.bracketed_paste);

        // Split "\x1b[?2004h" right in the middle across chunks.
        state.push_bytes(b"\x1b[?200", now);
        assert!(!state.bracketed_paste);
        state.push_bytes(b"4h\x1b[32mPS C:\\Users\\USU\xc3\x81RIO> \x1b[0m", now);
        assert!(state.bracketed_paste);
        assert_eq!(
            strip_ansi(state.tail_bytes()),
            "PS C:\\Users\\USUÁRIO> "
        );
        assert!(looks_like_prompt(
            &strip_ansi(state.tail_bytes()),
            WakeupProfile::PowerShell
        ));

        // Split "\x1b[?2004l" across chunks disables bracketed paste.
        state.push_bytes(b"\x1b[?20", now);
        state.push_bytes(b"04l", now);
        assert!(!state.bracketed_paste);
    }

    #[test]
    fn sanitizes_terminal_escape_injection_and_truncates_utf8_safely() {
        let malicious = "oi\r\n\x1b[201~evil\r\x1b]0;title\x07\u{009b}31m café 🚀 fim";
        let sanitized = sanitize_single_line(malicious, 120);
        assert!(!sanitized.contains('\r'));
        assert!(!sanitized.contains('\n'));
        assert!(!sanitized.contains('\x1b'));
        assert!(!sanitized.contains('\u{009b}'));
        assert!(!sanitized.contains("201~"));
        assert!(sanitized.contains("café 🚀"));

        // Truncate right on multibyte UTF-8 characters without panicking or breaking encoding.
        let truncated = sanitize_single_line("café 🚀🚀🚀", 6);
        assert_eq!(truncated, "café 🚀");
    }

    #[test]
    fn respects_explicit_status_priority_and_profiles() {
        let config = WakeupConfig {
            idle_silence: Duration::from_millis(500),
            submit_delay: Duration::ZERO,
            dispatch_interval: Duration::from_millis(50),
            max_summary_chars: 120,
        };
        let t0 = Instant::now();
        let mut out = TerminalOutputState::default();
        out.push_bytes(b"PS C:\\Repo> ", t0);

        // Insufficient silence -> not idle.
        assert!(!is_node_idle(
            None,
            Some(&out),
            WakeupProfile::PowerShell,
            t0 + Duration::from_millis(200),
            config
        ));
        // Enough silence + PS prompt -> idle.
        assert!(is_node_idle(
            None,
            Some(&out),
            WakeupProfile::PowerShell,
            t0 + Duration::from_millis(600),
            config
        ));
        // Explicit `busy` overrides silence + prompt!
        assert!(!is_node_idle(
            Some(AgentNodeStatus::Busy),
            Some(&out),
            WakeupProfile::PowerShell,
            t0 + Duration::from_secs(10),
            config
        ));
        // Explicit `idle` allows immediate delivery even right after output.
        assert!(is_node_idle(
            Some(AgentNodeStatus::Idle),
            Some(&out),
            WakeupProfile::PowerShell,
            t0,
            config
        ));
        // `agy` with quiet non-prompt output settles after 2x idle_silence.
        let mut agy_out = TerminalOutputState::default();
        agy_out.push_bytes(b"ready", t0);
        assert!(!is_node_idle(
            None,
            Some(&agy_out),
            WakeupProfile::Agy,
            t0 + Duration::from_millis(600),
            config
        ));
        assert!(is_node_idle(
            None,
            Some(&agy_out),
            WakeupProfile::Agy,
            t0 + Duration::from_millis(1200),
            config
        ));
    }

    #[test]
    fn dispatcher_enforces_gate_pause_write_failure_and_bracketed_paste_delivery() {
        let dir = TempDirGuard::new("dispatch");
        let root = dir.path().to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::new(4, 20));
        broker
            .sync_topology(FloorTopology {
                project_root: root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: root,
                nodes: vec![make_node("qa"), make_node("dev")],
                edges: vec![make_edge("e-qa-dev", "qa", "dev", true)],
            })
            .expect("sync");

        let qa_tok = broker.issue_node_token("qa", "floor-ground").expect("qa");
        let dev_tok = broker.issue_node_token("dev", "floor-ground").expect("dev");
        broker.bind_session_node("pty-dev", "dev");

        let writer = Arc::new(RecordingWriter::default());
        let dispatcher = Arc::new(WakeupDispatcher::new(
            Arc::clone(&broker),
            writer.clone(),
            WakeupConfig {
                idle_silence: Duration::from_millis(100),
                submit_delay: Duration::ZERO,
                dispatch_interval: Duration::from_millis(30),
                max_summary_chars: 120,
            },
        ));
        let t0 = Instant::now();
        dispatcher.set_session_profile("pty-dev", WakeupProfile::PowerShell);
        dispatcher.record_output("pty-dev", b"\x1b[?2004hPS C:\\Repo> ", t0);

        // Send gated message -> must NOT wake up until approved.
        let sent = broker.handle_request(BrokerRequest {
            token: qa_tok,
            from: "qa".to_string(),
            command: BrokerCommand::Send {
                to: "dev".to_string(),
                message_type: MessageType::Task,
                summary: "Corrigir bug\r\n\x1b[201~x".to_string(),
                body: "corpo".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        let env: MessageEnvelope =
            serde_json::from_value(sent.data.unwrap()).expect("envelope");
        assert_eq!(env.ack_status, AckStatus::AwaitingApproval);
        assert_eq!(dispatcher.dispatch_once(t0 + Duration::from_secs(1)), 0);
        assert!(writer.writes().is_empty());

        // Approve message, then pause global -> still blocked.
        broker.approve_message(&env.id).expect("approve");
        broker.set_paused(PauseScope::Global, true).expect("pause");
        assert_eq!(dispatcher.dispatch_once(t0 + Duration::from_secs(1)), 0);

        // Resume, but simulate write failure -> stays Queued.
        broker.set_paused(PauseScope::Global, false).expect("resume");
        writer.fail.store(true, Ordering::Release);
        assert_eq!(dispatcher.dispatch_once(t0 + Duration::from_secs(1)), 0);
        assert_eq!(
            broker.snapshot().messages[0].ack_status,
            AckStatus::Queued
        );

        // Write succeeds -> delivers bracketed paste + separate `\r`, transitions to Delivered.
        writer.fail.store(false, Ordering::Release);
        broker.handle_request(BrokerRequest {
            token: dev_tok,
            from: "dev".to_string(),
            command: BrokerCommand::UpdateStatus {
                status: AgentNodeStatus::Idle,
            },
        });
        assert_eq!(dispatcher.dispatch_once(t0 + Duration::from_secs(1)), 1);
        let writes = writer.writes();
        assert_eq!(writes.len(), 2);
        let pasted = String::from_utf8_lossy(&writes[0].1);
        assert!(pasted.starts_with("\x1b[200~[maestrinho] Nova msg #"));
        assert!(pasted.ends_with("\x1b[201~"));
        assert!(!pasted.contains('\r'));
        assert!(!pasted.contains('\n'));
        assert_eq!(writes[1].1, b"\r");
        assert_eq!(
            broker.snapshot().messages[0].ack_status,
            AckStatus::Delivered
        );

        // Background thread starts and stops cleanly without hanging.
        writer.clear();
        dispatcher.start();
        thread::sleep(Duration::from_millis(40));
        dispatcher.stop();
    }

    #[test]
    fn wakeup_notice_includes_sanitized_from_title_when_available() {
        let dir = TempDirGuard::new("title");
        let root = dir.path().to_string_lossy().into_owned();
        let broker = Arc::new(MessageBroker::new(4, 20));
        let mut qa_node = make_node("node-qa");
        qa_node.title = "QA\r\n\x1b[201~\x1b]0;pwn\x07\x1b[31m Café".to_string();
        let mut dev_node = make_node("node-dev");
        dev_node.title = "Dev".to_string();

        broker
            .sync_topology(FloorTopology {
                project_root: root.clone(),
                floor_id: "floor-ground".to_string(),
                floor_root: root,
                nodes: vec![qa_node, dev_node],
                edges: vec![make_edge("e1", "node-qa", "node-dev", false)],
            })
            .expect("sync");

        let qa_tok = broker.issue_node_token("node-qa", "floor-ground").expect("qa");
        let dev_tok = broker.issue_node_token("node-dev", "floor-ground").expect("dev");
        broker.bind_session_node("pty-dev", "node-dev");
        broker.handle_request(BrokerRequest {
            token: dev_tok,
            from: "node-dev".to_string(),
            command: BrokerCommand::UpdateStatus {
                status: AgentNodeStatus::Idle,
            },
        });

        let sent = broker.handle_request(BrokerRequest {
            token: qa_tok,
            from: "node-qa".to_string(),
            command: BrokerCommand::Send {
                to: "node-dev".to_string(),
                message_type: MessageType::Task,
                summary: "Revisar".to_string(),
                body: "corpo".to_string(),
                thread_id: None,
                parent_message_id: None,
            },
        });
        let env: MessageEnvelope = serde_json::from_value(sent.data.unwrap()).expect("env");

        let direct = format_wakeup_notice_with_sender(&env, Some("QA"), 120);
        assert!(direct.contains("de QA (node-qa)"));
        assert!(direct.contains("maestrinho-cli read"));
        let fallback = format_wakeup_notice_with_sender(&env, Some("node-qa"), 120);
        assert!(fallback.contains("de @node-qa (task)"));

        let writer = Arc::new(RecordingWriter::default());
        let dispatcher = WakeupDispatcher::new(
            Arc::clone(&broker),
            writer.clone(),
            WakeupConfig {
                idle_silence: Duration::ZERO,
                submit_delay: Duration::ZERO,
                dispatch_interval: Duration::from_millis(20),
                max_summary_chars: 120,
            },
        );
        assert_eq!(dispatcher.dispatch_once(Instant::now()), 1);
        let writes = writer.writes();
        let text = String::from_utf8_lossy(&writes[0].1);
        assert!(text.contains("de QA Café (node-qa)"), "got: {text}");
        assert!(!text.contains('\x1b'));
        assert!(!text.contains('\r'));
        assert!(!text.contains('\n'));
        assert!(!text.contains("201~"));
    }
}
