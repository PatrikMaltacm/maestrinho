use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

use crate::providers::ProviderRegistry;
use crate::skills::{resolve_user_home_dir, MAESTRINHO_SKILL_NAME};

pub const MAESTRINHO_HOOK_NAME: &str = "maestrinho-session-sync";
const HOOK_CMD_MARKER: &str = "maestrinho-cli hook-session";
const AGY_HOOK_TIMEOUT_SECS: u64 = 5;
const CLAUDE_HOOK_TIMEOUT_SECS: u64 = 5;
const CODEX_HOOK_TIMEOUT_SECS: u64 = 5;
const GEMINI_HOOK_TIMEOUT_MS: u64 = 5000;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub const OPENCODE_PLUGIN_CONTENT: &str = r#"import { spawn } from "node:child_process";

let lastBoundSessionId = null;

function extractSessionId(event) {
  const props = event?.properties;
  if (!props || typeof props !== "object") {
    return null;
  }
  if (
    props.info?.parentID ||
    props.info?.parentId ||
    props.session?.parentID ||
    props.session?.parentId ||
    props.parentID ||
    props.parentId
  ) {
    return null;
  }
  const candidates = [
    props.info?.id,
    props.session?.id,
    props.sessionID,
    props.sessionId,
    props.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function bindSession(sessionId) {
  if (!sessionId || sessionId === lastBoundSessionId) {
    return;
  }
  if (!process.env.MAESTRINHO_IPC_ADDR || !process.env.MAESTRINHO_TOKEN) {
    return;
  }
  lastBoundSessionId = sessionId;
  try {
    const child = spawn("maestrinho-cli", ["bind-session", sessionId], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {
      if (lastBoundSessionId === sessionId) {
        lastBoundSessionId = null;
      }
    });
    child.on("exit", (code) => {
      if (code !== 0 && lastBoundSessionId === sessionId) {
        lastBoundSessionId = null;
      }
    });
    child.unref?.();
  } catch {
    if (lastBoundSessionId === sessionId) {
      lastBoundSessionId = null;
    }
  }
}

export const MaestrinhoSessionSync = async () => {
  if (!process.env.MAESTRINHO_IPC_ADDR || !process.env.MAESTRINHO_TOKEN) {
    return {};
  }
  return {
    event: async ({ event }) => {
      if (
        event?.type === "session.created" ||
        event?.type === "session.updated"
      ) {
        bindSession(extractSessionId(event));
      }
    },
  };
};

export default MaestrinhoSessionSync;
"#;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct DetectedHookProviders {
    pub claude: bool,
    pub gemini: bool,
    pub codex: bool,
    pub opencode: bool,
}

impl DetectedHookProviders {
    pub fn from_registry(registry: &ProviderRegistry) -> Self {
        let is_detected = |id: &str| {
            registry
                .get(id)
                .ok()
                .and_then(|provider| provider.detect())
                .is_some()
        };
        Self {
            claude: is_detected("claude"),
            gemini: is_detected("gemini"),
            codex: is_detected("codex"),
            opencode: is_detected("opencode"),
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct HookInstallReport {
    pub written: Vec<PathBuf>,
    pub unchanged: Vec<PathBuf>,
    pub skipped: Vec<PathBuf>,
    pub errors: Vec<(PathBuf, String)>,
}

/// Builds the shell-guarded hook command so invoking agent CLIs outside Maestrinho
/// (where `maestrinho-cli` is not on `PATH` and `MAESTRINHO_IPC_ADDR` is unset)
/// is an instant no-op respecting each provider's stdout contract.
pub fn build_hook_command(provider: &str, is_windows: bool) -> String {
    match (provider, is_windows) {
        ("claude", true) => {
            "if defined MAESTRINHO_IPC_ADDR maestrinho-cli hook-session --provider claude".to_string()
        }
        ("claude", false) => {
            "if [ -n \"$MAESTRINHO_IPC_ADDR\" ]; then maestrinho-cli hook-session --provider claude; fi"
                .to_string()
        }
        (other, true) => format!(
            "if defined MAESTRINHO_IPC_ADDR (maestrinho-cli hook-session --provider {other}) else (echo {{}})"
        ),
        (other, false) => format!(
            "if [ -n \"$MAESTRINHO_IPC_ADDR\" ]; then maestrinho-cli hook-session --provider {other}; else printf '{{}}\\n'; fi"
        ),
    }
}

fn write_file_atomic(target: &Path, content: &[u8]) -> io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "caminho do hook sem diretório pai",
        )
    })?;
    fs::create_dir_all(parent)?;

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        "{}.{}.{}.{}.tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("hooks.json"),
        std::process::id(),
        nanos,
        seq
    );
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(content)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    match fs::rename(&tmp_path, target) {
        Ok(()) => Ok(()),
        Err(first_err)
            if matches!(
                first_err.kind(),
                io::ErrorKind::AlreadyExists | io::ErrorKind::PermissionDenied
            ) && target.exists() =>
        {
            if let Err(remove_err) = fs::remove_file(target) {
                let _ = fs::remove_file(&tmp_path);
                return Err(remove_err);
            }
            if let Err(retry_err) = fs::rename(&tmp_path, target) {
                let _ = fs::remove_file(&tmp_path);
                return Err(retry_err);
            }
            Ok(())
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

fn read_existing_json_object(path: &Path) -> Result<Option<Map<String, Value>>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("falha ao ler {}: {err}", path.display()))?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|err| format!("JSON inválido em {}: {err}", path.display()))?;
    match parsed {
        Value::Object(map) => Ok(Some(map)),
        _ => Err(format!(
            "raiz JSON esperada como objeto em {}",
            path.display()
        )),
    }
}

