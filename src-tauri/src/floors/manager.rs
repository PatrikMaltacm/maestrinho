use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::floors::{
    landing, parse_worktree_list_porcelain, CompositeFloorCleanup, FloorCreateRequest,
    FloorCreateResult, FloorDiffRequest, FloorDiffSummary, FloorError, FloorMergeRequest,
    FloorMergeResult, FloorOpenPrRequest, FloorOpenPrResult, FloorPruneResult, FloorRemoveRequest,
    FloorResourceCleanup, GitRunner, PrRunner, PtyFloorCleanup, SystemGitRunner, SystemPrRunner,
    WorktreeInfo,
};
use crate::pty::PtyManager;

pub(crate) const GROUND_FLOOR_ID: &str = "floor-ground";
const REMOVE_RETRY_DELAY: Duration = Duration::from_millis(150);

pub(crate) fn validate_project_root(project_root: &str) -> Result<(PathBuf, PathBuf), FloorError> {
    if project_root.trim().is_empty() || project_root.contains('\0') {
        return Err(FloorError::InvalidProjectRoot(
            "projectRoot vazio ou contendo byte nulo".to_string(),
        ));
    }

    let path = PathBuf::from(project_root);
    if !path.is_absolute() {
        return Err(FloorError::InvalidProjectRoot(format!(
            "projectRoot deve ser absoluto: {project_root}"
        )));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(FloorError::InvalidPath(format!(
            "path traversal não permitido em projectRoot: {project_root}"
        )));
    }

    let meta = fs::metadata(&path).map_err(|err| {
        FloorError::InvalidProjectRoot(format!("não foi possível acessar '{project_root}': {err}"))
    })?;
    if !meta.is_dir() {
        return Err(FloorError::InvalidProjectRoot(format!(
            "projectRoot não é um diretório: {project_root}"
        )));
    }

    let canonical = fs::canonicalize(&path).map_err(|err| {
        FloorError::Io(format!("falha ao resolver '{project_root}': {err}"))
    })?;

    Ok((path, canonical))
}

pub(crate) fn validate_git_ref(value: &str, label: &str) -> Result<String, FloorError> {
    if value.trim().is_empty() || value != value.trim() {
        return Err(FloorError::InvalidRef(format!(
            "{label} vazio ou com espaços nas extremidades"
        )));
    }
    if value.starts_with('-') || value.starts_with('/') || value.ends_with('/') {
        return Err(FloorError::InvalidRef(format!(
            "{label} inválido: '{value}'"
        )));
    }
    if value.contains('\0')
        || value.contains("..")
        || value.contains("@{")
        || value.contains("//")
        || value.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, '~' | '^' | ':' | '\\' | '*' | '?' | '[')
        })
    {
        return Err(FloorError::InvalidRef(format!(
            "{label} contém caracteres proibidos: '{value}'"
        )));
    }

    Ok(value.to_string())
}

fn resolve_worktree_target(
    project_root: &Path,
    canonical_root: &Path,
    raw_path: &str,
) -> Result<PathBuf, FloorError> {
    if raw_path.trim().is_empty() || raw_path.contains('\0') {
        return Err(FloorError::InvalidPath(
            "caminho de worktree vazio ou contendo byte nulo".to_string(),
        ));
    }

    let candidate = Path::new(raw_path);
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(FloorError::InvalidPath(format!(
            "path traversal não permitido em worktree path: {raw_path}"
        )));
    }

    let resolved = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        if raw_path.starts_with('-') {
            return Err(FloorError::InvalidPath(format!(
                "caminho relativo inválido: {raw_path}"
            )));
        }
        project_root.join(candidate)
    };

    if let Ok(canonical_target) = fs::canonicalize(&resolved) {
        if canonical_target == canonical_root {
            return Err(FloorError::CannotRemoveMainWorktree(raw_path.to_string()));
        }
    }

    Ok(resolved)
}

