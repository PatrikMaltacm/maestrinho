use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::contracts::ProviderKind;
use crate::providers::{
    find_executable_in_path, validate_env_map, validate_extra_args, validate_floor_cwd,
    AgentProvider, EnvLookup, LaunchOptions, ProviderAuthStatus, ProviderError, ProviderLaunchSpec,
    SystemEnvLookup,
};

pub struct ShellProvider {
    env: Arc<dyn EnvLookup>,
    is_windows: bool,
}

impl Default for ShellProvider {
    fn default() -> Self {
        Self::new(Arc::new(SystemEnvLookup), cfg!(windows))
    }
}

impl ShellProvider {
    pub fn new(env: Arc<dyn EnvLookup>, is_windows: bool) -> Self {
        Self { env, is_windows }
    }
}

impl AgentProvider for ShellProvider {
    fn id(&self) -> &'static str {
        "shell"
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::Shell
    }

    fn label(&self) -> &'static str {
        "Shell nativo"
    }

    fn supports_login(&self) -> bool {
        false
    }

    fn supports_model_flag(&self) -> bool {
        false
    }

    fn detect(&self) -> Option<PathBuf> {
        if self.is_windows {
            if let Some(pwsh) = find_executable_in_path(self.env.as_ref(), "pwsh", true) {
                return Some(pwsh);
            }
            if let Some(ps) = find_executable_in_path(self.env.as_ref(), "powershell", true) {
                return Some(ps);
            }
            if let Some(system_root) = self.env.var_os("SYSTEMROOT") {
                let fallback = PathBuf::from(system_root)
                    .join("System32")
                    .join("WindowsPowerShell")
                    .join("v1.0")
                    .join("powershell.exe");
                if self.env.is_file(&fallback) {
                    return Some(fallback);
                }
            }
            None
        } else {
            if let Some(shell_var) = self.env.var_os("SHELL") {
                let candidate = PathBuf::from(&shell_var);
                let is_abs = if self.is_windows {
                    candidate.is_absolute()
                } else {
                    candidate.is_absolute() || shell_var.to_string_lossy().starts_with('/')
                };
                if is_abs && self.env.is_file(&candidate) {
                    return Some(candidate);
                }
                if let Some(name) = shell_var.to_str() {
                    if !name.trim().is_empty() {
                        if let Some(found) = find_executable_in_path(self.env.as_ref(), name, false)
                        {
                            return Some(found);
                        }
                    }
                }
            }
            let sh = Path::new("/bin/sh");
            if self.env.is_file(sh) {
                Some(sh.to_path_buf())
            } else {
                None
            }
        }
    }

    fn check_status(&self) -> ProviderAuthStatus {
        if self.detect().is_some() {
            ProviderAuthStatus::NotRequired
        } else {
            ProviderAuthStatus::NotInstalled
        }
    }

    fn resolve_launch(
        &self,
        floor_cwd: &str,
        options: &LaunchOptions,
    ) -> Result<ProviderLaunchSpec, ProviderError> {
        let cwd = validate_floor_cwd(floor_cwd)?;
        if options.model.is_some() {
            return Err(ProviderError::InvalidOption(
                "shell nativo não suporta --model".to_string(),
            ));
        }
        validate_extra_args(&options.extra_args)?;
        validate_env_map(&options.env)?;

        let exe = self
            .detect()
            .ok_or_else(|| ProviderError::NotInstalled("shell".to_string()))?;

        Ok(ProviderLaunchSpec {
            provider_id: self.id().to_string(),
            command: exe.to_string_lossy().into_owned(),
            args: options.extra_args.clone(),
            cwd,
            env: options.env.clone(),
        })
    }

    fn resolve_login(&self, _floor_cwd: &str) -> Result<ProviderLaunchSpec, ProviderError> {
        Err(ProviderError::InvalidOption(
            "shell nativo não suporta fluxo de login".to_string(),
        ))
    }
}