fn write_pretty_json(path: &Path, root: Map<String, Value>) -> Result<(), String> {
    let mut serialized = serde_json::to_string_pretty(&Value::Object(root))
        .map_err(|err| format!("falha ao serializar JSON de {}: {err}", path.display()))?;
    serialized.push('\n');
    write_file_atomic(path, serialized.as_bytes())
        .map_err(|err| format!("falha ao gravar {}: {err}", path.display()))
}

fn merge_agy_hooks(home: &Path, is_windows: bool, report: &mut HookInstallReport) {
    let path = home.join(".gemini").join("config").join("hooks.json");
    let mut root = match read_existing_json_object(&path) {
        Ok(Some(map)) => map,
        Ok(None) => Map::new(),
        Err(err) => {
            report.errors.push((path, err));
            return;
        }
    };

    let cmd = build_hook_command("agy", is_windows);
    let desired_spec = serde_json::json!({
        "SessionStart": [
            {
                "type": "command",
                "command": cmd,
                "timeout": AGY_HOOK_TIMEOUT_SECS,
            }
        ],
        "PreInvocation": [
            {
                "type": "command",
                "command": cmd,
                "timeout": AGY_HOOK_TIMEOUT_SECS,
            }
        ],
    });

    if root.get(MAESTRINHO_HOOK_NAME) == Some(&desired_spec) {
        report.unchanged.push(path);
        return;
    }

    root.insert(MAESTRINHO_HOOK_NAME.to_string(), desired_spec);
    match write_pretty_json(&path, root) {
        Ok(()) => report.written.push(path),
        Err(err) => report.errors.push((path, err)),
    }
}

fn is_maestrinho_handler(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.get("name").and_then(Value::as_str) == Some(MAESTRINHO_HOOK_NAME) {
        return true;
    }
    obj.get("command")
        .and_then(Value::as_str)
        .is_some_and(|cmd| cmd.contains(HOOK_CMD_MARKER))
}