/// Safely copies `<project_root>/.env` into `<worktree>/.env` only when the source is a regular
/// file residing inside `canonical_root` (blocks symlink/junction escape).
fn copy_env_if_present(
    project_root: &Path,
    canonical_root: &Path,
    worktree_path: &Path,
) -> Result<bool, FloorError> {
    let src = project_root.join(".env");
    if fs::symlink_metadata(&src).is_err() {
        return Ok(false);
    }

    let canonical_src = fs::canonicalize(&src).map_err(|err| {
        FloorError::InvalidPath(format!(".env inválido ou inacessível: {err}"))
    })?;
    if !canonical_src.starts_with(canonical_root) || !canonical_src.is_file() {
        return Err(FloorError::InvalidPath(
            ".env aponta para fora de projectRoot ou não é um arquivo regular".to_string(),
        ));
    }

    let canonical_wt = fs::canonicalize(worktree_path).map_err(|err| {
        FloorError::Io(format!(
            "falha ao resolver worktree criada '{}': {err}",
            worktree_path.display()
        ))
    })?;
    let dest = canonical_wt.join(".env");
    if fs::symlink_metadata(&dest).is_ok() {
        return Ok(false);
    }

    let contents = fs::read(&canonical_src)
        .map_err(|err| FloorError::Io(format!("falha ao ler .env: {err}")))?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&dest)
        .map_err(|err| FloorError::Io(format!("falha ao criar .env na worktree: {err}")))?;
    file.write_all(&contents)
        .map_err(|err| FloorError::Io(format!("falha ao gravar .env na worktree: {err}")))?;
    file.flush()
        .map_err(|err| FloorError::Io(format!("falha ao dar flush no .env: {err}")))?;

    Ok(true)
}

pub(crate) fn format_git_failure(
    args: &[&str],
    stderr: &str,
    stdout: &str,
    code: Option<i32>,
) -> FloorError {
    let detail = if !stderr.trim().is_empty() {
        stderr.trim()
    } else if !stdout.trim().is_empty() {
        stdout.trim()
    } else {
        "sem detalhes"
    };
    FloorError::GitFailed(format!(
        "git {} falhou (exit {:?}): {detail}",
        args.join(" "),
        code
    ))
}

