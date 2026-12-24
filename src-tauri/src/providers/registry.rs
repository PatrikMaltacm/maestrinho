use std::sync::Arc;

use crate::providers::agy::AgyProvider;
use crate::providers::cli::CliProvider;
use crate::providers::shell::ShellProvider;
use crate::providers::{
    AgentProvider, LaunchOptions, ProviderAuthStatus, ProviderError, ProviderInfo,
    ProviderLaunchSpec,
};

pub struct ProviderRegistry {
    providers: Vec<Arc<dyn AgentProvider>>,
}

impl ProviderRegistry {
    pub fn new(providers: Vec<Arc<dyn AgentProvider>>) -> Self {
        Self { providers }
    }

    pub fn default_system() -> Self {
        Self::new(vec![
            Arc::new(AgyProvider::default()),
            Arc::new(CliProvider::default_claude_code()),
            Arc::new(CliProvider::default_codex()),
            Arc::new(CliProvider::default_gemini_cli()),
            Arc::new(CliProvider::default_open_code()),
            Arc::new(ShellProvider::default()),
        ])
    }

    pub fn get(&self, provider_id: &str) -> Result<Arc<dyn AgentProvider>, ProviderError> {
        self.providers
            .iter()
            .find(|p| p.id() == provider_id)
            .cloned()
            .ok_or_else(|| ProviderError::NotFound(provider_id.to_string()))
    }

    pub fn list(&self) -> Vec<ProviderInfo> {
        self.providers.iter().map(|p| p.inspect()).collect()
    }

    pub fn check_status(&self, provider_id: &str) -> Result<ProviderAuthStatus, ProviderError> {
        Ok(self.get(provider_id)?.check_status())
    }

    pub fn resolve_launch(
        &self,
        provider_id: &str,
        floor_cwd: &str,
        options: &LaunchOptions,
    ) -> Result<ProviderLaunchSpec, ProviderError> {
        self.get(provider_id)?.resolve_launch(floor_cwd, options)
    }

    pub fn resolve_login(
        &self,
        provider_id: &str,
        floor_cwd: &str,
    ) -> Result<ProviderLaunchSpec, ProviderError> {
        self.get(provider_id)?.resolve_login(floor_cwd)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashMap, HashSet};
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::Duration;

    use super::*;
    use crate::providers::{EnvLookup, ProbeResult, ProcessProbe};

    struct MockEnv {
        vars: HashMap<String, OsString>,
        files: HashSet<PathBuf>,
    }

    impl MockEnv {
        fn new() -> Self {
            Self {
                vars: HashMap::new(),
                files: HashSet::new(),
            }
        }

        fn with_var(mut self, key: &str, value: impl Into<OsString>) -> Self {
            self.vars.insert(key.to_string(), value.into());
            self
        }

        fn with_file(mut self, path: impl Into<PathBuf>) -> Self {
            self.files.insert(path.into());
            self
        }
    }

    impl EnvLookup for MockEnv {
        fn var_os(&self, key: &str) -> Option<OsString> {
            self.vars.get(key).cloned()
        }

        fn is_file(&self, path: &Path) -> bool {
            self.files.contains(path)
        }
    }

    struct MockProbe {
        result: ProbeResult,
        calls: Mutex<Vec<(PathBuf, Vec<String>)>>,
    }

    impl MockProbe {
        fn returning(result: ProbeResult) -> Self {
            Self {
                result,
                calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<(PathBuf, Vec<String>)> {
            self.calls
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        }
    }

    impl ProcessProbe for MockProbe {
        fn run_status(&self, program: &Path, args: &[&str], _timeout: Duration) -> ProbeResult {
            self.calls
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push((
                    program.to_path_buf(),
                    args.iter().map(|s| (*s).to_string()).collect(),
                ));
            self.result.clone()
        }
    }

    fn make_temp_floor_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-provider-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp floor dir");
        dir
    }

    #[test]
    fn agy_detects_in_localappdata_with_accented_username_and_spaces() {
        let local_app_data = r"C:\Users\João Silva\AppData\Local";
        let expected = PathBuf::from(local_app_data)
            .join("agy")
            .join("bin")
            .join("agy.exe");
        let env = Arc::new(MockEnv::new().with_var("LOCALAPPDATA", local_app_data).with_file(&expected));
        let probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));
        let agy = AgyProvider::new(env, probe.clone(), Duration::from_secs(2), true);

