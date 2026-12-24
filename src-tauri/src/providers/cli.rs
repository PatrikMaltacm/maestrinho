use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::contracts::ProviderKind;
use crate::providers::{
    find_executable_in_path, validate_args_for_executable, validate_env_map, validate_extra_args,
    validate_floor_cwd, validate_model_flag, validate_session_id, AgentProvider, EnvLookup,
    LaunchOptions, ProbeResult, ProcessProbe, ProviderAuthStatus, ProviderError,
    ProviderLaunchSpec, SystemEnvLookup, SystemProcessProbe, DEFAULT_STATUS_TIMEOUT,
};

/// Strategy used by a CLI provider to resume an existing conversation/session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeStrategy {
    /// Passed as a flag and separate session ID argument (e.g. `["--resume", id]`).
    Flag(&'static str),
    /// Passed as a subcommand and separate session ID argument (e.g. `["resume", id]`).
    Subcommand(&'static str),
}

/// Declarative specification for an external AI CLI agent provider.
#[derive(Debug, Clone, Copy)]
pub struct CliProviderSpec {
    pub id: &'static str,
    pub kind: ProviderKind,
    pub label: &'static str,
    pub binary: &'static str,
    /// Optional non-interactive status probe subcommand (stdout/stderr are discarded by `ProcessProbe`).
    /// When `None`, the CLI has no guaranteed exit-code status contract across versions and reports
    /// `ProviderAuthStatus::NotRequired` once detected on disk.
    pub status_args: Option<&'static [&'static str]>,
    /// Interactive login subcommand executed inside a PTY terminal when supported.
    pub login_args: Option<&'static [&'static str]>,
    /// Flag name used to select a model (e.g. `"--model"`). Always passed as a distinct argv entry.
    pub model_flag: Option<&'static str>,
    /// Strategy used to resume a previous conversation/session by ID.
    pub resume_strategy: Option<ResumeStrategy>,
}

pub const CLAUDE_CODE_SPEC: CliProviderSpec = CliProviderSpec {
    id: "claude",
    kind: ProviderKind::ClaudeCode,
    label: "Claude Code",
    binary: "claude",
    // `claude auth status` exits 0 when authenticated and 1 when unauthenticated.
    // Unexpected exit codes (e.g. older CLI builds) surface cleanly as ProviderAuthStatus::Error.
    status_args: Some(&["auth", "status"]),
    login_args: Some(&["auth", "login"]),
    model_flag: Some("--model"),
    resume_strategy: Some(ResumeStrategy::Flag("--resume")),
};

pub const CODEX_SPEC: CliProviderSpec = CliProviderSpec {
    id: "codex",
    kind: ProviderKind::Codex,
    label: "Codex",
    binary: "codex",
    // `codex login status` exits 0 when authenticated and 1 when unauthenticated.
    status_args: Some(&["login", "status"]),
    login_args: Some(&["login"]),
    model_flag: Some("--model"),
    resume_strategy: Some(ResumeStrategy::Subcommand("resume")),
};

pub const GEMINI_CLI_SPEC: CliProviderSpec = CliProviderSpec {
    id: "gemini",
    kind: ProviderKind::GeminiCli,
    label: "Gemini CLI",
    binary: "gemini",
    // Gemini CLI authenticates interactively or via GEMINI_API_KEY and does not guarantee a
    // non-interactive exit-code status subcommand across versions.
    status_args: None,
    login_args: None,
    model_flag: Some("--model"),
    resume_strategy: Some(ResumeStrategy::Flag("--resume")),
};

pub const OPEN_CODE_SPEC: CliProviderSpec = CliProviderSpec {
    id: "opencode",
    kind: ProviderKind::OpenCode,
    label: "OpenCode",
    binary: "opencode",
    // OpenCode authenticates via TUI/env vars without a guaranteed non-interactive exit-code
    // status subcommand across versions.
    status_args: None,
    login_args: Some(&["auth", "login"]),
    model_flag: Some("--model"),
    resume_strategy: Some(ResumeStrategy::Flag("--session")),
};

/// Reusable `AgentProvider` implementation for external CLI agents.
pub struct CliProvider {
    spec: CliProviderSpec,
    env: Arc<dyn EnvLookup>,
    probe: Arc<dyn ProcessProbe>,
    status_timeout: Duration,
    is_windows: bool,
}