fn merge_session_start_hook(
    path: PathBuf,
    desired_handler: Value,
    report: &mut HookInstallReport,
) {
    let mut root = match read_existing_json_object(&path) {
        Ok(Some(map)) => map,
        Ok(None) => Map::new(),
        Err(err) => {
            report.errors.push((path, err));
            return;
        }
    };

    let hooks_entry = root
        .entry("hooks".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let Some(hooks_obj) = hooks_entry.as_object_mut() else {
        report.errors.push((
            path.clone(),
            format!("campo 'hooks' não é objeto em {}", path.display()),
        ));
        return;
    };

    let session_start_entry = hooks_obj
        .entry("SessionStart".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    let Some(session_start_arr) = session_start_entry.as_array_mut() else {
        report.errors.push((
            path.clone(),
            format!(
                "campo 'hooks.SessionStart' não é array em {}",
                path.display()
            ),
        ));
        return;
    };

    let mut found = false;
    let mut changed = false;
    let mut empty_group_indices = Vec::new();

    for (group_idx, group) in session_start_arr.iter_mut().enumerate() {
        let Some(group_hooks) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
            continue;
        };

        let mut keep_indices = Vec::with_capacity(group_hooks.len());
        for (handler_idx, handler) in group_hooks.iter_mut().enumerate() {
            if is_maestrinho_handler(handler) {
                if !found {
                    found = true;
                    if *handler != desired_handler {
                        *handler = desired_handler.clone();
                        changed = true;
                    }
                    keep_indices.push(handler_idx);
                } else {
                    changed = true;
                }
            } else {
                keep_indices.push(handler_idx);
            }
        }

        if keep_indices.len() != group_hooks.len() {
            let mut filtered = Vec::with_capacity(keep_indices.len());
            for (idx, item) in group_hooks.drain(..).enumerate() {
                if keep_indices.contains(&idx) {
                    filtered.push(item);
                }
            }
            *group_hooks = filtered;
            if group_hooks.is_empty() {
                empty_group_indices.push(group_idx);
            }
        }
    }

    for idx in empty_group_indices.into_iter().rev() {
        session_start_arr.remove(idx);
    }

    if !found {
        session_start_arr.push(serde_json::json!({
            "matcher": "",
            "hooks": [desired_handler],
        }));
        changed = true;
    }

    if !changed {
        report.unchanged.push(path);
        return;
    }

    match write_pretty_json(&path, root) {
        Ok(()) => report.written.push(path),
        Err(err) => report.errors.push((path, err)),
    }
}

fn install_opencode_plugin(home: &Path, report: &mut HookInstallReport) {
    let path = home
        .join(".config")
        .join("opencode")
        .join("plugins")
        .join("maestrinho-session-sync.js");
    let desired = OPENCODE_PLUGIN_CONTENT.as_bytes();
    if let Ok(existing) = fs::read(&path) {
        if existing == desired {
            report.unchanged.push(path);
            return;
        }
    }

    match write_file_atomic(&path, desired) {
        Ok(()) => report.written.push(path),
        Err(err) => report
            .errors
            .push((path.clone(), format!("falha ao gravar {}: {err}", path.display()))),
    }
}

fn has_claude_code_dir(home: &Path) -> bool {
    let claude_dir = home.join(".claude");
    if !claude_dir.is_dir() {
        return false;
    }
    let Ok(entries) = fs::read_dir(&claude_dir) else {
        return true;
    };
    let names: Vec<String> = entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    if names.is_empty() {
        return true;
    }
    if names.iter().any(|name| !name.eq_ignore_ascii_case("skills")) {
        return true;
    }

    let skills_dir = claude_dir.join("skills");
    if !skills_dir.is_dir() {
        return true;
    }
    let Ok(skill_entries) = fs::read_dir(&skills_dir) else {
        return true;
    };
    let skill_names: Vec<String> = skill_entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    // If `~/.claude` only holds `skills/maestrinho/` created by Maestrinho itself, do not treat it as a Claude Code install.
    skill_names.is_empty()
        || skill_names
            .iter()
            .any(|name| !name.eq_ignore_ascii_case(MAESTRINHO_SKILL_NAME))
}

fn has_gemini_cli_dir(home: &Path) -> bool {
    let gemini_dir = home.join(".gemini");
    if !gemini_dir.is_dir() {
        return false;
    }
    let Ok(entries) = fs::read_dir(&gemini_dir) else {
        return true;
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    // Empty `.gemini` dir or anything besides Antigravity's `.gemini/config` counts as a Gemini CLI dir.
    names.is_empty() || names.iter().any(|name| !name.eq_ignore_ascii_case("config"))
}

/// Atomically and non-destructively installs or merges session-capture hooks and plugins
/// for `agy`, `claude`, `gemini`, `codex`, and `opencode` under `home`.
///
/// For `claude`, `gemini`, `codex`, and `opencode`, files are only created/updated when
/// the provider's config directory already existed before this call OR the binary was
/// detected by `ProviderRegistry`. Corrupted JSON files are never overwritten.
pub fn install_maestrinho_hooks_in_home(
    home: &Path,
    detected: DetectedHookProviders,
    is_windows: bool,
) -> HookInstallReport {
    let mut report = HookInstallReport::default();

    // Snapshot pre-existing config directories before writing `agy`'s `~/.gemini/config/hooks.json`
    // so creating `~/.gemini/config` does not falsely trigger Gemini CLI installation.
    let claude_dir_exists = has_claude_code_dir(home);
    let gemini_dir_exists = has_gemini_cli_dir(home);
    let codex_dir_exists = home.join(".codex").is_dir();
    let opencode_dir_exists = home.join(".config").join("opencode").is_dir();

    // 1. Antigravity (`agy`) — ~/.gemini/config/hooks.json
    merge_agy_hooks(home, is_windows, &mut report);

    // 2. Claude Code (`claude`) — ~/.claude/settings.json
    let claude_path = home.join(".claude").join("settings.json");
    if claude_dir_exists || detected.claude {
        let handler = serde_json::json!({
            "type": "command",
            "command": build_hook_command("claude", is_windows),
            "timeout": CLAUDE_HOOK_TIMEOUT_SECS,
        });
        merge_session_start_hook(claude_path, handler, &mut report);
    } else {
        report.skipped.push(claude_path);
    }

    // 3. Gemini CLI (`gemini`) — ~/.gemini/settings.json
    let gemini_path = home.join(".gemini").join("settings.json");
    if gemini_dir_exists || detected.gemini {
        let handler = serde_json::json!({
            "name": MAESTRINHO_HOOK_NAME,
            "type": "command",
            "command": build_hook_command("gemini", is_windows),
            "timeout": GEMINI_HOOK_TIMEOUT_MS,
        });
        merge_session_start_hook(gemini_path, handler, &mut report);
    } else {
        report.skipped.push(gemini_path);
    }

    // 4. Codex (`codex`) — ~/.codex/hooks.json
    let codex_path = home.join(".codex").join("hooks.json");
    if codex_dir_exists || detected.codex {
        let handler = serde_json::json!({
            "type": "command",
            "command": build_hook_command("codex", is_windows),
            "timeout": CODEX_HOOK_TIMEOUT_SECS,
        });
        merge_session_start_hook(codex_path, handler, &mut report);
    } else {
        report.skipped.push(codex_path);
    }

    // 5. OpenCode (`opencode`) — ~/.config/opencode/plugins/maestrinho-session-sync.js
    let opencode_path = home
        .join(".config")
        .join("opencode")
        .join("plugins")
        .join("maestrinho-session-sync.js");
    if opencode_dir_exists || detected.opencode {
        install_opencode_plugin(home, &mut report);
    } else {
        report.skipped.push(opencode_path);
    }

    report
}

pub fn install_maestrinho_hooks_for_current_user(
    registry: &ProviderRegistry,
) -> HookInstallReport {
    let Some(home) = resolve_user_home_dir() else {
        return HookInstallReport::default();
    };
    let detected = DetectedHookProviders::from_registry(registry);
    install_maestrinho_hooks_in_home(&home, detected, cfg!(windows))
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::collections::{HashMap, HashSet};
    use std::ffi::OsString;
    use std::sync::Arc;
    use std::time::Duration;

    use crate::providers::cli::CliProvider;
    use crate::providers::{EnvLookup, ProbeResult, ProcessProbe};

    struct TempHomeGuard(PathBuf);

    impl TempHomeGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-hooks-{label}-Área Café-{}-{nanos}-{seq}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp home");
            Self(dir)
        }
    }

    impl Drop for TempHomeGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    struct MockEnv {
        vars: HashMap<String, OsString>,
        files: HashSet<PathBuf>,
    }

    impl EnvLookup for MockEnv {
        fn var_os(&self, key: &str) -> Option<OsString> {
            self.vars.get(key).cloned()
        }

        fn is_file(&self, path: &Path) -> bool {
            self.files.contains(path)
        }
    }

    struct PanicProbe;

    impl ProcessProbe for PanicProbe {
        fn run_status(&self, _program: &Path, _args: &[&str], _timeout: Duration) -> ProbeResult {
            panic!("hook installation detection must not spawn auth status probes");
        }
    }

    #[test]
    fn builds_exact_windows_and_unix_shell_guardrails() {
        assert_eq!(
            build_hook_command("agy", true),
            "if defined MAESTRINHO_IPC_ADDR (maestrinho-cli hook-session --provider agy) else (echo {})"
        );
        assert_eq!(
            build_hook_command("gemini", true),
            "if defined MAESTRINHO_IPC_ADDR (maestrinho-cli hook-session --provider gemini) else (echo {})"
        );
        assert_eq!(
            build_hook_command("codex", true),
            "if defined MAESTRINHO_IPC_ADDR (maestrinho-cli hook-session --provider codex) else (echo {})"
        );
        assert_eq!(
            build_hook_command("claude", true),
            "if defined MAESTRINHO_IPC_ADDR maestrinho-cli hook-session --provider claude"
        );

        assert_eq!(
            build_hook_command("agy", false),
            "if [ -n \"$MAESTRINHO_IPC_ADDR\" ]; then maestrinho-cli hook-session --provider agy; else printf '{}\\n'; fi"
        );
        assert_eq!(
            build_hook_command("gemini", false),
            "if [ -n \"$MAESTRINHO_IPC_ADDR\" ]; then maestrinho-cli hook-session --provider gemini; else printf '{}\\n'; fi"
        );
        assert_eq!(
            build_hook_command("codex", false),
            "if [ -n \"$MAESTRINHO_IPC_ADDR\" ]; then maestrinho-cli hook-session --provider codex; else printf '{}\\n'; fi"
        );
        assert_eq!(
            build_hook_command("claude", false),
            "if [ -n \"$MAESTRINHO_IPC_ADDR\" ]; then maestrinho-cli hook-session --provider claude; fi"
        );
    }

    #[test]
    fn clean_home_does_not_pollute_absent_providers_and_is_idempotent() {
        let home = TempHomeGuard::new("clean");
        let none_detected = DetectedHookProviders::default();

        let first = install_maestrinho_hooks_in_home(&home.0, none_detected, true);
        let agy_hooks = home.0.join(".gemini").join("config").join("hooks.json");
        assert_eq!(first.written, vec![agy_hooks.clone()]);
        assert!(first.unchanged.is_empty());
        assert_eq!(first.skipped.len(), 4);
        assert!(first.errors.is_empty());

        // Absent provider directories/files must NOT be created.
        assert!(!home.0.join(".claude").exists());
        assert!(!home.0.join(".gemini").join("settings.json").exists());
        assert!(!home.0.join(".codex").exists());
        assert!(!home.0.join(".config").exists());

        // Verify agy hooks.json structure.
        let agy_json: Value =
            serde_json::from_str(&fs::read_to_string(&agy_hooks).unwrap()).expect("agy json");
        let sync = &agy_json[MAESTRINHO_HOOK_NAME];
        assert_eq!(sync["SessionStart"][0]["type"], "command");
        assert_eq!(sync["SessionStart"][0]["timeout"], AGY_HOOK_TIMEOUT_SECS);
        assert_eq!(
            sync["SessionStart"][0]["command"],
            build_hook_command("agy", true)
        );
        assert_eq!(sync["PreInvocation"][0]["type"], "command");
        assert_eq!(sync["PreInvocation"][0]["timeout"], AGY_HOOK_TIMEOUT_SECS);
        assert_eq!(
            sync["PreInvocation"][0]["command"],
            build_hook_command("agy", true)
        );

        // Second run must be completely idempotent (does not trigger gemini from .gemini/config).
        let second = install_maestrinho_hooks_in_home(&home.0, none_detected, true);
        assert!(second.written.is_empty());
        assert_eq!(second.unchanged, vec![agy_hooks]);
        assert_eq!(second.skipped.len(), 4);
        assert!(second.errors.is_empty());
        assert!(!home.0.join(".gemini").join("settings.json").exists());
    }

    #[test]
    fn merges_nondestructively_for_all_providers_deduplicates_and_is_idempotent() {
        let home = TempHomeGuard::new("merge-all");

        // Pre-populate existing user configs for agy, claude, gemini, codex, opencode.
        let agy_path = home.0.join(".gemini").join("config").join("hooks.json");
        fs::create_dir_all(agy_path.parent().unwrap()).unwrap();
        fs::write(
            &agy_path,
            "\u{feff}{\n  \"user-lint\": { \"PostToolUse\": [] }\n}\n",
        )
        .unwrap();

        let claude_path = home.0.join(".claude").join("settings.json");
        fs::create_dir_all(claude_path.parent().unwrap()).unwrap();
        fs::write(
            &claude_path,
            r#"{
  "model": "claude-sonnet-4-5",
  "hooks": {
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo guard" }] }],
    "SessionStart": [
      { "matcher": "startup", "hooks": [{ "type": "command", "command": "echo welcome" }] },
      { "matcher": "", "hooks": [{ "type": "command", "command": "maestrinho-cli hook-session --provider claude" }] }
    ]
  }
}"#,
        )
        .unwrap();

        let gemini_path = home.0.join(".gemini").join("settings.json");
        fs::write(
            &gemini_path,
            r#"{
  "security": { "auth": { "selectedType": "oauth-personal" } },
  "ide": { "enabled": true }
}"#,
        )
        .unwrap();

        let codex_path = home.0.join(".codex").join("hooks.json");
        fs::create_dir_all(codex_path.parent().unwrap()).unwrap();
        fs::write(
            &codex_path,
            r#"{
  "hooks": {
    "SessionStart": [
      { "matcher": "", "hooks": [{ "type": "command", "command": "echo codex-user" }] }
    ]
  }
}"#,
        )
        .unwrap();

        fs::create_dir_all(home.0.join(".config").join("opencode")).unwrap();

        let first = install_maestrinho_hooks_in_home(&home.0, DetectedHookProviders::default(), false);
        assert_eq!(first.written.len(), 5);
        assert!(first.unchanged.is_empty());
        assert!(first.skipped.is_empty());
        assert!(first.errors.is_empty());

        // Antigravity: preserves user-lint alongside maestrinho-session-sync.
        let agy_json: Value = serde_json::from_str(&fs::read_to_string(&agy_path).unwrap()).unwrap();
        assert!(agy_json.get("user-lint").is_some());
        assert_eq!(
            agy_json[MAESTRINHO_HOOK_NAME]["SessionStart"][0]["command"],
            build_hook_command("agy", false)
        );

        // Claude: preserves model, PreToolUse, user SessionStart, and upgrades existing Maestrinho entry in-place.
        let claude_json: Value =
            serde_json::from_str(&fs::read_to_string(&claude_path).unwrap()).unwrap();
        assert_eq!(claude_json["model"], "claude-sonnet-4-5");
        assert!(claude_json["hooks"]["PreToolUse"].is_array());
        let claude_starts = claude_json["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(claude_starts.len(), 2);
        assert_eq!(claude_starts[0]["hooks"][0]["command"], "echo welcome");
        assert_eq!(
            claude_starts[1]["hooks"][0]["command"],
            build_hook_command("claude", false)
        );

        // Gemini: preserves security & ide, adds named maestrinho-session-sync entry.
        let gemini_json: Value =
            serde_json::from_str(&fs::read_to_string(&gemini_path).unwrap()).unwrap();
        assert_eq!(gemini_json["ide"]["enabled"], true);
        let gemini_handler = &gemini_json["hooks"]["SessionStart"][0]["hooks"][0];
        assert_eq!(gemini_handler["name"], MAESTRINHO_HOOK_NAME);
        assert_eq!(gemini_handler["timeout"], GEMINI_HOOK_TIMEOUT_MS);
        assert_eq!(gemini_handler["command"], build_hook_command("gemini", false));

        // Codex: preserves user SessionStart and appends Maestrinho hook.
        let codex_json: Value =
            serde_json::from_str(&fs::read_to_string(&codex_path).unwrap()).unwrap();
        let codex_starts = codex_json["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(codex_starts.len(), 2);
        assert_eq!(codex_starts[0]["hooks"][0]["command"], "echo codex-user");
        assert_eq!(
            codex_starts[1]["hooks"][0]["command"],
            build_hook_command("codex", false)
        );

        // OpenCode plugin: zero-deps JS checking env vars and calling bind-session.
        let opencode_plugin = home
            .0
            .join(".config")
            .join("opencode")
            .join("plugins")
            .join("maestrinho-session-sync.js");
        let plugin_src = fs::read_to_string(&opencode_plugin).unwrap();
        assert!(plugin_src.contains("MAESTRINHO_IPC_ADDR"));
        assert!(plugin_src.contains("MAESTRINHO_TOKEN"));
        assert!(plugin_src.contains("bind-session"));
        assert!(plugin_src.contains("session.created"));
        assert!(plugin_src.contains("session.updated"));
        assert!(plugin_src.contains("props.info?.parentID"));
        assert!(plugin_src.contains("props.session?.parentID"));
        assert!(plugin_src.contains("lastBoundSessionId = null"));

        // Second run is 100% idempotent with zero writes.
        let second =
            install_maestrinho_hooks_in_home(&home.0, DetectedHookProviders::default(), false);
        assert!(second.written.is_empty());
        assert_eq!(second.unchanged.len(), 5);
        assert!(second.skipped.is_empty());
        assert!(second.errors.is_empty());
    }

    #[test]
    fn installs_when_detected_by_provider_registry_even_without_existing_config_dirs() {
        let home = TempHomeGuard::new("detected");
        let bin_dir = r"C:\Tools\Agents";
        let claude_exe = PathBuf::from(bin_dir).join("claude.exe");
        let opencode_exe = PathBuf::from(bin_dir).join("opencode.exe");

        let env = Arc::new(MockEnv {
            vars: HashMap::from([("PATH".to_string(), OsString::from(bin_dir))]),
            files: HashSet::from([claude_exe, opencode_exe]),
        });
        let probe = Arc::new(PanicProbe);
        let registry = ProviderRegistry::new(vec![
            Arc::new(CliProvider::claude_code(
                env.clone(),
                probe.clone(),
                Duration::from_secs(1),
                true,
            )),
            Arc::new(CliProvider::gemini_cli(
                env.clone(),
                probe.clone(),
                Duration::from_secs(1),
                true,
            )),
            Arc::new(CliProvider::codex(
                env.clone(),
                probe.clone(),
                Duration::from_secs(1),
                true,
            )),
            Arc::new(CliProvider::open_code(
                env,
                probe,
                Duration::from_secs(1),
                true,
            )),
        ]);

        let detected = DetectedHookProviders::from_registry(&registry);
        assert_eq!(
            detected,
            DetectedHookProviders {
                claude: true,
                gemini: false,
                codex: false,
                opencode: true,
            }
        );

        let report = install_maestrinho_hooks_in_home(&home.0, detected, true);
        assert_eq!(report.written.len(), 3); // agy, claude, opencode
        assert_eq!(report.skipped.len(), 2); // gemini, codex
        assert!(report.errors.is_empty());
        assert!(home.0.join(".claude").join("settings.json").is_file());
        assert!(home
            .0
            .join(".config")
            .join("opencode")
            .join("plugins")
            .join("maestrinho-session-sync.js")
            .is_file());
        assert!(!home.0.join(".gemini").join("settings.json").exists());
        assert!(!home.0.join(".codex").exists());
    }

    #[test]
    fn refuses_to_overwrite_corrupted_or_invalid_schema_json_files() {
        let home = TempHomeGuard::new("corrupt");

        let agy_path = home.0.join(".gemini").join("config").join("hooks.json");
        fs::create_dir_all(agy_path.parent().unwrap()).unwrap();
        fs::write(&agy_path, "{broken-agy-json").unwrap();

        let claude_path = home.0.join(".claude").join("settings.json");
        fs::create_dir_all(claude_path.parent().unwrap()).unwrap();
        fs::write(&claude_path, r#"["not-an-object"]"#).unwrap();

        let gemini_path = home.0.join(".gemini").join("settings.json");
        fs::write(&gemini_path, r#"{"hooks": "not-an-object"}"#).unwrap();

        let codex_path = home.0.join(".codex").join("hooks.json");
        fs::create_dir_all(codex_path.parent().unwrap()).unwrap();
        fs::write(&codex_path, r#"{"hooks": {"SessionStart": {}}}"#).unwrap();

        fs::create_dir_all(home.0.join(".config").join("opencode")).unwrap();

        let report = install_maestrinho_hooks_in_home(&home.0, DetectedHookProviders::default(), true);
        assert_eq!(report.errors.len(), 4);
        assert_eq!(report.written.len(), 1); // opencode plugin still succeeds

        // Every invalid file must remain byte-for-byte intact.
        assert_eq!(fs::read_to_string(&agy_path).unwrap(), "{broken-agy-json");
        assert_eq!(
            fs::read_to_string(&claude_path).unwrap(),
            r#"["not-an-object"]"#
        );
        assert_eq!(
            fs::read_to_string(&gemini_path).unwrap(),
            r#"{"hooks": "not-an-object"}"#
        );
        assert_eq!(
            fs::read_to_string(&codex_path).unwrap(),
            r#"{"hooks": {"SessionStart": {}}}"#
        );
    }

    #[test]
    fn skill_install_alone_does_not_trigger_claude_or_gemini_hook_installation() {
        let home = TempHomeGuard::new("skill-plus-hooks");
        let none_detected = DetectedHookProviders::default();
        let agy_hooks = home.0.join(".gemini").join("config").join("hooks.json");
        let claude_settings = home.0.join(".claude").join("settings.json");
        let gemini_settings = home.0.join(".gemini").join("settings.json");

        // Launch 1: hooks run, then skill installer creates ~/.claude/skills/maestrinho and ~/.gemini/config/skills/maestrinho.
        let first_hooks = install_maestrinho_hooks_in_home(&home.0, none_detected, true);
        assert_eq!(first_hooks.written, vec![agy_hooks.clone()]);
        assert!(first_hooks.skipped.contains(&claude_settings));
        assert!(first_hooks.skipped.contains(&gemini_settings));

        let skill_report = crate::skills::install_maestrinho_skill_in_home(&home.0);
        assert_eq!(skill_report.written.len(), 3);
        assert!(home
            .0
            .join(".claude")
            .join("skills")
            .join(MAESTRINHO_SKILL_NAME)
            .join("SKILL.md")
            .is_file());

        // Launch 2: hooks must still skip ~/.claude/settings.json and ~/.gemini/settings.json without polluting HOME.
        let second_hooks = install_maestrinho_hooks_in_home(&home.0, none_detected, true);
        assert!(second_hooks.written.is_empty());
        assert_eq!(second_hooks.unchanged, vec![agy_hooks]);
        assert!(second_hooks.skipped.contains(&claude_settings));
        assert!(second_hooks.skipped.contains(&gemini_settings));
        assert!(second_hooks.errors.is_empty());
        assert!(!claude_settings.exists());
        assert!(!gemini_settings.exists());

        // Once the user adds another Claude skill or config file, ~/.claude is treated as a real Claude install.
        fs::create_dir_all(home.0.join(".claude").join("skills").join("user-skill")).unwrap();
        let third_hooks = install_maestrinho_hooks_in_home(&home.0, none_detected, true);
        assert_eq!(third_hooks.written, vec![claude_settings.clone()]);
        assert!(claude_settings.is_file());
    }
}