        assert_eq!(agy.detect(), Some(expected.clone()));
        assert_eq!(agy.check_status(), ProviderAuthStatus::Authenticated);

        let calls = probe.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, expected);
        assert_eq!(calls[0].1, vec!["login", "--status"]);
    }

    #[test]
    fn agy_detects_in_unix_home_local_bin() {
        let home = "/home/joao";
        let expected = PathBuf::from(home).join(".local").join("bin").join("agy");
        let env = Arc::new(MockEnv::new().with_var("HOME", home).with_file(&expected));
        let probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(1))));
        let agy = AgyProvider::new(env, probe, Duration::from_secs(2), false);

        assert_eq!(agy.detect(), Some(expected));
        assert_eq!(agy.check_status(), ProviderAuthStatus::Unauthenticated);
    }

    #[test]
    fn agy_status_handles_not_installed_timeout_and_unexpected_exit_code() {
        let empty_env = Arc::new(MockEnv::new());
        let unused_probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));
        let missing = AgyProvider::new(empty_env, unused_probe.clone(), Duration::from_secs(1), true);
        assert_eq!(missing.check_status(), ProviderAuthStatus::NotInstalled);
        assert!(unused_probe.calls().is_empty());

        let exe = PathBuf::from(r"C:\bin\agy.exe");
        let env = Arc::new(MockEnv::new().with_var("PATH", r"C:\bin").with_file(&exe));

        let timeout_provider = AgyProvider::new(
            env.clone(),
            Arc::new(MockProbe::returning(ProbeResult::Timeout)),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(timeout_provider.check_status(), ProviderAuthStatus::Timeout);

        let error_provider = AgyProvider::new(
            env.clone(),
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(2)))),
            Duration::from_secs(1),
            true,
        );
        assert!(matches!(
            error_provider.check_status(),
            ProviderAuthStatus::Error(_)
        ));

        let spawn_err_provider = AgyProvider::new(
            env,
            Arc::new(MockProbe::returning(ProbeResult::SpawnError(
                "access denied".to_string(),
            ))),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(
            spawn_err_provider.check_status(),
            ProviderAuthStatus::Error("access denied".to_string())
        );
    }

    #[test]
    fn agy_launch_passes_model_as_separate_args_and_inherits_floor_cwd() {
        let floor_dir = make_temp_floor_dir("Área Café");
        let floor_str = floor_dir.to_string_lossy().into_owned();
        let exe = PathBuf::from(r"C:\bin\agy.exe");
        let env = Arc::new(MockEnv::new().with_var("PATH", r"C:\bin").with_file(&exe));
        let agy = AgyProvider::new(
            env,
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0)))),
            Duration::from_secs(1),
            true,
        );

        let spec = agy
            .resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some("gemini-2.5-pro".to_string()),
                    resume_session_id: None,
                    extra_args: vec!["--verbose".to_string()],
                    env: BTreeMap::new(),
                },
            )
            .expect("resolve agy launch");

        assert_eq!(spec.command, exe.to_string_lossy());
        assert_eq!(spec.args, vec!["--model", "gemini-2.5-pro", "--verbose"]);
        assert_eq!(spec.cwd, floor_str);

        // Reject shell injection / leading flag in model.
        assert!(matches!(
            agy.resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some("--danger".to_string()),
                    resume_session_id: None,
                    extra_args: Vec::new(),
                    env: BTreeMap::new(),
                },
            ),
            Err(ProviderError::InvalidOption(_))
        ));

        let login_spec = agy.resolve_login(&floor_str).expect("resolve agy login");
        assert_eq!(login_spec.args, vec!["login"]);
        assert_eq!(login_spec.cwd, floor_str);

        // Invalid cwd must fail before returning any launch spec.
        assert!(matches!(
            agy.resolve_launch("Z:\\missing\\maestrinho-floor", &LaunchOptions::default()),
            Err(ProviderError::InvalidCwd(_))
        ));

        let _ = std::fs::remove_dir_all(&floor_dir);
    }

    #[test]
    fn shell_falls_back_from_pwsh_to_powershell_on_windows_and_uses_shell_on_unix() {
        let floor_dir = make_temp_floor_dir("shell-cwd");
        let floor_str = floor_dir.to_string_lossy().into_owned();

        let pwsh_path = PathBuf::from(r"C:\pwsh\pwsh.exe");
        let ps_path = PathBuf::from(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe");

        let env_pwsh = Arc::new(
            MockEnv::new()
                .with_var("PATH", r"C:\pwsh;C:\Windows\System32\WindowsPowerShell\v1.0")
                .with_file(&pwsh_path)
                .with_file(&ps_path),
        );
        let shell_pwsh = ShellProvider::new(env_pwsh, true);
        assert_eq!(shell_pwsh.detect(), Some(pwsh_path));
        assert_eq!(shell_pwsh.check_status(), ProviderAuthStatus::NotRequired);

        let env_ps_only = Arc::new(
            MockEnv::new()
                .with_var("PATH", r"C:\Windows\System32\WindowsPowerShell\v1.0")
                .with_file(&ps_path),
        );
        let shell_ps = ShellProvider::new(env_ps_only, true);
        assert_eq!(shell_ps.detect(), Some(ps_path.clone()));

        let spec = shell_ps
            .resolve_launch(&floor_str, &LaunchOptions::default())
            .expect("resolve shell launch");
        assert_eq!(spec.command, ps_path.to_string_lossy());
        assert_eq!(spec.cwd, floor_str);
        assert!(matches!(
            shell_ps.resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some("foo".to_string()),
                    ..LaunchOptions::default()
                }
            ),
            Err(ProviderError::InvalidOption(_))
        ));
        assert!(matches!(
            shell_ps.resolve_login(&floor_str),
            Err(ProviderError::InvalidOption(_))
        ));

        let env_unix = Arc::new(
            MockEnv::new()
                .with_var("SHELL", "/usr/bin/zsh")
                .with_file("/usr/bin/zsh"),
        );
        let shell_unix = ShellProvider::new(env_unix, false);
        assert_eq!(shell_unix.detect(), Some(PathBuf::from("/usr/bin/zsh")));

        let env_unix_fallback = Arc::new(MockEnv::new().with_file("/bin/sh"));
        let shell_unix_fb = ShellProvider::new(env_unix_fallback, false);
        assert_eq!(shell_unix_fb.detect(), Some(PathBuf::from("/bin/sh")));

        let _ = std::fs::remove_dir_all(&floor_dir);
    }

    #[test]
    fn registry_lists_agy_and_shell_and_serializes_tagged_status_and_error() {
        let exe = PathBuf::from(r"C:\bin\agy.exe");
        let ps = PathBuf::from(r"C:\bin\pwsh.exe");
        let env = Arc::new(
            MockEnv::new()
                .with_var("PATH", r"C:\bin")
                .with_file(&exe)
                .with_file(&ps),
        );
        let probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));

        let registry = ProviderRegistry::new(vec![
            Arc::new(AgyProvider::new(env.clone(), probe, Duration::from_secs(1), true)),
            Arc::new(ShellProvider::new(env, true)),
        ]);

        let list = registry.list();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "agy");
        assert_eq!(list[0].status, ProviderAuthStatus::Authenticated);
        assert_eq!(list[1].id, "shell");
        assert_eq!(list[1].status, ProviderAuthStatus::NotRequired);

        assert!(matches!(
            registry.check_status("unknown"),
            Err(ProviderError::NotFound(_))
        ));

        let status_json = serde_json::to_value(ProviderAuthStatus::Authenticated).expect("json");
        assert_eq!(status_json["state"], "authenticated");
        let err_json =
            serde_json::to_value(ProviderError::NotInstalled("agy".to_string())).expect("json");
        assert_eq!(err_json["code"], "notInstalled");
        assert_eq!(err_json["message"], "agy");
    }

    #[test]
    fn default_system_registry_contains_all_six_providers_in_order() {
        let registry = ProviderRegistry::default_system();
        let ids: Vec<String> = registry.list().into_iter().map(|p| p.id).collect();
        assert_eq!(
            ids,
            vec!["agy", "claude", "codex", "gemini", "opencode", "shell"]
        );
    }

    #[test]
    fn provider_kind_serializes_as_camel_case() {
        use crate::contracts::ProviderKind;

        let cases = [
            (ProviderKind::Agy, "agy"),
            (ProviderKind::ClaudeCode, "claudeCode"),
            (ProviderKind::Codex, "codex"),
            (ProviderKind::GeminiCli, "geminiCli"),
            (ProviderKind::OpenCode, "openCode"),
            (ProviderKind::Shell, "shell"),
            (ProviderKind::Custom, "custom"),
        ];
        for (kind, expected) in cases {
            let value = serde_json::to_value(kind).expect("serialize ProviderKind");
            assert_eq!(value, serde_json::json!(expected));
            let decoded: ProviderKind =
                serde_json::from_value(value).expect("deserialize ProviderKind");
            assert_eq!(decoded, kind);
        }
    }

    #[test]
    fn cli_providers_detect_cross_platform_with_spaces_and_accents() {
        // Windows: Claude via USERPROFILE\.local\bin with accented username and spaces
        let user_profile = r"C:\Users\João Silva";
        let claude_exe = PathBuf::from(user_profile)
            .join(".local")
            .join("bin")
            .join("claude.exe");
        let claude_env = Arc::new(
            MockEnv::new()
                .with_var("USERPROFILE", user_profile)
                .with_file(&claude_exe),
        );
        let claude_probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));
        let claude = CliProvider::claude_code(
            claude_env,
            claude_probe.clone(),
            Duration::from_secs(2),
            true,
        );
        assert_eq!(claude.detect(), Some(claude_exe.clone()));
        assert_eq!(claude.check_status(), ProviderAuthStatus::Authenticated);
        assert_eq!(
            claude_probe.calls(),
            vec![(
                claude_exe,
                vec!["auth".to_string(), "status".to_string()]
            )]
        );

        // Windows: Codex via APPDATA\npm\codex.cmd
        let app_data = r"C:\Users\João Silva\AppData\Roaming";
        let codex_cmd = PathBuf::from(app_data).join("npm").join("codex.cmd");
        let codex_env = Arc::new(
            MockEnv::new()
                .with_var("APPDATA", app_data)
                .with_file(&codex_cmd),
        );
        let codex_probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(1))));
        let codex = CliProvider::codex(
            codex_env,
            codex_probe.clone(),
            Duration::from_secs(2),
            true,
        );
        assert_eq!(codex.detect(), Some(codex_cmd.clone()));
        assert_eq!(codex.check_status(), ProviderAuthStatus::Unauthenticated);
        assert_eq!(
            codex_probe.calls(),
            vec![(
                codex_cmd,
                vec!["login".to_string(), "status".to_string()]
            )]
        );

        // Unix: Gemini via /opt/homebrew/bin/gemini (no status probe)
        let gemini_bin = PathBuf::from("/opt/homebrew/bin/gemini");
        let gemini_env = Arc::new(MockEnv::new().with_file(&gemini_bin));
        let gemini_probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(2))));
        let gemini = CliProvider::gemini_cli(
            gemini_env,
            gemini_probe.clone(),
            Duration::from_secs(2),
            false,
        );
        assert_eq!(gemini.detect(), Some(gemini_bin));
        assert_eq!(gemini.check_status(), ProviderAuthStatus::NotRequired);
        assert!(gemini_probe.calls().is_empty());

        // Unix: OpenCode via HOME/.opencode/bin/opencode (no status probe)
        let opencode_bin = PathBuf::from("/home/joão silva/.opencode/bin/opencode");
        let opencode_env = Arc::new(
            MockEnv::new()
                .with_var("HOME", "/home/joão silva")
                .with_file(&opencode_bin),
        );
        let opencode_probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(2))));
        let opencode = CliProvider::open_code(
            opencode_env,
            opencode_probe.clone(),
            Duration::from_secs(2),
            false,
        );
        assert_eq!(opencode.detect(), Some(opencode_bin));
        assert_eq!(opencode.check_status(), ProviderAuthStatus::NotRequired);
        assert!(opencode_probe.calls().is_empty());
    }

    #[test]
    fn cli_providers_handle_missing_timeout_unexpected_exit_and_spawn_error() {
        let empty_env = Arc::new(MockEnv::new());
        let unused_probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));

        let missing_gemini = CliProvider::gemini_cli(
            empty_env.clone(),
            unused_probe.clone(),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(
            missing_gemini.check_status(),
            ProviderAuthStatus::NotInstalled
        );
        assert!(unused_probe.calls().is_empty());

        let missing_opencode = CliProvider::open_code(
            empty_env,
            unused_probe,
            Duration::from_secs(1),
            true,
        );
        assert_eq!(
            missing_opencode.check_status(),
            ProviderAuthStatus::NotInstalled
        );

        let exe = PathBuf::from(r"C:\bin\claude.exe");
        let env = Arc::new(MockEnv::new().with_var("PATH", r"C:\bin").with_file(&exe));

        let timeout = CliProvider::claude_code(
            env.clone(),
            Arc::new(MockProbe::returning(ProbeResult::Timeout)),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(timeout.check_status(), ProviderAuthStatus::Timeout);

        let unexpected = CliProvider::claude_code(
            env.clone(),
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(127)))),
            Duration::from_secs(1),
            true,
        );
        assert!(matches!(
            unexpected.check_status(),
            ProviderAuthStatus::Error(_)
        ));

        let no_code = CliProvider::claude_code(
            env.clone(),
            Arc::new(MockProbe::returning(ProbeResult::Exited(None))),
            Duration::from_secs(1),
            true,
        );
        assert!(matches!(no_code.check_status(), ProviderAuthStatus::Error(_)));

        let spawn_err = CliProvider::claude_code(
            env,
            Arc::new(MockProbe::returning(ProbeResult::SpawnError(
                "permission denied".to_string(),
            ))),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(
            spawn_err.check_status(),
            ProviderAuthStatus::Error("permission denied".to_string())
        );
    }

    #[test]
    fn cli_providers_launch_validation_blocks_injection_and_invalid_cwd() {
        let floor_dir = make_temp_floor_dir("cli-Área Café");
        let floor_str = floor_dir.to_string_lossy().into_owned();
        let bin_dir = r"C:\Program Files\Agents";
        let env = Arc::new(
            MockEnv::new()
                .with_var("PATH", bin_dir)
                .with_file(PathBuf::from(bin_dir).join("claude.exe"))
                .with_file(PathBuf::from(bin_dir).join("codex.exe"))
                .with_file(PathBuf::from(bin_dir).join("gemini.exe"))
                .with_file(PathBuf::from(bin_dir).join("opencode.exe")),
        );
        let probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));

        let claude = CliProvider::claude_code(env.clone(), probe.clone(), Duration::from_secs(1), true);
        let codex = CliProvider::codex(env.clone(), probe.clone(), Duration::from_secs(1), true);
        let gemini = CliProvider::gemini_cli(env.clone(), probe.clone(), Duration::from_secs(1), true);
        let opencode = CliProvider::open_code(env, probe, Duration::from_secs(1), true);

        let mut custom_env = BTreeMap::new();
        custom_env.insert("CUSTOM_FLAG".to_string(), "1".to_string());

        let claude_spec = claude
            .resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some("claude-sonnet-4-5".to_string()),
                    resume_session_id: None,
                    extra_args: vec!["--print".to_string()],
                    env: custom_env.clone(),
                },
            )
            .expect("claude launch");
        assert_eq!(claude_spec.provider_id, "claude");
        assert_eq!(
            claude_spec.args,
            vec!["--model", "claude-sonnet-4-5", "--print"]
        );
        assert_eq!(claude_spec.cwd, floor_str);
        assert_eq!(claude_spec.env, custom_env);

        let opencode_spec = opencode
            .resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some("anthropic/claude-sonnet-4-5".to_string()),
                    resume_session_id: None,
                    extra_args: Vec::new(),
                    env: BTreeMap::new(),
                },
            )
            .expect("opencode launch");
        assert_eq!(
            opencode_spec.args,
            vec!["--model", "anthropic/claude-sonnet-4-5"]
        );

        // Login specs
        assert_eq!(
            claude.resolve_login(&floor_str).expect("claude login").args,
            vec!["auth", "login"]
        );
        assert_eq!(
            codex.resolve_login(&floor_str).expect("codex login").args,
            vec!["login"]
        );
        assert_eq!(
            opencode
                .resolve_login(&floor_str)
                .expect("opencode login")
                .args,
            vec!["auth", "login"]
        );
        assert!(matches!(
            gemini.resolve_login(&floor_str),
            Err(ProviderError::InvalidOption(_))
        ));

        // Reject leading '-', whitespace, NUL, control chars, and empty model
        for bad_model in [
            "",
            "   ",
            "-m",
            "--danger=true",
            "gpt-4o --exec",
            "model\0evil",
            "model\nevil",
        ] {
            let err = claude.resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some(bad_model.to_string()),
                    resume_session_id: None,
                    extra_args: Vec::new(),
                    env: BTreeMap::new(),
                },
            );
            assert!(
                matches!(err, Err(ProviderError::InvalidOption(_))),
                "expected InvalidOption for model={bad_model:?}, got {err:?}"
            );
        }

        // Reject NUL in extra_args
        assert!(matches!(
            codex.resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: None,
                    resume_session_id: None,
                    extra_args: vec!["--flag\0bad".to_string()],
                    env: BTreeMap::new(),
                },
            ),
            Err(ProviderError::InvalidOption(_))
        ));

        // Reject invalid env key/value (must not leak secret values in error message)
        let mut bad_env = BTreeMap::new();
        bad_env.insert("API_KEY".to_string(), "super-secret\0value".to_string());
        let env_err = gemini
            .resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: None,
                    resume_session_id: None,
                    extra_args: Vec::new(),
                    env: bad_env,
                },
            )
            .expect_err("expected InvalidOption for NUL env value");
        assert!(!env_err.to_string().contains("super-secret"));

        // Reject missing floor cwd
        assert!(matches!(
            gemini.resolve_launch(r"Z:\missing\maestrinho-floor", &LaunchOptions::default()),
            Err(ProviderError::InvalidCwd(_))
        ));

        let _ = std::fs::remove_dir_all(&floor_dir);
    }

    #[test]
    fn find_executable_in_path_windows_skips_extensionless_posix_shim() {
        let bin_dir = r"C:\Users\João Silva\AppData\Roaming\npm";
        let posix_shim = PathBuf::from(bin_dir).join("codex");
        let cmd_shim = PathBuf::from(bin_dir).join("codex.cmd");
        let exe_bin = PathBuf::from(bin_dir).join("codex.exe");

        // Extensionless POSIX shim + `.cmd` -> must pick `.cmd`, never extensionless shim.
        let env_cmd = MockEnv::new()
            .with_var("PATH", bin_dir)
            .with_file(&posix_shim)
            .with_file(&cmd_shim);
        assert_eq!(
            crate::providers::find_executable_in_path(&env_cmd, "codex", true),
            Some(cmd_shim.clone())
        );

        // Extensionless POSIX shim + `.cmd` + `.exe` -> must pick `.exe` per default PATHEXT.
        let env_exe = MockEnv::new()
            .with_var("PATH", bin_dir)
            .with_file(&posix_shim)
            .with_file(&cmd_shim)
            .with_file(&exe_bin);
        assert_eq!(
            crate::providers::find_executable_in_path(&env_exe, "codex", true),
            Some(exe_bin)
        );

        // Only extensionless POSIX shim on Windows -> must return None.
        let env_posix_only = MockEnv::new()
            .with_var("PATH", bin_dir)
            .with_file(&posix_shim);
        assert_eq!(
            crate::providers::find_executable_in_path(&env_posix_only, "codex", true),
            None
        );

        // On Unix, extensionless file is still valid and returned.
        assert_eq!(
            crate::providers::find_executable_in_path(&env_posix_only, "codex", false),
            Some(posix_shim)
        );
    }

    #[test]
    fn cli_fallback_prefers_exe_over_cmd_shim_and_blocks_batch_metacharacters() {
        let floor_dir = make_temp_floor_dir("cli-batch-Área Café");
        let floor_str = floor_dir.to_string_lossy().into_owned();
        let app_data = r"C:\Users\João Silva\AppData\Roaming";
        let user_profile = r"C:\Users\João Silva";
        let npm_cmd = PathBuf::from(app_data).join("npm").join("claude.cmd");
        let npm_exe = PathBuf::from(app_data).join("npm").join("claude.exe");
        let local_exe = PathBuf::from(user_profile)
            .join(".local")
            .join("bin")
            .join("claude.exe");

        // When `.cmd` and `.exe` both exist in fallback dirs, `.exe` wins.
        let env_both = Arc::new(
            MockEnv::new()
                .with_var("APPDATA", app_data)
                .with_var("USERPROFILE", user_profile)
                .with_file(&npm_cmd)
                .with_file(&local_exe),
        );
        let claude_both = CliProvider::claude_code(
            env_both,
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0)))),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(claude_both.detect(), Some(local_exe));

        // Within %APPDATA%\npm itself, `.exe` wins over `.cmd`.
        let env_npm_both = Arc::new(
            MockEnv::new()
                .with_var("APPDATA", app_data)
                .with_file(&npm_cmd)
                .with_file(&npm_exe),
        );
        let claude_npm_both = CliProvider::claude_code(
            env_npm_both,
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0)))),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(claude_npm_both.detect(), Some(npm_exe));

        // When only `.cmd` exists, launch accepts safe args and rejects cmd.exe metacharacters.
        let env_cmd_only = Arc::new(
            MockEnv::new()
                .with_var("APPDATA", app_data)
                .with_file(&npm_cmd),
        );
        let claude_cmd = CliProvider::claude_code(
            env_cmd_only,
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0)))),
            Duration::from_secs(1),
            true,
        );
        assert_eq!(claude_cmd.detect(), Some(npm_cmd));

        assert!(claude_cmd
            .resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: Some("claude-sonnet-4-5".to_string()),
                    resume_session_id: None,
                    extra_args: vec!["--verbose".to_string()],
                    env: BTreeMap::new(),
                },
            )
            .is_ok());

        for bad_arg in [
            "a & calc.exe",
            "a|whoami",
            "a<in",
            "a>out",
            "a^b",
            "%COMSPEC%",
            "!SECRET!",
            "\"quoted\"",
            "line1\nline2",
            "line1\rline2",
        ] {
            let res = claude_cmd.resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: None,
                    resume_session_id: None,
                    extra_args: vec![bad_arg.to_string()],
                    env: BTreeMap::new(),
                },
            );
            assert!(
                matches!(res, Err(ProviderError::InvalidOption(_))),
                "expected InvalidOption for batch arg={bad_arg:?}, got {res:?}"
            );
        }

        let _ = std::fs::remove_dir_all(&floor_dir);
    }

    #[test]
    fn resume_session_id_builds_separate_argv_for_all_providers_and_shell_ignores_it() {
        let floor_dir = make_temp_floor_dir("resume-args");
        let floor_str = floor_dir.to_string_lossy().into_owned();
        let bin_dir = r"C:\bin";
        let env = Arc::new(
            MockEnv::new()
                .with_var("PATH", bin_dir)
                .with_file(PathBuf::from(bin_dir).join("agy.exe"))
                .with_file(PathBuf::from(bin_dir).join("claude.exe"))
                .with_file(PathBuf::from(bin_dir).join("codex.exe"))
                .with_file(PathBuf::from(bin_dir).join("gemini.exe"))
                .with_file(PathBuf::from(bin_dir).join("opencode.exe"))
                .with_file(PathBuf::from(bin_dir).join("pwsh.exe")),
        );
        let probe = Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0))));

        let opts = LaunchOptions {
            model: Some("default-model".to_string()),
            resume_session_id: Some("550e8400-e29b-41d4-a716-446655440000".to_string()),
            extra_args: vec!["--extra".to_string()],
            env: BTreeMap::new(),
        };

        let agy = AgyProvider::new(env.clone(), probe.clone(), Duration::from_secs(1), true);
        assert_eq!(
            agy.resolve_launch(&floor_str, &opts).expect("agy resume").args,
            vec![
                "--resume",
                "550e8400-e29b-41d4-a716-446655440000",
                "--model",
                "default-model",
                "--extra",
            ]
        );

        let claude = CliProvider::claude_code(env.clone(), probe.clone(), Duration::from_secs(1), true);
        assert_eq!(
            claude.resolve_launch(&floor_str, &opts).expect("claude resume").args,
            vec![
                "--model",
                "default-model",
                "--resume",
                "550e8400-e29b-41d4-a716-446655440000",
                "--extra",
            ]
        );

        let codex = CliProvider::codex(env.clone(), probe.clone(), Duration::from_secs(1), true);
        assert_eq!(
            codex.resolve_launch(&floor_str, &opts).expect("codex resume").args,
            vec![
                "resume",
                "550e8400-e29b-41d4-a716-446655440000",
                "--model",
                "default-model",
                "--extra",
            ]
        );

        let gemini = CliProvider::gemini_cli(env.clone(), probe.clone(), Duration::from_secs(1), true);
        assert_eq!(
            gemini.resolve_launch(&floor_str, &opts).expect("gemini resume").args,
            vec![
                "--model",
                "default-model",
                "--resume",
                "550e8400-e29b-41d4-a716-446655440000",
                "--extra",
            ]
        );

        let opencode = CliProvider::open_code(env.clone(), probe, Duration::from_secs(1), true);
        assert_eq!(
            opencode.resolve_launch(&floor_str, &opts).expect("opencode resume").args,
            vec![
                "--model",
                "default-model",
                "--session",
                "550e8400-e29b-41d4-a716-446655440000",
                "--extra",
            ]
        );

        // Shell ignores resume_session_id gracefully.
        let shell = ShellProvider::new(env, true);
        let shell_spec = shell
            .resolve_launch(
                &floor_str,
                &LaunchOptions {
                    model: None,
                    resume_session_id: Some("550e8400-e29b-41d4-a716-446655440000".to_string()),
                    extra_args: Vec::new(),
                    env: BTreeMap::new(),
                },
            )
            .expect("shell ignores resume_session_id");
        assert!(shell_spec.args.is_empty());

        // Reject malicious resume_session_id values across agy and CLI providers.
        for bad_id in [
            "",
            "--evil",
            "-r",
            "id with space",
            "id\0null",
            "id\nnewline",
            "id&calc.exe",
            "id|whoami",
            "%PATH%",
            "!SECRET!",
            "id^x",
            "\"quoted\"",
        ] {
            let bad_opts = LaunchOptions {
                model: None,
                resume_session_id: Some(bad_id.to_string()),
                extra_args: Vec::new(),
                env: BTreeMap::new(),
            };
            assert!(
                matches!(
                    agy.resolve_launch(&floor_str, &bad_opts),
                    Err(ProviderError::InvalidOption(_))
                ),
                "expected agy InvalidOption for resume_session_id={bad_id:?}"
            );
            assert!(
                matches!(
                    claude.resolve_launch(&floor_str, &bad_opts),
                    Err(ProviderError::InvalidOption(_))
                ),
                "expected claude InvalidOption for resume_session_id={bad_id:?}"
            );
            assert!(
                matches!(
                    codex.resolve_launch(&floor_str, &bad_opts),
                    Err(ProviderError::InvalidOption(_))
                ),
                "expected codex InvalidOption for resume_session_id={bad_id:?}"
            );
        }

        let _ = std::fs::remove_dir_all(&floor_dir);
    }

    #[test]
    fn agy_conversation_list_parser_and_runner_work_safely() {
        use crate::providers::agy::{parse_agy_conversation_ids, ConversationListRunner};

        let sample = "\
Saved conversations: 3 (total 5.2 MB)

ID                                    SIZE      MODIFIED          STATUS  TITLE
550e8400-e29b-41d4-a716-446655440000  608.0 KB  2026-12-22 11:15  idle    First
6BA7B810-9DAD-11D1-80B4-00C04FD430C8  2.7 MB    2026-12-22 14:01  idle    Second Upper
550e8400-e29b-41d4-a716-446655440000  608.0 KB  2026-12-22 11:15  idle    Duplicate
not-a-uuid                            1.0 KB    2026-12-22 14:02  idle    Ignored

Showing 3 of 3 conversations (use --limit 0 to show all).
";
        assert_eq!(
            parse_agy_conversation_ids(sample),
            vec![
                "550e8400-e29b-41d4-a716-446655440000".to_string(),
                "6ba7b810-9dad-11d1-80b4-00c04fd430c8".to_string(),
            ]
        );
        assert!(parse_agy_conversation_ids("").is_empty());

        struct MockRunner {
            result: Result<String, ProviderError>,
            captured: Mutex<Option<(PathBuf, Vec<String>)>>,
        }
        impl ConversationListRunner for MockRunner {
            fn run_capture(
                &self,
                program: &Path,
                args: &[&str],
                _timeout: Duration,
            ) -> Result<String, ProviderError> {
                *self.captured.lock().unwrap_or_else(|p| p.into_inner()) = Some((
                    program.to_path_buf(),
                    args.iter().map(|s| (*s).to_string()).collect(),
                ));
                self.result.clone()
            }
        }

        let exe = PathBuf::from(r"C:\bin\agy.exe");
        let env = Arc::new(MockEnv::new().with_var("PATH", r"C:\bin").with_file(&exe));
        let agy = AgyProvider::new(
            env,
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0)))),
            Duration::from_secs(2),
            true,
        );
        let runner = MockRunner {
            result: Ok(sample.to_string()),
            captured: Mutex::new(None),
        };
        let ids = agy.list_conversations_with(&runner).expect("list conversations");
        assert_eq!(ids.len(), 2);
        let captured = runner.captured.lock().unwrap().clone().expect("captured");
        assert_eq!(captured.0, exe);
        assert_eq!(
            captured.1,
            vec!["conversations", "list", "--limit", "0", "--sort", "age"]
        );

        let missing_agy = AgyProvider::new(
            Arc::new(MockEnv::new()),
            Arc::new(MockProbe::returning(ProbeResult::Exited(Some(0)))),
            Duration::from_secs(1),
            true,
        );
        assert!(matches!(
            missing_agy.list_conversations_with(&runner),
            Err(ProviderError::NotInstalled(_))
        ));
    }
}
