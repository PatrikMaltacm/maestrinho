pub mod landing;
pub mod manager;

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::pty::PtyManager;

pub const DEFAULT_GIT_TIMEOUT: Duration = Duration::from_secs(30);
pub const DEFAULT_PR_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Error)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub enum FloorError {
    #[error("diretório do projeto inválido: {0}")]
    InvalidProjectRoot(String),
    #[error("caminho de worktree inválido: {0}")]
    InvalidPath(String),
    #[error("nome de branch ou ref inválido: {0}")]
    InvalidRef(String),
    #[error("id de Floor inválido: {0}")]
    InvalidFloorId(String),
    #[error("não é permitido remover o Ground Floor / worktree principal: {0}")]
    CannotRemoveMainWorktree(String),
    #[error("falha ao liberar recursos do Floor antes da remoção: {0}")]
    CleanupFailed(String),
    #[error("conflito durante o merge: {0}")]
    MergeConflict(String),
    #[error("existem alterações não commitadas: {0}")]
    DirtyWorktree(String),
    #[error("CLI gh indisponível ou não autenticada: {0}")]
    PrCliUnavailable(String),
    #[error("comando git falhou: {0}")]
    GitFailed(String),
    #[error("timeout ao executar comando git: {0}")]
    Timeout(String),
    #[error("erro de I/O: {0}")]
    Io(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: bool,
    pub lock_reason: Option<String>,
    pub prunable: bool,
    pub prunable_reason: Option<String>,
    pub is_main: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorCreateRequest {
    pub project_root: String,
    pub branch: String,
    pub path: String,
    pub base_ref: Option<String>,
    #[serde(default)]
    pub copy_env: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorCreateResult {
    pub worktree: WorktreeInfo,
    pub copied_env: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorRemoveRequest {
    pub project_root: String,
    pub floor_id: String,
    pub worktree_path: String,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorPruneResult {
    pub details: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitOutput {
    pub status_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// Abstract `git` CLI runner so parsing and error handling can be tested deterministically.
pub trait GitRunner: Send + Sync {
    fn run(&self, project_root: &Path, args: &[&str]) -> Result<GitOutput, FloorError>;
}

/// Abstract GitHub CLI (`gh`) runner so PR creation can be tested without network or local auth.
pub trait PrRunner: Send + Sync {
    fn run(&self, cwd: &Path, args: &[&str]) -> Result<GitOutput, FloorError>;
}

/// Resource cleanup hook executed before `git worktree remove` to release Windows file locks.
/// Production wires `PtyFloorCleanup` (and future issues like #17 can attach file watchers).
pub trait FloorResourceCleanup: Send + Sync {
    fn cleanup_floor(&self, floor_id: &str) -> Result<(), String>;
}

pub struct CompositeFloorCleanup {
    hooks: Mutex<Vec<Arc<dyn FloorResourceCleanup>>>,
}

impl Default for CompositeFloorCleanup {
    fn default() -> Self {
        Self::new(Vec::new())
    }
}

impl CompositeFloorCleanup {
    pub fn new(hooks: Vec<Arc<dyn FloorResourceCleanup>>) -> Self {
        Self {
            hooks: Mutex::new(hooks),
        }
    }

    pub fn register(&self, hook: Arc<dyn FloorResourceCleanup>) {
        self.hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(hook);
    }
}

impl FloorResourceCleanup for CompositeFloorCleanup {
    fn cleanup_floor(&self, floor_id: &str) -> Result<(), String> {
        let hooks = self
            .hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        for hook in hooks {
            hook.cleanup_floor(floor_id)?;
        }
        Ok(())
    }
}

pub struct PtyFloorCleanup {
    pty_manager: Arc<PtyManager>,
}

impl PtyFloorCleanup {
    pub fn new(pty_manager: Arc<PtyManager>) -> Self {
        Self { pty_manager }
    }
}

impl FloorResourceCleanup for PtyFloorCleanup {
    fn cleanup_floor(&self, floor_id: &str) -> Result<(), String> {
        self.pty_manager
            .kill_by_floor(floor_id)
            .map(|_| ())
            .map_err(|err| err.to_string())
    }
}

#[derive(Debug, Clone)]
pub struct SystemGitRunner {
    timeout: Duration,
}

impl Default for SystemGitRunner {
    fn default() -> Self {
        Self {
            timeout: DEFAULT_GIT_TIMEOUT,
        }
    }
}

impl SystemGitRunner {
    pub fn new(timeout: Duration) -> Self {
        Self { timeout }
    }
}

fn spawn_pipe_reader(pipe: Option<impl Read + Send + 'static>) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut reader) = pipe {
            let _ = reader.read_to_end(&mut buf);
        }
        buf
    })
}

pub(crate) fn run_command_with_timeout(
    mut cmd: Command,
    timeout: Duration,
    label: &str,
) -> Result<GitOutput, FloorError> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|err| {
        if label.starts_with("gh") && err.kind() == std::io::ErrorKind::NotFound {
            FloorError::PrCliUnavailable(
                "GitHub CLI (gh) não encontrado no PATH. Instale em https://cli.github.com/ e execute 'gh auth login'.".to_string(),
            )
        } else {
            FloorError::GitFailed(format!("falha ao iniciar {label}: {err}"))
        }
    })?;

    let stdout_handle = spawn_pipe_reader(child.stdout.take());
    let stderr_handle = spawn_pipe_reader(child.stderr.take());

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(FloorError::Timeout(format!(
                        "{label} excedeu timeout de {}s",
                        timeout.as_secs()
                    )));
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(FloorError::GitFailed(format!(
                    "falha ao aguardar {label}: {err}"
                )));
            }
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();

    Ok(GitOutput {
        status_code: status.code(),
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
    })
}

impl GitRunner for SystemGitRunner {
    fn run(&self, project_root: &Path, args: &[&str]) -> Result<GitOutput, FloorError> {
        let mut cmd = Command::new("git");
        // Disable octal path quoting so Unicode/accented Windows paths roundtrip cleanly.
        cmd.arg("-c")
            .arg("core.quotepath=false")
            .args(args)
            .current_dir(project_root);

        let label = format!("git {}", args.join(" "));
        run_command_with_timeout(cmd, self.timeout, &label)
    }
}

#[derive(Debug, Clone)]
pub struct SystemPrRunner {
    timeout: Duration,
}

impl Default for SystemPrRunner {
    fn default() -> Self {
        Self {
            timeout: DEFAULT_PR_TIMEOUT,
        }
    }
}

impl SystemPrRunner {
    pub fn new(timeout: Duration) -> Self {
        Self { timeout }
    }
}

impl PrRunner for SystemPrRunner {
    fn run(&self, cwd: &Path, args: &[&str]) -> Result<GitOutput, FloorError> {
        let mut cmd = Command::new("gh");
        cmd.args(args).current_dir(cwd);

        let label = if let Some(first) = args.first() {
            format!("gh {first}")
        } else {
            "gh".to_string()
        };
        run_command_with_timeout(cmd, self.timeout, &label)
    }
}

/// Parses `git worktree list --porcelain` output supporting LF/CRLF, spaces, Unicode,
/// detached/bare/locked/prunable states, and optional reasons.
pub fn parse_worktree_list_porcelain(output: &str) -> Vec<WorktreeInfo> {
    let mut worktrees: Vec<WorktreeInfo> = Vec::new();
    let mut current: Option<WorktreeInfo> = None;

    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            if let Some(entry) = current.take() {
                worktrees.push(entry);
            }
            continue;
        }

        if let Some(path) = line.strip_prefix("worktree ") {
            if let Some(entry) = current.take() {
                worktrees.push(entry);
            }
            let is_main = worktrees.is_empty();
            current = Some(WorktreeInfo {
                path: path.to_string(),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: false,
                lock_reason: None,
                prunable: false,
                prunable_reason: None,
                is_main,
            });
            continue;
        }

        let Some(entry) = current.as_mut() else {
            continue;
        };

        if let Some(head) = line.strip_prefix("HEAD ") {
            entry.head = Some(head.to_string());
        } else if let Some(branch) = line.strip_prefix("branch ") {
            let normalized = branch
                .strip_prefix("refs/heads/")
                .unwrap_or(branch)
                .to_string();
            entry.branch = Some(normalized);
        } else if line == "detached" {
            entry.detached = true;
        } else if line == "bare" {
            entry.bare = true;
        } else if line == "locked" {
            entry.locked = true;
        } else if let Some(reason) = line.strip_prefix("locked ") {
            entry.locked = true;
            entry.lock_reason = Some(reason.to_string());
        } else if line == "prunable" {
            entry.prunable = true;
        } else if let Some(reason) = line.strip_prefix("prunable ") {
            entry.prunable = true;
            entry.prunable_reason = Some(reason.to_string());
        }
    }

    if let Some(entry) = current.take() {
        worktrees.push(entry);
    }

    worktrees
}

pub use landing::{
    FloorDiffFile, FloorDiffRequest, FloorDiffSummary, FloorMergeRequest, FloorMergeResult,
    FloorMergeStrategy, FloorOpenPrRequest, FloorOpenPrResult, MAX_PATCH_BYTES,
};
pub use manager::FloorManager;
