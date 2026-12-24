pub mod agy;
pub mod cli;
pub mod registry;
pub mod shell;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::contracts::ProviderKind;
use crate::pty::backend::{
    is_windows_batch_script, validate_cwd, validate_windows_batch_value, PtySpawnRequest,
};
#[cfg(windows)]
use crate::pty::backend::{build_windows_batch_raw_arg, windows_comspec};

pub const DEFAULT_STATUS_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum ProviderError {
    #[error("provider não encontrado: {0}")]
    NotFound(String),
    #[error("provider não instalado: {0}")]
    NotInstalled(String),
    #[error("opção inválida para provider: {0}")]
    InvalidOption(String),
    #[error("cwd inválido para o Floor: {0}")]
    InvalidCwd(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "state", content = "message", rename_all = "camelCase")]
pub enum ProviderAuthStatus {
    Authenticated,
    Unauthenticated,
    NotRequired,
    NotInstalled,
    Timeout,
    Error(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub kind: ProviderKind,
    pub label: String,
    pub installed: bool,
    pub executable_path: Option<String>,
    pub supports_login: bool,
    pub supports_model_flag: bool,
    pub status: ProviderAuthStatus,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchOptions {
    pub model: Option<String>,
    #[serde(default)]
    pub resume_session_id: Option<String>,
    #[serde(default)]
    pub extra_args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderLaunchSpec {
    pub provider_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
}

impl ProviderLaunchSpec {
    pub fn into_pty_spawn_request(
        self,
        floor_id: String,
        id: Option<String>,
        cols: Option<u16>,
        rows: Option<u16>,
    ) -> PtySpawnRequest {
        PtySpawnRequest {
            id,
            node_id: None,
            role_id: None,
            project_root: None,
            floor_id,
            command: Some(self.command),
            args: self.args,
            cwd: self.cwd,
            env: self.env,
            cols,
            rows,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeResult {
    Exited(Option<i32>),
    Timeout,
    SpawnError(String),
}

/// Abstract subprocess runner so status checks can be tested without real CLIs or user keyrings.
pub trait ProcessProbe: Send + Sync {
    /// Runs `program` with `args` without capturing or logging stdout/stderr (prevents token leaks).
    fn run_status(&self, program: &Path, args: &[&str], timeout: Duration) -> ProbeResult;
}

/// Abstract environment and filesystem probe for deterministic cross-platform discovery tests.
pub trait EnvLookup: Send + Sync {
    fn var_os(&self, key: &str) -> Option<OsString>;
    fn is_file(&self, path: &Path) -> bool;
}

#[derive(Debug, Default)]
pub struct SystemEnvLookup;

impl EnvLookup for SystemEnvLookup {
    fn var_os(&self, key: &str) -> Option<OsString> {
        std::env::var_os(key)
    }

    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }
}

#[derive(Debug, Default)]
pub struct SystemProcessProbe;

impl ProcessProbe for SystemProcessProbe {
    fn run_status(&self, program: &Path, args: &[&str], timeout: Duration) -> ProbeResult {
        #[cfg(windows)]
        let mut cmd = if is_windows_batch_script(program) {
            use std::os::windows::process::CommandExt;
            let raw = match build_windows_batch_raw_arg(program, args) {
                Ok(raw) => raw,
                Err(err) => return ProbeResult::SpawnError(err.to_string()),
            };
            let mut cmd = Command::new(windows_comspec());
            cmd.args(["/d", "/s", "/c"]).raw_arg(raw);
            cmd
        } else {
            let mut cmd = Command::new(program);
            cmd.args(args);
            cmd
        };

        #[cfg(not(windows))]
        let mut cmd = {
            let mut cmd = Command::new(program);
            cmd.args(args);
            cmd
        };

        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => return ProbeResult::SpawnError(format!("falha ao executar probe: {err}")),
        };

        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return ProbeResult::Exited(status.code()),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return ProbeResult::Timeout;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(err) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return ProbeResult::SpawnError(format!(
                        "falha ao aguardar status do probe: {err}"
                    ));
                }
            }
        }
    }
}

pub fn validate_floor_cwd(floor_cwd: &str) -> Result<String, ProviderError> {
    let path = validate_cwd(floor_cwd).map_err(|err| ProviderError::InvalidCwd(err.to_string()))?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn validate_model_flag(model: &str) -> Result<String, ProviderError> {
    let trimmed = model.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains('\0')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(ProviderError::InvalidOption(
            "valor de --model inválido: não pode ser vazio, iniciar com '-', conter byte nulo, controle ou whitespace".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_session_id(id: &str) -> Result<String, ProviderError> {
    if id.is_empty()
        || id.len() > 256
        || id.starts_with('-')
        || id.contains('\0')
        || id.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, '"' | '&' | '|' | '<' | '>' | '^' | '%' | '!')
        })
    {
        return Err(ProviderError::InvalidOption(
            "id de sessão para retomada inválido: não pode ser vazio, iniciar com '-', conter byte nulo, controle, whitespace ou metacaracteres batch".to_string(),
        ));
    }
    Ok(id.to_string())
}

pub fn validate_extra_args(args: &[String]) -> Result<(), ProviderError> {
    for arg in args {
        if arg.contains('\0') || arg.contains('\r') || arg.contains('\n') {
            return Err(ProviderError::InvalidOption(
                "argumento contém byte nulo ou quebra de linha".to_string(),
            ));
        }
    }
    Ok(())
}

pub fn validate_args_for_executable(exe: &Path, args: &[String]) -> Result<(), ProviderError> {
    validate_extra_args(args)?;
    if is_windows_batch_script(exe) {
        let exe_str = exe.to_string_lossy();
        validate_windows_batch_value(&exe_str, "comando batch")
            .map_err(|err| ProviderError::InvalidOption(err.to_string()))?;
        for arg in args {
            validate_windows_batch_value(arg, "argumento batch")
                .map_err(|err| ProviderError::InvalidOption(err.to_string()))?;
        }
    }
    Ok(())
}

pub fn validate_env_map(env: &BTreeMap<String, String>) -> Result<(), ProviderError> {
    for (key, value) in env {
        if key.trim().is_empty() || key.contains('\0') || key.contains('=') || value.contains('\0')
        {
            return Err(ProviderError::InvalidOption(format!(
                "variável de ambiente inválida: '{key}'"
            )));
        }
    }
    Ok(())
}

pub fn find_executable_in_path(
    env: &dyn EnvLookup,
    name: &str,
    is_windows: bool,
) -> Option<PathBuf> {
    let path_var = env.var_os("PATH")?;
    let dirs = std::env::split_paths(&path_var);
    let needs_pathext = is_windows && Path::new(name).extension().is_none();

    let extensions: Vec<String> = if needs_pathext {
        let pathext = env
            .var_os("PATHEXT")
            .and_then(|v| v.into_string().ok())
            .unwrap_or_else(|| ".EXE;.CMD;.BAT;.COM".to_string());
        let mut parsed: Vec<String> = pathext
            .split(';')
            .map(str::trim)
            .filter(|ext| !ext.is_empty())
            .map(|ext| ext.to_ascii_lowercase())
            .collect();
        if parsed.is_empty() {
            parsed = [".exe", ".cmd", ".bat", ".com"]
                .iter()
                .map(|ext| (*ext).to_string())
                .collect();
        }
        parsed
    } else {
        Vec::new()
    };

    for dir in dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        if needs_pathext {
            // On Windows, npm/pnpm/yarn install extensionless POSIX `#!/bin/sh` shims alongside
            // `.cmd`/`.ps1`. Never pick the extensionless file when resolving a name without extension.
            for ext in &extensions {
                let candidate = dir.join(format!("{name}{ext}"));
                if env.is_file(&candidate) {
                    return Some(candidate);
                }
            }
        } else {
            let exact = dir.join(name);
            if env.is_file(&exact) {
                return Some(exact);
            }
        }
    }

    None
}

pub trait AgentProvider: Send + Sync {
    fn id(&self) -> &'static str;
    fn kind(&self) -> ProviderKind;
    fn label(&self) -> &'static str;
    fn supports_login(&self) -> bool;
    fn supports_model_flag(&self) -> bool;
    fn detect(&self) -> Option<PathBuf>;
    fn check_status(&self) -> ProviderAuthStatus;