pub(crate) fn canonical_or_normalized(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

pub struct FloorManager {
    git: Arc<dyn GitRunner>,
    cleanup: Arc<dyn FloorResourceCleanup>,
    pr: Arc<dyn PrRunner>,
}

impl FloorManager {
    pub fn new(git: Arc<dyn GitRunner>, cleanup: Arc<dyn FloorResourceCleanup>) -> Self {
        Self::with_pr_runner(git, cleanup, Arc::new(SystemPrRunner::default()))
    }

    pub fn with_pr_runner(
        git: Arc<dyn GitRunner>,
        cleanup: Arc<dyn FloorResourceCleanup>,
        pr: Arc<dyn PrRunner>,
    ) -> Self {
        Self { git, cleanup, pr }
    }

    pub fn with_pty_manager(pty_manager: Arc<PtyManager>) -> Self {
        let composite = CompositeFloorCleanup::new(vec![Arc::new(PtyFloorCleanup::new(
            pty_manager,
        ))]);
        Self::new(Arc::new(SystemGitRunner::default()), Arc::new(composite))
    }

    pub fn list(&self, project_root: &str) -> Result<Vec<WorktreeInfo>, FloorError> {
        let (root, _) = validate_project_root(project_root)?;
        let args = ["worktree", "list", "--porcelain"];
        let out = self.git.run(&root, &args)?;
        if out.status_code != Some(0) {
            return Err(format_git_failure(&args, &out.stderr, &out.stdout, out.status_code));
        }

        Ok(parse_worktree_list_porcelain(&out.stdout))
    }

    pub fn create(&self, request: &FloorCreateRequest) -> Result<FloorCreateResult, FloorError> {
        let (root, canonical_root) = validate_project_root(&request.project_root)?;
        let branch = validate_git_ref(&request.branch, "branch")?;
        let base_ref = match request.base_ref.as_deref() {
            Some(base) => Some(validate_git_ref(base, "baseRef")?),
            None => None,
        };

        let target_path = resolve_worktree_target(&root, &canonical_root, &request.path)?;
        if fs::symlink_metadata(&target_path).is_ok() {
            return Err(FloorError::InvalidPath(format!(
                "destino da worktree já existe: {}",
                target_path.display()
            )));
        }

        let target_str = target_path.to_string_lossy().into_owned();
        let mut args: Vec<&str> = vec!["worktree", "add", "-b", &branch, &target_str];
        if let Some(ref base) = base_ref {
            args.push(base);
        }

        let out = self.git.run(&root, &args)?;
        if out.status_code != Some(0) {
            return Err(format_git_failure(&args, &out.stderr, &out.stdout, out.status_code));
        }

        let copied_env = if request.copy_env {
            copy_env_if_present(&root, &canonical_root, &target_path)?
        } else {
            false
        };

        let canonical_target = canonical_or_normalized(&target_path);
        let worktree = self
            .list(&request.project_root)?
            .into_iter()
            .find(|wt| canonical_or_normalized(Path::new(&wt.path)) == canonical_target)
            .unwrap_or_else(|| WorktreeInfo {
                path: target_str,
                head: None,
                branch: Some(branch),
                detached: false,
                bare: false,
                locked: false,
                lock_reason: None,
                prunable: false,
                prunable_reason: None,
                is_main: false,
            });

        Ok(FloorCreateResult {
            worktree,
            copied_env,
        })
    }

    pub fn remove(&self, request: &FloorRemoveRequest) -> Result<FloorPruneResult, FloorError> {
        let (root, canonical_root) = validate_project_root(&request.project_root)?;
        if request.floor_id.trim().is_empty() || request.floor_id.contains('\0') {
            return Err(FloorError::InvalidFloorId(
                "floorId vazio ou contendo byte nulo".to_string(),
            ));
        }
        if request.floor_id == GROUND_FLOOR_ID {
            return Err(FloorError::CannotRemoveMainWorktree(request.floor_id.clone()));
        }

        let target_path = resolve_worktree_target(&root, &canonical_root, &request.worktree_path)?;
        let canonical_target = canonical_or_normalized(&target_path);

        let existing = self.list(&request.project_root)?;
        if let Some(main_wt) = existing.iter().find(|wt| wt.is_main) {
            if canonical_or_normalized(Path::new(&main_wt.path)) == canonical_target {
                return Err(FloorError::CannotRemoveMainWorktree(
                    request.worktree_path.clone(),
                ));
            }
        }

        // CRITICAL (Windows file locks): always terminate PTYs / watchers BEFORE removing the worktree.
        self.cleanup
            .cleanup_floor(&request.floor_id)
            .map_err(FloorError::CleanupFailed)?;

        let target_str = target_path.to_string_lossy().into_owned();
        let mut remove_args: Vec<&str> = vec!["worktree", "remove"];
        if request.force {
            remove_args.push("--force");
        }
        remove_args.push("--");
        remove_args.push(&target_str);

        let mut remove_out = self.git.run(&root, &remove_args)?;
        if remove_out.status_code != Some(0) {
            // Brief single retry handles transient Windows handle-release / AV indexer delays.
            thread::sleep(REMOVE_RETRY_DELAY);
            remove_out = self.git.run(&root, &remove_args)?;
        }
        if remove_out.status_code != Some(0) {
            return Err(format_git_failure(
                &remove_args,
                &remove_out.stderr,
                &remove_out.stdout,
                remove_out.status_code,
            ));
        }

        self.prune(&request.project_root)
    }

    pub fn prune(&self, project_root: &str) -> Result<FloorPruneResult, FloorError> {
        let (root, _) = validate_project_root(project_root)?;
        let args = ["worktree", "prune", "--verbose"];
        let out = self.git.run(&root, &args)?;
        if out.status_code != Some(0) {
            return Err(format_git_failure(&args, &out.stderr, &out.stdout, out.status_code));
        }

        let details = out
            .stderr
            .lines()
            .chain(out.stdout.lines())
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(ToOwned::to_owned)
            .collect();

        Ok(FloorPruneResult { details })
    }

    pub fn diff(&self, request: &FloorDiffRequest) -> Result<FloorDiffSummary, FloorError> {
        landing::floor_diff(self.git.as_ref(), request)
    }

    pub fn merge(&self, request: &FloorMergeRequest) -> Result<FloorMergeResult, FloorError> {
        landing::floor_merge(self, self.git.as_ref(), request)
    }

    pub fn open_pr(&self, request: &FloorOpenPrRequest) -> Result<FloorOpenPrResult, FloorError> {
        landing::floor_open_pr(self.git.as_ref(), self.pr.as_ref(), request)
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::floors::GitOutput;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-floor-{label}-{}-{nanos}",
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

    struct RecordingCleanup {
        events: Mutex<Vec<String>>,
    }

    impl RecordingCleanup {
        fn new() -> Self {
            Self {
                events: Mutex::new(Vec::new()),
            }
        }

        fn events(&self) -> Vec<String> {
            self.events
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        }
    }

    impl FloorResourceCleanup for RecordingCleanup {
        fn cleanup_floor(&self, floor_id: &str) -> Result<(), String> {
            self.events
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(format!("cleanup:{floor_id}"));
            Ok(())
        }
    }

    struct OrderingGitRunner {
        inner: SystemGitRunner,
        events: Arc<RecordingCleanup>,
    }

    impl GitRunner for OrderingGitRunner {
        fn run(&self, project_root: &Path, args: &[&str]) -> Result<GitOutput, FloorError> {
            if args.starts_with(&["worktree", "remove"]) {
                self.events
                    .events
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .push("git:remove".to_string());
            } else if args.starts_with(&["worktree", "prune"]) {
                self.events
                    .events
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .push("git:prune".to_string());
            }
            self.inner.run(project_root, args)
        }
    }

    fn init_git_repo(dir: &Path) {
        let run = |args: &[&str]| {
            let status = Command::new("git")
                .args(args)
                .current_dir(dir)
                .status()
                .expect("run git setup command");
            assert!(status.success(), "git {:?} failed", args);
        };

        run(&["init", "-b", "main"]);
        run(&["config", "user.email", "test@maestrinho.dev"]);
        run(&["config", "user.name", "Maestrinho Test"]);
        fs::write(dir.join("README.md"), "# test\n").expect("write README");
        fs::write(dir.join(".env"), "API_MODE=local\n").expect("write .env");
        run(&["add", "README.md"]);
        run(&["commit", "-m", "initial commit"]);
    }

    #[test]
    fn parses_porcelain_with_multiple_worktrees_crlf_spaces_and_states() {
        let sample = concat!(
            "worktree D:/Projetos/Área Café\r\n",
            "HEAD 1111111111111111111111111111111111111111\r\n",
            "branch refs/heads/main\r\n",
            "\r\n",
            "worktree D:/Projetos/Área Café/.worktrees/feature-a\r\n",
            "HEAD 2222222222222222222222222222222222222222\r\n",
            "detached\r\n",
            "locked em uso pelo agente\r\n",
            "\r\n",
            "worktree D:/Projetos/old\r\n",
            "HEAD 3333333333333333333333333333333333333333\r\n",
            "branch refs/heads/old-branch\r\n",
            "prunable gitdir file points to non-existent location"
        );

        let parsed = parse_worktree_list_porcelain(sample);
        assert_eq!(parsed.len(), 3);

        assert!(parsed[0].is_main);
        assert_eq!(parsed[0].path, "D:/Projetos/Área Café");
        assert_eq!(parsed[0].branch.as_deref(), Some("main"));
        assert!(!parsed[0].detached);

        assert!(!parsed[1].is_main);
        assert!(parsed[1].detached);
        assert!(parsed[1].locked);
        assert_eq!(parsed[1].lock_reason.as_deref(), Some("em uso pelo agente"));

        assert!(parsed[2].prunable);
        assert_eq!(parsed[2].branch.as_deref(), Some("old-branch"));
        assert_eq!(
            parsed[2].prunable_reason.as_deref(),
            Some("gitdir file points to non-existent location")
        );
    }

    #[test]
    fn full_git_worktree_lifecycle_copies_env_and_runs_cleanup_before_remove() {
        let repo = TempDirGuard::new("Repo Café");
        init_git_repo(repo.path());
        let root_str = repo.path().to_string_lossy().into_owned();

        let recorder = Arc::new(RecordingCleanup::new());
        let runner = Arc::new(OrderingGitRunner {
            inner: SystemGitRunner::default(),
            events: Arc::clone(&recorder),
        });
        let manager = FloorManager::new(runner, recorder.clone());

        let initial = manager.list(&root_str).expect("list initial worktrees");
        assert_eq!(initial.len(), 1);
        assert!(initial[0].is_main);

        let created = manager
            .create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/teste-acao".to_string(),
                path: ".worktrees/feature ação".to_string(),
                base_ref: Some("main".to_string()),
                copy_env: true,
            })
            .expect("create worktree");

        assert!(created.copied_env);
        assert_eq!(created.worktree.branch.as_deref(), Some("feat/teste-acao"));
        let wt_env = Path::new(&created.worktree.path).join(".env");
        assert_eq!(
            fs::read_to_string(&wt_env).expect("read copied .env"),
            "API_MODE=local\n"
        );

        let listed = manager.list(&root_str).expect("list after create");
        assert_eq!(listed.len(), 2);

        // Must refuse removing main worktree or Ground Floor.
        assert!(matches!(
            manager.remove(&FloorRemoveRequest {
                project_root: root_str.clone(),
                floor_id: "floor-ground".to_string(),
                worktree_path: created.worktree.path.clone(),
                force: false,
            }),
            Err(FloorError::CannotRemoveMainWorktree(_))
        ));
        assert!(matches!(
            manager.remove(&FloorRemoveRequest {
                project_root: root_str.clone(),
                floor_id: "floor-custom".to_string(),
                worktree_path: root_str.clone(),
                force: false,
            }),
            Err(FloorError::CannotRemoveMainWorktree(_))
        ));

        // Remove must run cleanup BEFORE git worktree remove, then prune.
        let _ = manager
            .remove(&FloorRemoveRequest {
                project_root: root_str.clone(),
                floor_id: "floor-wt-1".to_string(),
                worktree_path: ".worktrees/feature ação".to_string(),
                force: true,
            })
            .expect("remove worktree");

        assert_eq!(
            recorder.events(),
            vec!["cleanup:floor-wt-1", "git:remove", "git:prune"]
        );

        let final_list = manager.list(&root_str).expect("list after remove");
        assert_eq!(final_list.len(), 1);
    }

    #[test]
    fn rejects_option_injection_in_branch_and_base_ref() {
        let repo = TempDirGuard::new("injection");
        init_git_repo(repo.path());
        let root_str = repo.path().to_string_lossy().into_owned();
        let manager = FloorManager::new(
            Arc::new(SystemGitRunner::default()),
            Arc::new(RecordingCleanup::new()),
        );

        assert!(matches!(
            manager.create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "--upload-pack=evil".to_string(),
                path: ".worktrees/bad".to_string(),
                base_ref: None,
                copy_env: false,
            }),
            Err(FloorError::InvalidRef(_))
        ));

        assert!(matches!(
            manager.create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/ok".to_string(),
                path: ".worktrees/bad2".to_string(),
                base_ref: Some("-evil".to_string()),
                copy_env: false,
            }),
            Err(FloorError::InvalidRef(_))
        ));

        assert!(matches!(
            manager.create(&FloorCreateRequest {
                project_root: root_str,
                branch: "feat/ok".to_string(),
                path: "../escape".to_string(),
                base_ref: None,
                copy_env: false,
            }),
            Err(FloorError::InvalidPath(_))
        ));

        let err_json =
            serde_json::to_value(FloorError::InvalidRef("bad".to_string())).expect("json");
        assert_eq!(err_json["code"], "invalidRef");
        assert_eq!(err_json["message"], "bad");
    }
}