impl CliProvider {
    pub fn new(
        spec: CliProviderSpec,
        env: Arc<dyn EnvLookup>,
        probe: Arc<dyn ProcessProbe>,
        status_timeout: Duration,
        is_windows: bool,
    ) -> Self {
        Self {
            spec,
            env,
            probe,
            status_timeout,
            is_windows,
        }
    }

    pub fn claude_code(
        env: Arc<dyn EnvLookup>,
        probe: Arc<dyn ProcessProbe>,
        status_timeout: Duration,
        is_windows: bool,
    ) -> Self {
        Self::new(CLAUDE_CODE_SPEC, env, probe, status_timeout, is_windows)
    }

    pub fn codex(
        env: Arc<dyn EnvLookup>,
        probe: Arc<dyn ProcessProbe>,
        status_timeout: Duration,
        is_windows: bool,
    ) -> Self {
        Self::new(CODEX_SPEC, env, probe, status_timeout, is_windows)
    }

    pub fn gemini_cli(
        env: Arc<dyn EnvLookup>,
        probe: Arc<dyn ProcessProbe>,
        status_timeout: Duration,
        is_windows: bool,
    ) -> Self {
        Self::new(GEMINI_CLI_SPEC, env, probe, status_timeout, is_windows)
    }

    pub fn open_code(
        env: Arc<dyn EnvLookup>,
        probe: Arc<dyn ProcessProbe>,
        status_timeout: Duration,
        is_windows: bool,
    ) -> Self {
        Self::new(OPEN_CODE_SPEC, env, probe, status_timeout, is_windows)
    }

    pub fn default_claude_code() -> Self {
        Self::claude_code(
            Arc::new(SystemEnvLookup),
            Arc::new(SystemProcessProbe),
            DEFAULT_STATUS_TIMEOUT,
            cfg!(windows),
        )
    }

    pub fn default_codex() -> Self {
        Self::codex(
            Arc::new(SystemEnvLookup),
            Arc::new(SystemProcessProbe),
            DEFAULT_STATUS_TIMEOUT,
            cfg!(windows),
        )
    }

    pub fn default_gemini_cli() -> Self {
        Self::gemini_cli(
            Arc::new(SystemEnvLookup),
            Arc::new(SystemProcessProbe),
            DEFAULT_STATUS_TIMEOUT,
            cfg!(windows),
        )
    }

    pub fn default_open_code() -> Self {
        Self::open_code(
            Arc::new(SystemEnvLookup),
            Arc::new(SystemProcessProbe),
            DEFAULT_STATUS_TIMEOUT,
            cfg!(windows),
        )
    }

    fn fallback_candidates(&self) -> Vec<PathBuf> {
        let bin = self.spec.binary;
        let mut candidates = Vec::new();

        if self.is_windows {
            let bin_exe = format!("{bin}.exe");
            let bin_cmd = format!("{bin}.cmd");
            let dot_bin = format!(".{bin}");
            let mut cmd_fallbacks = Vec::new();

            // Prefer native `.exe` binaries across common install directories before `.cmd` shims.
            if let Some(app_data) = self.env.var_os("APPDATA") {
                let npm = PathBuf::from(app_data).join("npm");
                candidates.push(npm.join(&bin_exe));
                cmd_fallbacks.push(npm.join(&bin_cmd));
            }
            if let Some(local_app_data) = self.env.var_os("LOCALAPPDATA") {
                let base = PathBuf::from(local_app_data);
                candidates.push(base.join("Programs").join(bin).join(&bin_exe));
                candidates.push(base.join(bin).join("bin").join(&bin_exe));
                candidates.push(base.join(bin).join(&bin_exe));
            }
            if let Some(user_profile) = self.env.var_os("USERPROFILE") {
                let base = PathBuf::from(user_profile);
                candidates.push(base.join(".local").join("bin").join(&bin_exe));
                candidates.push(base.join(&dot_bin).join("bin").join(&bin_exe));
                candidates.push(base.join(".bun").join("bin").join(&bin_exe));
                candidates.push(base.join("scoop").join("shims").join(&bin_exe));
                cmd_fallbacks.push(base.join("scoop").join("shims").join(&bin_cmd));
            }
            candidates.extend(cmd_fallbacks);
        } else {
            let dot_bin = format!(".{bin}");
            if let Some(home) = self.env.var_os("HOME") {
                let base = PathBuf::from(home);
                candidates.push(base.join(".local").join("bin").join(bin));
                candidates.push(base.join(".npm-global").join("bin").join(bin));
                candidates.push(base.join(&dot_bin).join("bin").join(bin));
                candidates.push(base.join(".bun").join("bin").join(bin));
            }
            candidates.push(PathBuf::from("/opt/homebrew/bin").join(bin));
            candidates.push(PathBuf::from("/usr/local/bin").join(bin));
            candidates.push(PathBuf::from("/usr/bin").join(bin));
        }

        candidates
    }