    fn inspect(&self) -> ProviderInfo {
        let exe = self.detect();
        let status = if exe.is_some() {
            self.check_status()
        } else {
            ProviderAuthStatus::NotInstalled
        };
        ProviderInfo {
            id: self.id().to_string(),
            kind: self.kind(),
            label: self.label().to_string(),
            installed: exe.is_some(),
            executable_path: exe.map(|p| p.to_string_lossy().into_owned()),
            supports_login: self.supports_login(),
            supports_model_flag: self.supports_model_flag(),
            status,
        }
    }

    fn resolve_launch(
        &self,
        floor_cwd: &str,
        options: &LaunchOptions,
    ) -> Result<ProviderLaunchSpec, ProviderError>;

    fn resolve_login(&self, floor_cwd: &str) -> Result<ProviderLaunchSpec, ProviderError>;
}

pub use registry::ProviderRegistry;

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn system_process_probe_reports_exit_codes_and_timeout_without_leaking_output() {
        let probe = SystemProcessProbe;
        let cmd = Path::new("cmd.exe");

        assert_eq!(
            probe.run_status(cmd, &["/C", "exit", "0"], Duration::from_secs(3)),
            ProbeResult::Exited(Some(0))
        );
        assert_eq!(
            probe.run_status(cmd, &["/C", "exit", "1"], Duration::from_secs(3)),
            ProbeResult::Exited(Some(1))
        );
        assert_eq!(
            probe.run_status(
                Path::new("ping.exe"),
                &["-n", "10", "127.0.0.1"],
                Duration::from_millis(120),
            ),
            ProbeResult::Timeout
        );
    }

    #[cfg(windows)]
    #[test]
    fn system_process_probe_executes_cmd_shim_with_spaces_and_accents_and_blocks_injection() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-probe-Área Café-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let shim = dir.join("shim test.cmd");
        std::fs::write(
            &shim,
            "@echo off\r\nif \"%~1\"==\"auth\" if \"%~2\"==\"status\" exit /b 0\r\nexit /b 1\r\n",
        )
        .expect("write temp cmd shim");

        let probe = SystemProcessProbe;
        assert_eq!(
            probe.run_status(&shim, &["auth", "status"], Duration::from_secs(3)),
            ProbeResult::Exited(Some(0))
        );
        assert_eq!(
            probe.run_status(&shim, &["other", "arg"], Duration::from_secs(3)),
            ProbeResult::Exited(Some(1))
        );
        assert!(matches!(
            probe.run_status(&shim, &["auth & calc.exe"], Duration::from_secs(3)),
            ProbeResult::SpawnError(_)
        ));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
