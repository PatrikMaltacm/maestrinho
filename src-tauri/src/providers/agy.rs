use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::ProviderKind;
#[cfg(windows)]
use crate::pty::backend::{build_windows_batch_raw_arg, is_windows_batch_script, windows_comspec};
use crate::providers::{
    find_executable_in_path, validate_args_for_executable, validate_env_map, validate_extra_args,
    validate_floor_cwd, validate_model_flag, validate_session_id, AgentProvider, EnvLookup,
    LaunchOptions, ProbeResult, ProcessProbe, ProviderAuthStatus, ProviderError,
    ProviderLaunchSpec, SystemEnvLookup, SystemProcessProbe, DEFAULT_STATUS_TIMEOUT,
};

const MAX_CONVERSATION_LIST_BYTES: usize = 1024 * 1024;
const CONVERSATION_LIST_ARGS: &[&str] = &["conversations", "list", "--limit", "0", "--sort", "age"];

fn is_uuid(token: &str) -> bool {
    let bytes = token.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        let is_dash = matches!(idx, 8 | 13 | 18 | 23);
        if is_dash {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

/// Pure parser extracting unique conversation UUIDs (in output order) from
/// `agy conversations list --limit 0 --sort age`.
pub fn parse_agy_conversation_ids(stdout: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for line in stdout.lines() {
        let Some(first_token) = line.split_whitespace().next() else {
            continue;
        };
        if !is_uuid(first_token) {
            continue;
        }
        let normalized = first_token.to_ascii_lowercase();
        if seen.insert(normalized.clone()) {
            ids.push(normalized);
        }
    }
    ids
}

/// Abstract runner allowing deterministic unit tests of `agy conversations list`.
pub trait ConversationListRunner: Send + Sync {
    fn run_capture(
        &self,
        program: &Path,
        args: &[&str],
        timeout: Duration,
    ) -> Result<String, ProviderError>;
}

#[derive(Debug, Default)]
pub struct SystemConversationListRunner;

impl ConversationListRunner for SystemConversationListRunner {
    fn run_capture(
        &self,
        program: &Path,
        args: &[&str],
        timeout: Duration,
    ) -> Result<String, ProviderError> {
        #[cfg(windows)]
        let mut cmd = if is_windows_batch_script(program) {
            use std::os::windows::process::CommandExt;
            let raw = build_windows_batch_raw_arg(program, args)
                .map_err(|err| ProviderError::InvalidOption(err.to_string()))?;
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
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|err| {
            ProviderError::InvalidOption(format!("falha ao executar listagem de conversas: {err}"))
        })?;

        let stdout_pipe = child.stdout.take();
        let reader_handle = stdout_pipe.map(|mut pipe| {
            thread::spawn(move || {
                let mut buf = Vec::new();
                let mut limited = (&mut pipe).take((MAX_CONVERSATION_LIST_BYTES + 1) as u64);
                let _ = limited.read_to_end(&mut buf);
                if buf.len() > MAX_CONVERSATION_LIST_BYTES {
                    buf.truncate(MAX_CONVERSATION_LIST_BYTES);
                }
                buf
            })
        });

        let deadline = Instant::now() + timeout;
        let exit_status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        if let Some(handle) = reader_handle {
                            let _ = handle.join();
                        }
                        return Err(ProviderError::InvalidOption(
                            "tempo esgotado ao listar conversas do agy".to_string(),
                        ));
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(err) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(handle) = reader_handle {
                        let _ = handle.join();
                    }
                    return Err(ProviderError::InvalidOption(format!(
                        "falha ao aguardar listagem de conversas do agy: {err}"
                    )));
                }
            }
        };

        let raw_bytes = match reader_handle {
            Some(handle) => handle.join().unwrap_or_default(),
            None => Vec::new(),
        };

        if !exit_status.success() {
            // Never include raw stdout/stderr in the error to avoid leaking sensitive data.
            let code_desc = exit_status
                .code()
                .map(|c| c.to_string())
                .unwrap_or_else(|| "desconhecido".to_string());
            return Err(ProviderError::InvalidOption(format!(
                "agy conversations list falhou com código {code_desc}"
            )));
        }

        Ok(String::from_utf8_lossy(&raw_bytes).into_owned())
    }
}

pub struct AgyProvider {
    env: Arc<dyn EnvLookup>,
    probe: Arc<dyn ProcessProbe>,
    status_timeout: Duration,
    is_windows: bool,
}

impl Default for AgyProvider {
    fn default() -> Self {
        Self::new(
            Arc::new(SystemEnvLookup),
            Arc::new(SystemProcessProbe),
            DEFAULT_STATUS_TIMEOUT,
            cfg!(windows),
        )
    }
}

