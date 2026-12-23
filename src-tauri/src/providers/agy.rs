use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::contracts::ProviderKind;
use crate::providers::{
    find_executable_in_path, validate_env_map, validate_extra_args, validate_floor_cwd,
    AgentProvider, EnvLookup, LaunchOptions, ProbeResult, ProcessProbe, ProviderAuthStatus,
    ProviderError, ProviderLaunchSpec, SystemEnvLookup, SystemProcessProbe, DEFAULT_STATUS_TIMEOUT,
};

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
}

fn validate_model_flag(model: &str) -> Result<String, ProviderError> {
    let trimmed = model.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains('\0')
        || trimmed.chars().any(char::is_control)
    {
        return Err(ProviderError::InvalidOption(format!(
            "valor de --model inválido: '{model}'"
        )));
    }
    Ok(trimmed.to_string())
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
        if let Some(ref model) = options.model {
            let validated_model = validate_model_flag(model)?;
            // Always pass flag and value as distinct argv entries (never shell concatenation).
            args.push("--model".to_string());
            args.push(validated_model);
        }
        args.extend(options.extra_args.iter().cloned());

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