    fn fallback_executable(&self) -> Option<PathBuf> {
        self.fallback_candidates()
            .into_iter()
            .find(|candidate| self.env.is_file(candidate))
    }
}

impl AgentProvider for CliProvider {
    fn id(&self) -> &'static str {
        self.spec.id
    }

    fn kind(&self) -> ProviderKind {
        self.spec.kind
    }

    fn label(&self) -> &'static str {
        self.spec.label
    }

    fn supports_login(&self) -> bool {
        self.spec.login_args.is_some()
    }

    fn supports_model_flag(&self) -> bool {
        self.spec.model_flag.is_some()
    }

    fn detect(&self) -> Option<PathBuf> {
        find_executable_in_path(self.env.as_ref(), self.spec.binary, self.is_windows)
            .or_else(|| self.fallback_executable())
    }

    fn check_status(&self) -> ProviderAuthStatus {
        let Some(exe) = self.detect() else {
            return ProviderAuthStatus::NotInstalled;
        };

        let Some(status_args) = self.spec.status_args else {
            return ProviderAuthStatus::NotRequired;
        };

        match self.probe.run_status(&exe, status_args, self.status_timeout) {
            ProbeResult::Exited(Some(0)) => ProviderAuthStatus::Authenticated,
            ProbeResult::Exited(Some(1)) => ProviderAuthStatus::Unauthenticated,
            ProbeResult::Exited(Some(code)) => ProviderAuthStatus::Error(format!(
                "{} {} retornou código inesperado: {code}",
                self.spec.id,
                status_args.join(" ")
            )),
            ProbeResult::Exited(None) => ProviderAuthStatus::Error(format!(
                "{} {} encerrado sem código de saída",
                self.spec.id,
                status_args.join(" ")
            )),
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
            .ok_or_else(|| ProviderError::NotInstalled(self.spec.id.to_string()))?;

        let mut args = Vec::new();
        let validated_resume = match options.resume_session_id {
            Some(ref resume_id) => Some(validate_session_id(resume_id)?),
            None => None,
        };
        if let (Some(ResumeStrategy::Subcommand(subcommand)), Some(ref resume_id)) =
            (self.spec.resume_strategy, &validated_resume)
        {
            args.push(subcommand.to_string());
            args.push(resume_id.clone());
        }
        if let Some(ref model) = options.model {
            let Some(model_flag) = self.spec.model_flag else {
                return Err(ProviderError::InvalidOption(format!(
                    "{} não suporta seleção de modelo",
                    self.spec.label
                )));
            };
            let validated_model = validate_model_flag(model)?;
            // Always pass flag and value as distinct argv entries (never shell concatenation).
            args.push(model_flag.to_string());
            args.push(validated_model);
        }
        if let (Some(ResumeStrategy::Flag(flag)), Some(ref resume_id)) =
            (self.spec.resume_strategy, &validated_resume)
        {
            args.push(flag.to_string());
            args.push(resume_id.clone());
        }
        args.extend(options.extra_args.iter().cloned());
        validate_args_for_executable(&exe, &args)?;

        Ok(ProviderLaunchSpec {
            provider_id: self.spec.id.to_string(),
            command: exe.to_string_lossy().into_owned(),
            args,
            cwd,
            env: options.env.clone(),
        })
    }

    fn resolve_login(&self, floor_cwd: &str) -> Result<ProviderLaunchSpec, ProviderError> {
        let cwd = validate_floor_cwd(floor_cwd)?;
        let Some(login_args) = self.spec.login_args else {
            return Err(ProviderError::InvalidOption(format!(
                "{} não suporta fluxo de login configurado",
                self.spec.label
            )));
        };

        let exe = self
            .detect()
            .ok_or_else(|| ProviderError::NotInstalled(self.spec.id.to_string()))?;

        let args: Vec<String> = login_args.iter().map(|s| (*s).to_string()).collect();
        validate_args_for_executable(&exe, &args)?;

        Ok(ProviderLaunchSpec {
            provider_id: self.spec.id.to_string(),
            command: exe.to_string_lossy().into_owned(),
            args,
            cwd,
            env: BTreeMap::new(),
        })
    }
}