impl AgyProvider {
    pub fn new(
        env: Arc<dyn EnvLookup>,
        probe: Arc<dyn ProcessProbe>,
        status_timeout: Duration,
        is_windows: bool,
    ) -> Self {
        Self {
            env,
            probe,
            status_timeout,
            is_windows,
        }
    }

    fn fallback_executable(&self) -> Option<PathBuf> {
        let candidate = if self.is_windows {
            let local_app_data = self.env.var_os("LOCALAPPDATA")?;
            PathBuf::from(local_app_data)
                .join("agy")
                .join("bin")
                .join("agy.exe")
        } else {
            let home = self.env.var_os("HOME")?;
            PathBuf::from(home).join(".local").join("bin").join("agy")
        };

        if self.env.is_file(&candidate) {
            Some(candidate)
        } else {
            None
        }
    }

    pub fn list_conversations_with(
        &self,
        runner: &dyn ConversationListRunner,
    ) -> Result<Vec<String>, ProviderError> {
        let exe = self
            .detect()
            .ok_or_else(|| ProviderError::NotInstalled("agy".to_string()))?;
        let stdout = runner.run_capture(&exe, CONVERSATION_LIST_ARGS, self.status_timeout)?;
        Ok(parse_agy_conversation_ids(&stdout))
    }

    pub fn list_conversations(&self) -> Result<Vec<String>, ProviderError> {
        self.list_conversations_with(&SystemConversationListRunner)
    }
}

impl AgentProvider for AgyProvider {
    fn id(&self) -> &'static str {
        "agy"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::Agy
    }

    fn label(&self) -> &'static str {
        "Antigravity CLI"
    }

    fn supports_login(&self) -> bool {
        true
    }

    fn supports_model_flag(&self) -> bool {
        true
    }

    fn detect(&self) -> Option<PathBuf> {
        find_executable_in_path(self.env.as_ref(), "agy", self.is_windows)
            .or_else(|| self.fallback_executable())
    }

    fn check_status(&self) -> ProviderAuthStatus {
        let Some(exe) = self.detect() else {
            return ProviderAuthStatus::NotInstalled;
        };

        match self
            .probe
            .run_status(&exe, &["login", "--status"], self.status_timeout)
        {
            ProbeResult::Exited(Some(0)) => ProviderAuthStatus::Authenticated,
            ProbeResult::Exited(Some(1)) => ProviderAuthStatus::Unauthenticated,
            ProbeResult::Exited(Some(code)) => ProviderAuthStatus::Error(format!(
                "agy login --status retornou código inesperado: {code}"
            )),
            ProbeResult::Exited(None) => ProviderAuthStatus::Error(
                "agy login --status encerrado sem código de saída".to_string(),
            ),
            ProbeResult::Timeout => ProviderAuthStatus::Timeout,
            ProbeResult::SpawnError(msg) => ProviderAuthStatus::Error(msg),
        }
    }

    fn resolve_launch(
        &self,
        floor_cwd: &str,
        options: &LaunchOptions,
    ) -> Result<ProviderLaunchSpec, ProviderError> {
        let cwd = validate_floor_cwd(floor_cwd)?;
        validate_extra_args(&options.extra_args)?;
        validate_env_map(&options.env)?;

        let exe = self
            .detect()
            .ok_or_else(|| ProviderError::NotInstalled("agy".to_string()))?;

        let mut args = Vec::new();
        if let Some(ref resume_id) = options.resume_session_id {
            let validated_id = validate_session_id(resume_id)?;
            args.push("--resume".to_string());
            args.push(validated_id);
        }
        if let Some(ref model) = options.model {
            let validated_model = validate_model_flag(model)?;
            // Always pass flag and value as distinct argv entries (never shell concatenation).
            args.push("--model".to_string());
            args.push(validated_model);
        }
        args.extend(options.extra_args.iter().cloned());
        validate_args_for_executable(&exe, &args)?;

        Ok(ProviderLaunchSpec {
            provider_id: self.id().to_string(),
            command: exe.to_string_lossy().into_owned(),
            args,
            cwd,
            env: options.env.clone(),
        })
    }

    fn resolve_login(&self, floor_cwd: &str) -> Result<ProviderLaunchSpec, ProviderError> {
        let cwd = validate_floor_cwd(floor_cwd)?;
        let exe = self
            .detect()
            .ok_or_else(|| ProviderError::NotInstalled("agy".to_string()))?;

        Ok(ProviderLaunchSpec {
            provider_id: self.id().to_string(),
            command: exe.to_string_lossy().into_owned(),
            args: vec!["login".to_string()],
            cwd,
            env: BTreeMap::new(),
        })
    }
}
