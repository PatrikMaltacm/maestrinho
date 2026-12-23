use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize as PortablePtySize};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const DEFAULT_PTY_COLS: u16 = 80;
pub const DEFAULT_PTY_ROWS: u16 = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum PtyError {
    #[error("id de sessão PTY inválido: {0}")]
    InvalidSessionId(String),
    #[error("sessão PTY já existe: {0}")]
    AlreadyExists(String),
    #[error("sessão PTY não encontrada: {0}")]
    NotFound(String),
    #[error("diretório de trabalho (cwd) inválido: {0}")]
    InvalidCwd(String),
    #[error("dimensões de terminal inválidas: {0}")]
    InvalidSize(String),
    #[error("comando PTY inválido: {0}")]
    InvalidCommand(String),
    #[error("falha ao iniciar PTY: {0}")]
    SpawnFailed(String),
    #[error("falha de I/O no PTY: {0}")]
    Io(String),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtySize {
    pub cols: u16,
    pub rows: u16,
}

impl Default for PtySize {
    fn default() -> Self {
        Self {
            cols: DEFAULT_PTY_COLS,
            rows: DEFAULT_PTY_ROWS,
        }
    }
}

pub fn validate_pty_size(cols: u16, rows: u16) -> Result<PtySize, PtyError> {
    if cols == 0 || rows == 0 {
        return Err(PtyError::InvalidSize(format!(
            "cols e rows devem ser maiores que zero (recebido {cols}x{rows})"
        )));
    }
    Ok(PtySize { cols, rows })
}

pub fn validate_cwd(cwd: &str) -> Result<PathBuf, PtyError> {
    if cwd.trim().is_empty() || cwd.contains('\0') {
        return Err(PtyError::InvalidCwd(
            "cwd vazio ou contendo byte nulo".to_string(),
        ));
    }

    let path = PathBuf::from(cwd);
    if !path.is_absolute() {
        return Err(PtyError::InvalidCwd(format!(
            "cwd deve ser um caminho absoluto: {cwd}"
        )));
    }

    let meta = std::fs::metadata(&path).map_err(|err| {
        PtyError::InvalidCwd(format!("não foi possível acessar '{cwd}': {err}"))
    })?;
    if !meta.is_dir() {
        return Err(PtyError::InvalidCwd(format!(
            "cwd não é um diretório: {cwd}"
        )));
    }

    Ok(path)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnRequest {
    pub id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub project_root: Option<String>,
    pub floor_id: String,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: String,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnResponse {
    pub id: String,
    pub floor_id: String,
    pub backend: String,
    pub pid: Option<u32>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PtyExitStatus {
    pub exit_code: Option<u32>,
    pub signal: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedSpawnConfig {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub size: PtySize,
}

pub fn default_shell_command() -> String {
    #[cfg(windows)]
    {
        "powershell.exe".to_string()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "/bin/sh".to_string())
    }
}

pub fn resolve_spawn_config(req: &PtySpawnRequest) -> Result<ResolvedSpawnConfig, PtyError> {
    let cwd = validate_cwd(&req.cwd)?;
    let size = validate_pty_size(
        req.cols.unwrap_or(DEFAULT_PTY_COLS),
        req.rows.unwrap_or(DEFAULT_PTY_ROWS),
    )?;

    let command = match req.command.as_deref() {
        None => default_shell_command(),
        Some(cmd) => {
            if cmd.trim().is_empty() || cmd.contains('\0') || cmd.contains('\r') || cmd.contains('\n')
            {
                return Err(PtyError::InvalidCommand(
                    "comando vazio ou contendo byte nulo/quebra de linha".to_string(),
                ));
            }
            cmd.to_string()
        }
    };

    for arg in &req.args {
        if arg.contains('\0') || arg.contains('\r') || arg.contains('\n') {
            return Err(PtyError::InvalidCommand(
                "argumento contém byte nulo ou quebra de linha".to_string(),
            ));
        }
    }

    #[cfg(windows)]
    if is_windows_batch_script(Path::new(&command)) {
        validate_windows_batch_value(&command, "comando batch")?;
        for arg in &req.args {
            validate_windows_batch_value(arg, "argumento batch")?;
        }
    }

    for (key, value) in &req.env {
        if key.trim().is_empty() || key.contains('\0') || key.contains('=') || value.contains('\0')
        {
            return Err(PtyError::InvalidCommand(format!(
                "variável de ambiente inválida: '{key}'"
            )));
        }
    }

    Ok(ResolvedSpawnConfig {
        command,
        args: req.args.clone(),
        cwd,
        env: req.env.clone(),
        size,
    })
}

pub fn is_windows_batch_script(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
        .unwrap_or(false)
}

/// Rejects `cmd.exe` metacharacters and control newlines so `.cmd`/`.bat` shim launches cannot
/// execute injected shell commands, while preserving spaces, Unicode accents, and normal path chars.
pub fn validate_windows_batch_value(value: &str, label: &str) -> Result<(), PtyError> {
    if value.contains('\0')
        || value.contains('\r')
        || value.contains('\n')
        || value.chars().any(|c| {
            matches!(
                c,
                '"' | '&' | '|' | '<' | '>' | '^' | '%' | '!'
            )
        })
    {
        return Err(PtyError::InvalidCommand(format!(
            "{label} contém caractere não permitido para execução via cmd.exe"
        )));
    }
    Ok(())
}

#[cfg(windows)]
pub fn windows_comspec() -> std::ffi::OsString {
    std::env::var_os("ComSpec")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| std::ffi::OsString::from("cmd.exe"))
}

#[cfg(windows)]
pub fn build_windows_batch_raw_arg(script: &Path, args: &[&str]) -> Result<String, PtyError> {
    let script_str = script.to_string_lossy();
    validate_windows_batch_value(&script_str, "comando batch")?;

    let mut inner = format!("\"{script_str}\"");
    for arg in args {
        validate_windows_batch_value(arg, "argumento batch")?;
        inner.push(' ');
        if arg.is_empty()
            || arg
                .chars()
                .any(|c| c.is_whitespace() || matches!(c, '=' | ',' | ';' | '(' | ')'))
        {
            inner.push('"');
            inner.push_str(arg);
            inner.push('"');
        } else {
            inner.push_str(arg);
        }
    }

    Ok(format!("\"{inner}\""))
}

pub trait PtyControl: Send + Sync {
    fn resize(&self, size: PtySize) -> Result<(), PtyError>;
    fn pid(&self) -> Option<u32>;
    fn try_wait(&self) -> Result<Option<PtyExitStatus>, PtyError>;
    fn close_master(&self);
    fn kill(&self) -> Result<(), PtyError>;
}

pub struct SpawnedPty {
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    pub control: Box<dyn PtyControl>,
}

/// Cross-platform execution backend abstraction prepared for local, WSL, SSH, and Docker backends.
pub trait ExecutionBackend: Send + Sync {
    fn kind(&self) -> &'static str;
    fn spawn(&self, config: &ResolvedSpawnConfig) -> Result<SpawnedPty, PtyError>;
}

struct LocalPtyControl {
    // Separate locks guarantee resize/pid never block on child wait/kill.
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    child: Mutex<Box<dyn Child + Send>>,
    pid: Option<u32>,
}

impl PtyControl for LocalPtyControl {
    fn resize(&self, size: PtySize) -> Result<(), PtyError> {
        let valid = validate_pty_size(size.cols, size.rows)?;
        let guard = self
            .master
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let master = guard.as_ref().ok_or_else(|| {
            PtyError::Io("master PTY já foi encerrado".to_string())
        })?;
        master
            .resize(PortablePtySize {
                rows: valid.rows,
                cols: valid.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| PtyError::Io(format!("falha ao redimensionar PTY: {err}")))
    }

    fn pid(&self) -> Option<u32> {
        self.pid
    }

    fn try_wait(&self) -> Result<Option<PtyExitStatus>, PtyError> {
        let mut child = self
            .child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        child
            .try_wait()
            .map(|status| {
                status.map(|s| PtyExitStatus {
                    exit_code: Some(s.exit_code()),
                    signal: s.signal().map(ToOwned::to_owned),
                })
            })
            .map_err(|err| PtyError::Io(format!("falha ao consultar status do PTY: {err}")))
    }

    fn close_master(&self) {
        let master = self
            .master
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        drop(master);
    }

    fn kill(&self) -> Result<(), PtyError> {
        let mut first_err: Option<PtyError> = None;

        // Avoid killing a recycled PID if the child process already exited.
        let still_running = {
            let mut child = self
                .child
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match child.try_wait() {
                Ok(Some(_)) => false,
                Ok(None) => true,
                Err(err) => {
                    first_err = Some(PtyError::Io(format!(
                        "falha ao verificar estado do PTY antes de kill: {err}"
                    )));
                    true
                }
            }
        };

        if still_running {
            #[cfg(windows)]
            if let Some(pid) = self.pid {
                kill_process_tree_windows(pid);
            }

            {
                let mut child = self
                    .child
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if let Err(err) = child.kill() {
                    if first_err.is_none() {
                        first_err = Some(PtyError::Io(format!(
                            "falha ao encerrar processo PTY: {err}"
                        )));
                    }
                }
            }

            let deadline = Instant::now() + Duration::from_secs(1);
            while Instant::now() < deadline {
                let mut child = self
                    .child
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if !matches!(child.try_wait(), Ok(None)) {
                    break;
                }
                drop(child);
                thread::sleep(Duration::from_millis(20));
            }
        }

        // Dropping the ConPTY master closes the console handle and unblocks pending reads.
        self.close_master();

        if let Some(err) = first_err {
            // Re-check exit state: if process actually exited, treat kill as success.
            if matches!(self.try_wait(), Ok(Some(_))) {
                return Ok(());
            }
            return Err(err);
        }

        Ok(())
    }
}

#[cfg(windows)]
fn kill_process_tree_windows(pid: u32) {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[derive(Debug, Default)]
pub struct LocalPtyBackend;

impl LocalPtyBackend {
    pub fn new() -> Self {
        Self
    }
}

fn ensure_essential_env(cmd: &mut CommandBuilder, user_env: &BTreeMap<String, String>) {
    #[cfg(windows)]
    const ESSENTIAL_VARS: &[&str] = &["PATH", "LOCALAPPDATA", "USERPROFILE", "SYSTEMROOT", "ComSpec"];
    #[cfg(not(windows))]
    const ESSENTIAL_VARS: &[&str] = &["PATH", "HOME"];

    for var_name in ESSENTIAL_VARS {
        let provided_by_user = user_env
            .keys()
            .any(|k| k.eq_ignore_ascii_case(var_name));
        if !provided_by_user && cmd.get_env(var_name).is_none() {
            if let Some(val) = std::env::var_os(var_name) {
                cmd.env(var_name, val);
            }
        }
    }

    let has_term = user_env.keys().any(|k| k.eq_ignore_ascii_case("TERM"));
    if !has_term && cmd.get_env("TERM").is_none() {
        cmd.env("TERM", "xterm-256color");
    }

    let has_colorterm = user_env.keys().any(|k| k.eq_ignore_ascii_case("COLORTERM"));
    if !has_colorterm && cmd.get_env("COLORTERM").is_none() {
        cmd.env("COLORTERM", "truecolor");
    }
}

fn build_command(config: &ResolvedSpawnConfig) -> Result<CommandBuilder, PtyError> {
    let mut cmd = if cfg!(windows) && is_windows_batch_script(Path::new(&config.command)) {
        validate_windows_batch_value(&config.command, "comando batch")?;
        for arg in &config.args {
            validate_windows_batch_value(arg, "argumento batch")?;
        }

        #[cfg(windows)]
        let mut cmd = CommandBuilder::new(windows_comspec());
        #[cfg(not(windows))]
        let mut cmd = CommandBuilder::new("cmd.exe");

        // Using `call` keeps the first token after `/c` unquoted so `cmd.exe /s /c` does not
        // strip outer quotes when multiple arguments (e.g. script path and arg values) are quoted.
        cmd.arg("/d");
        cmd.arg("/s");
        cmd.arg("/c");
        cmd.arg("call");
        cmd.arg(&config.command);
        for arg in &config.args {
            cmd.arg(arg);
        }
        cmd
    } else {
        let mut cmd = CommandBuilder::new(&config.command);
        for arg in &config.args {
            cmd.arg(arg);
        }
        cmd
    };

    cmd.cwd(clean_cwd_for_pty(&config.cwd));
    ensure_essential_env(&mut cmd, &config.env);
    for (key, value) in &config.env {
        cmd.env(key, value);
    }
    Ok(cmd)
}

fn clean_cwd_for_pty(cwd: &Path) -> &Path {
    cwd
}

impl ExecutionBackend for LocalPtyBackend {
    fn kind(&self) -> &'static str {
        "local"
    }

    fn spawn(&self, config: &ResolvedSpawnConfig) -> Result<SpawnedPty, PtyError> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PortablePtySize {
                rows: config.size.rows,
                cols: config.size.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| PtyError::SpawnFailed(format!("openpty falhou: {err}")))?;

        let cmd = build_command(config)?;
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|err| PtyError::SpawnFailed(format!("spawn_command falhou: {err}")))?;

        // Explicitly drop the slave handle immediately so EOF propagates when the child exits.
        drop(pair.slave);

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|err| PtyError::SpawnFailed(format!("try_clone_reader falhou: {err}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|err| PtyError::SpawnFailed(format!("take_writer falhou: {err}")))?;

        let pid = child.process_id();
        let control = LocalPtyControl {
            master: Mutex::new(Some(pair.master)),
            child: Mutex::new(child),
            pid,
        };

        Ok(SpawnedPty {
            reader,
            writer,
            control: Box::new(control),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_batch_validation_and_pty_spawn_with_spaces_and_accents() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-pty-batch-Área Café-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp batch dir");
        let shim = dir.join("agent shim.cmd");
        std::fs::write(
            &shim,
            "@echo off\r\necho SHIM_OK:%~1:%~2\r\nexit /b 0\r\n",
        )
        .expect("write temp cmd shim");

        let dir_str = dir.to_string_lossy().into_owned();
        let shim_str = shim.to_string_lossy().into_owned();

        // Reject cmd.exe metacharacters and control newlines in batch spawn requests.
        for bad_arg in ["ok&calc", "a|b", "%PATH%", "!X!", "a\nb", "a\rb", "\"x\""] {
            let err = resolve_spawn_config(&PtySpawnRequest {
                id: None,
                node_id: None,
                role_id: None,
                project_root: None,
                floor_id: "floor-ground".to_string(),
                command: Some(shim_str.clone()),
                args: vec![bad_arg.to_string()],
                cwd: dir_str.clone(),
                env: BTreeMap::new(),
                cols: Some(80),
                rows: Some(24),
            });
            assert!(
                matches!(err, Err(PtyError::InvalidCommand(_))),
                "expected InvalidCommand for {bad_arg:?}, got {err:?}"
            );
        }

        // Valid `.cmd` shim with spaces + accents spawns cleanly through ConPTY (no OS error 193).
        let config = resolve_spawn_config(&PtySpawnRequest {
            id: None,
            node_id: None,
            role_id: None,
            project_root: None,
            floor_id: "floor-ground".to_string(),
            command: Some(shim_str),
            args: vec!["--model".to_string(), "claude sonnet".to_string()],
            cwd: dir_str,
            env: BTreeMap::new(),
            cols: Some(80),
            rows: Some(24),
        })
        .expect("resolve batch spawn config");

        let spawned = LocalPtyBackend::new()
            .spawn(&config)
            .expect("spawn .cmd shim via ConPTY");

        let mut reader = spawned.reader;
        let control = spawned.control;
        let mut writer = spawned.writer;

        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut buf = [0u8; 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });

        let mut collected = Vec::new();
        let mut replied_dsr = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut exit_status = None;

        while Instant::now() < deadline {
            while let Ok(chunk) = rx.try_recv() {
                collected.extend_from_slice(&chunk);
                if !replied_dsr && collected.windows(4).any(|w| w == b"\x1b[6n") {
                    replied_dsr = true;
                    let _ = writer.write_all(b"\x1b[1;1R");
                    let _ = writer.flush();
                }
            }
            if exit_status.is_none() {
                exit_status = control.try_wait().expect("try_wait");
            }
            let output_now = String::from_utf8_lossy(&collected);
            if exit_status.is_some() && output_now.contains("SHIM_OK:--model:claude sonnet") {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }

        // Wait briefly for any trailing ConPTY output flush after process exit.
        let drain_deadline = Instant::now() + Duration::from_millis(300);
        while Instant::now() < drain_deadline {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(chunk) => collected.extend_from_slice(&chunk),
                Err(_) => {
                    if String::from_utf8_lossy(&collected).contains("SHIM_OK:--model:claude sonnet")
                    {
                        break;
                    }
                }
            }
        }
        control.close_master();

        let output = String::from_utf8_lossy(&collected);
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(
            exit_status.and_then(|s| s.exit_code),
            Some(0),
            "unexpected exit status; output={output:?}"
        );
        assert!(
            output.contains("SHIM_OK:--model:claude sonnet"),
            "expected shim output with quoted arg, got {output:?}"
        );
    }
}
