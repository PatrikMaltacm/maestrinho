use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::floors::manager::{
    canonical_or_normalized, format_git_failure, validate_git_ref, validate_project_root,
    FloorManager, GROUND_FLOOR_ID,
};
use crate::floors::{
    parse_worktree_list_porcelain, FloorError, FloorRemoveRequest, GitRunner, PrRunner,
};

/// Maximum patch payload returned to the UI (512 KiB).
pub const MAX_PATCH_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorDiffRequest {
    pub project_root: String,
    pub floor_workdir: String,
    pub base_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorDiffFile {
    pub path: String,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorDiffSummary {
    pub branch: String,
    pub base_ref: String,
    pub ahead_count: u64,
    pub behind_count: u64,
    pub has_uncommitted_changes: bool,
    pub uncommitted_files: Vec<String>,
    pub files: Vec<FloorDiffFile>,
    pub patch: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FloorMergeStrategy {
    Merge,
    Squash,
    Rebase,
}

impl FloorMergeStrategy {
    fn as_label(self) -> &'static str {
        match self {
            Self::Merge => "merge --no-ff",
            Self::Squash => "squash",
            Self::Rebase => "rebase + fast-forward",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorMergeRequest {
    pub project_root: String,
    pub floor_id: String,
    pub floor_workdir: String,
    pub source_branch: String,
    pub target_branch: String,
    pub strategy: FloorMergeStrategy,
    pub commit_message: Option<String>,
    #[serde(default)]
    pub remove_floor_after: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorMergeResult {
    pub merged: bool,
    pub target_branch: String,
    pub source_branch: String,
    pub strategy: FloorMergeStrategy,
    pub removed_floor: bool,
    pub conflicting_files: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorOpenPrRequest {
    pub project_root: String,
    pub floor_workdir: String,
    pub branch: String,
    pub base_branch: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub push_branch: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloorOpenPrResult {
    pub url: String,
    pub branch: String,
    pub base_branch: String,
    pub pushed: bool,
}

/// Truncates a string to at most `max_bytes` strictly on a UTF-8 char boundary.
pub(crate) fn truncate_utf8(input: &str, max_bytes: usize) -> (&str, bool) {
    if input.len() <= max_bytes {
        return (input, false);
    }

    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    (&input[..end], true)
}

fn resolve_existing_floor_dir(
    git: &dyn GitRunner,
    project_root: &Path,
    canonical_root: &Path,
    raw_workdir: &str,
) -> Result<(PathBuf, PathBuf), FloorError> {
    if raw_workdir.trim().is_empty() || raw_workdir.contains('\0') {
        return Err(FloorError::InvalidPath(
            "floorWorkdir vazio ou contendo byte nulo".to_string(),
        ));
    }

    let candidate = Path::new(raw_workdir);
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(FloorError::InvalidPath(format!(
            "path traversal não permitido em floorWorkdir: {raw_workdir}"
        )));
    }

    let is_absolute = candidate.is_absolute();
    let resolved = if is_absolute {
        candidate.to_path_buf()
    } else {
        if raw_workdir.starts_with('-') {
            return Err(FloorError::InvalidPath(format!(
                "caminho relativo inválido: {raw_workdir}"
            )));
        }
        if raw_workdir == "." {
            project_root.to_path_buf()
        } else {
            project_root.join(candidate)
        }
    };

    let meta = fs::metadata(&resolved).map_err(|err| {
        FloorError::InvalidPath(format!("não foi possível acessar floorWorkdir '{raw_workdir}': {err}"))
    })?;
    if !meta.is_dir() {
        return Err(FloorError::InvalidPath(format!(
            "floorWorkdir não é um diretório: {raw_workdir}"
        )));
    }

    let canonical_target = fs::canonicalize(&resolved).map_err(|err| {
        FloorError::Io(format!(
            "falha ao resolver floorWorkdir '{raw_workdir}': {err}"
        ))
    })?;

    if !canonical_target.starts_with(canonical_root) {
        // For relative paths, leaving projectRoot indicates a symlink/junction escape.
        if !is_absolute {
            return Err(FloorError::InvalidPath(format!(
                "floorWorkdir aponta para fora de projectRoot: {raw_workdir}"
            )));
        }

        // For absolute paths, only allow directories registered as Git worktrees of this repo.
        let list_out = git.run(project_root, &["worktree", "list", "--porcelain"])?;
        if list_out.status_code != Some(0) {
            return Err(FloorError::InvalidPath(format!(
                "floorWorkdir está fora de projectRoot e não foi possível validar worktrees: {raw_workdir}"
            )));
        }
        let is_registered = parse_worktree_list_porcelain(&list_out.stdout)
            .into_iter()
            .any(|wt| canonical_or_normalized(Path::new(&wt.path)) == canonical_target);
        if !is_registered {
            return Err(FloorError::InvalidPath(format!(
                "floorWorkdir está fora de projectRoot e não é uma worktree registrada: {raw_workdir}"
            )));
        }
    }

    Ok((resolved, canonical_target))
}

fn validate_pr_title(title: &str) -> Result<String, FloorError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(FloorError::InvalidRef(
            "título do PR não pode ser vazio".to_string(),
        ));
    }
    if trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n') {
        return Err(FloorError::InvalidRef(
            "título do PR não pode conter quebras de linha ou byte nulo".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_pr_body(body: &str) -> Result<String, FloorError> {
    if body.contains('\0') {
        return Err(FloorError::InvalidRef(
            "descrição do PR não pode conter byte nulo".to_string(),
        ));
    }
    Ok(body.to_string())
}

fn validate_commit_message(message: Option<&str>, fallback: &str) -> Result<String, FloorError> {
    match message {
        Some(raw) => {
            if raw.contains('\0') {
                return Err(FloorError::InvalidRef(
                    "mensagem de commit não pode conter byte nulo".to_string(),
                ));
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Ok(fallback.to_string())
            } else {
                Ok(trimmed.to_string())
            }
        }
        None => Ok(fallback.to_string()),
    }
}

fn parse_porcelain_status_files_filtered(
    stdout: &str,
    ignore_untracked_worktree_dirs: bool,
) -> Vec<String> {
    let mut files = Vec::new();
    for raw_line in stdout.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.len() < 4 {
            continue;
        }
        let status_code = &line[..2];
        let path_part = &line[3..];
        let trimmed = path_part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let entry = if let Some((_, new_path)) = trimmed.split_once(" -> ") {
            new_path.trim()
        } else {
            trimmed
        };
        if ignore_untracked_worktree_dirs && status_code == "??" {
            let normalized = entry.replace('\\', "/");
            if normalized == ".worktrees"
                || normalized == ".worktrees/"
                || normalized.starts_with(".worktrees/")
            {
                continue;
            }
        }
        files.push(entry.to_string());
    }
    files
}

fn parse_porcelain_status_files(stdout: &str) -> Vec<String> {
    parse_porcelain_status_files_filtered(stdout, false)
}

fn parse_rev_list_counts(stdout: &str) -> (u64, u64) {
    let mut parts = stdout.split_whitespace();
    let behind = parts
        .next()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let ahead = parts
        .next()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    (behind, ahead)
}

fn normalize_diff_status(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with('R') {
        "R".to_string()
    } else if trimmed.starts_with('C') {
        "C".to_string()
    } else {
        trimmed.to_string()
    }
}

fn normalize_numstat_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(open) = trimmed.find('{') {
        if let Some(close_rel) = trimmed[open + 1..].find('}') {
            let close = open + 1 + close_rel;
            let inside = &trimmed[open + 1..close];
            if let Some((_, new_part)) = inside.split_once(" => ") {
                let mut out = String::new();
                out.push_str(&trimmed[..open]);
                out.push_str(new_part.trim());
                out.push_str(&trimmed[close + 1..]);
                return out.replace("//", "/");
            }
        }
    }
    if let Some((_, new_path)) = trimmed.split_once(" => ") {
        return new_path.trim().to_string();
    }
    trimmed.to_string()
}

fn parse_diff_files(name_status_out: &str, numstat_out: &str) -> Vec<FloorDiffFile> {
    let mut stats: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    for raw_line in numstat_out.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 3 {
            continue;
        }
        let additions = cols[0].parse::<u64>().unwrap_or(0);
        let deletions = cols[1].parse::<u64>().unwrap_or(0);
        let path = normalize_numstat_path(cols.last().copied().unwrap_or_default());
        if !path.is_empty() {
            stats.insert(path, (additions, deletions));
        }
    }

    let mut files = Vec::new();
    for raw_line in name_status_out.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 2 {
            continue;
        }
        let status = normalize_diff_status(cols[0]);
        let path = cols.last().copied().unwrap_or_default().to_string();
        if path.is_empty() {
            continue;
        }
        let (additions, deletions) = stats.get(&path).copied().unwrap_or((0, 0));
        files.push(FloorDiffFile {
            path,
            status,
            additions,
            deletions,
        });
    }

    files
}

fn get_current_branch(git: &dyn GitRunner, cwd: &Path) -> Result<String, FloorError> {
    let args = ["rev-parse", "--abbrev-ref", "HEAD"];
    let out = git.run(cwd, &args)?;
    if out.status_code != Some(0) {
        return Err(format_git_failure(&args, &out.stderr, &out.stdout, out.status_code));
    }
    let branch = out.stdout.trim();
    if branch.is_empty() || branch == "HEAD" {
        return Err(FloorError::InvalidRef(
            "o Floor está em HEAD detached; crie ou selecione uma branch antes do landing"
                .to_string(),
        ));
    }
    Ok(branch.to_string())
}

fn ref_exists(git: &dyn GitRunner, cwd: &Path, git_ref: &str) -> bool {
    let rev = format!("{git_ref}^{{commit}}");
    matches!(
        git.run(cwd, &["rev-parse", "--verify", "--quiet", &rev]),
        Ok(out) if out.status_code == Some(0)
    )
}

fn detect_base_ref(
    git: &dyn GitRunner,
    project_root: &Path,
    floor_dir: &Path,
    current_branch: &str,
    requested: Option<&str>,
) -> Result<String, FloorError> {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let validated = validate_git_ref(trimmed, "baseRef")?;
            if !ref_exists(git, floor_dir, &validated) {
                return Err(FloorError::InvalidRef(format!(
                    "branch/ref base não encontrada: '{validated}'"
                )));
            }
            return Ok(validated);
        }
    }

    if let Ok(list_out) = git.run(project_root, &["worktree", "list", "--porcelain"]) {
        if list_out.status_code == Some(0) {
            if let Some(main_branch) = parse_worktree_list_porcelain(&list_out.stdout)
                .into_iter()
                .find(|wt| wt.is_main)
                .and_then(|wt| wt.branch)
            {
                if ref_exists(git, floor_dir, &main_branch) && main_branch != current_branch {
                    return Ok(main_branch);
                }
            }
        }
    }

    for candidate in ["main", "master"] {
        if ref_exists(git, floor_dir, candidate) {
            return Ok(candidate.to_string());
        }
    }

    if let Ok(list_out) = git.run(project_root, &["worktree", "list", "--porcelain"]) {
        if list_out.status_code == Some(0) {
            if let Some(main_branch) = parse_worktree_list_porcelain(&list_out.stdout)
                .into_iter()
                .find(|wt| wt.is_main)
                .and_then(|wt| wt.branch)
            {
                if ref_exists(git, floor_dir, &main_branch) {
                    return Ok(main_branch);
                }
            }
        }
    }

    Err(FloorError::InvalidRef(
        "não foi possível detectar a branch base (tente informar baseRef explicitamente)"
            .to_string(),
    ))
}

fn get_uncommitted_files(git: &dyn GitRunner, cwd: &Path) -> Result<Vec<String>, FloorError> {
    let args = ["status", "--porcelain"];
    let out = git.run(cwd, &args)?;
    if out.status_code != Some(0) {
        return Err(format_git_failure(&args, &out.stderr, &out.stdout, out.status_code));
    }
    Ok(parse_porcelain_status_files(&out.stdout))
}

fn get_ground_floor_uncommitted_files(
    git: &dyn GitRunner,
    cwd: &Path,
) -> Result<Vec<String>, FloorError> {
    let args = ["status", "--porcelain"];
    let out = git.run(cwd, &args)?;
    if out.status_code != Some(0) {
        return Err(format_git_failure(&args, &out.stderr, &out.stdout, out.status_code));
    }
    // Untracked `.worktrees/` holds maestrinho Floor worktrees when not listed in `.gitignore`.
    Ok(parse_porcelain_status_files_filtered(&out.stdout, true))
}

fn get_conflicting_files(git: &dyn GitRunner, cwd: &Path) -> Vec<String> {
    match git.run(cwd, &["diff", "--name-only", "--diff-filter=U"]) {
        Ok(out) if out.status_code == Some(0) => out
            .stdout
            .lines()
            .map(|line| line.trim_end_matches('\r').trim())
            .filter(|line| !line.is_empty())
            .map(ToOwned::to_owned)
            .collect(),
        _ => Vec::new(),
    }
}

fn resolve_git_path(git: &dyn GitRunner, cwd: &Path, marker: &str) -> Option<PathBuf> {
    let out = match git.run(cwd, &["rev-parse", "--git-path", marker]) {
        Ok(o) if o.status_code == Some(0) => o,
        _ => return None,
    };
    let raw = out.stdout.trim();
    if raw.is_empty() {
        return None;
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        Some(path.to_path_buf())
    } else {
        Some(cwd.join(path))
    }
}

fn has_git_marker(git: &dyn GitRunner, cwd: &Path, marker: &str) -> bool {
    resolve_git_path(git, cwd, marker).is_some_and(|path| path.exists())
}

fn remove_git_marker(git: &dyn GitRunner, cwd: &Path, marker: &str) {
    if let Some(path) = resolve_git_path(git, cwd, marker) {
        if path.exists() {
            let _ = fs::remove_file(path);
        }
    }
}

fn abort_merge(git: &dyn GitRunner, cwd: &Path) {
    if has_git_marker(git, cwd, "MERGE_HEAD") {
        let _ = git.run(cwd, &["merge", "--abort"]);
    } else {
        // `git merge --squash` does not create MERGE_HEAD; reset --merge restores cleanly.
        let _ = git.run(cwd, &["reset", "--merge"]);
    }
    // `git merge --squash` also writes `.git/SQUASH_MSG` which reset/abort may leave behind.
    remove_git_marker(git, cwd, "SQUASH_MSG");
}

fn abort_rebase(git: &dyn GitRunner, cwd: &Path) {
    if has_git_marker(git, cwd, "rebase-merge") || has_git_marker(git, cwd, "rebase-apply") {
        let _ = git.run(cwd, &["rebase", "--abort"]);
    }
}

pub(crate) fn floor_diff_with_limit(
    git: &dyn GitRunner,
    request: &FloorDiffRequest,
    max_patch_bytes: usize,
) -> Result<FloorDiffSummary, FloorError> {
    let (root, canonical_root) = validate_project_root(&request.project_root)?;
    let (floor_dir, _) =
        resolve_existing_floor_dir(git, &root, &canonical_root, &request.floor_workdir)?;

    let branch = get_current_branch(git, &floor_dir)?;
    let base_ref = detect_base_ref(
        git,
        &root,
        &floor_dir,
        &branch,
        request.base_ref.as_deref(),
    )?;

    let uncommitted_files = get_uncommitted_files(git, &floor_dir)?;
    let has_uncommitted_changes = !uncommitted_files.is_empty();

    let range = format!("{base_ref}...HEAD");

    let rev_args = ["rev-list", "--left-right", "--count", &range];
    let rev_out = git.run(&floor_dir, &rev_args)?;
    if rev_out.status_code != Some(0) {
        return Err(format_git_failure(
            &rev_args,
            &rev_out.stderr,
            &rev_out.stdout,
            rev_out.status_code,
        ));
    }
    let (behind_count, ahead_count) = parse_rev_list_counts(&rev_out.stdout);

    let name_status_args = ["diff", "--name-status", &range];
    let name_status_out = git.run(&floor_dir, &name_status_args)?;
    if name_status_out.status_code != Some(0) {
        return Err(format_git_failure(
            &name_status_args,
            &name_status_out.stderr,
            &name_status_out.stdout,
            name_status_out.status_code,
        ));
    }

    let numstat_args = ["diff", "--numstat", &range];
    let numstat_out = git.run(&floor_dir, &numstat_args)?;
    if numstat_out.status_code != Some(0) {
        return Err(format_git_failure(
            &numstat_args,
            &numstat_out.stderr,
            &numstat_out.stdout,
            numstat_out.status_code,
        ));
    }

    let files = parse_diff_files(&name_status_out.stdout, &numstat_out.stdout);

    let diff_args = ["diff", &range];
    let diff_out = git.run(&floor_dir, &diff_args)?;
    if diff_out.status_code != Some(0) {
        return Err(format_git_failure(
            &diff_args,
            &diff_out.stderr,
            &diff_out.stdout,
            diff_out.status_code,
        ));
    }

    let (truncated_patch, truncated) = truncate_utf8(&diff_out.stdout, max_patch_bytes);

    Ok(FloorDiffSummary {
        branch,
        base_ref,
        ahead_count,
        behind_count,
        has_uncommitted_changes,
        uncommitted_files,
        files,
        patch: truncated_patch.to_string(),
        truncated,
    })
}

pub(crate) fn floor_diff(
    git: &dyn GitRunner,
    request: &FloorDiffRequest,
) -> Result<FloorDiffSummary, FloorError> {
    floor_diff_with_limit(git, request, MAX_PATCH_BYTES)
}

fn ensure_clean_worktree(
    git: &dyn GitRunner,
    cwd: &Path,
    label: &str,
    ignore_untracked_worktrees: bool,
) -> Result<(), FloorError> {
    let dirty = if ignore_untracked_worktrees {
        get_ground_floor_uncommitted_files(git, cwd)?
    } else {
        get_uncommitted_files(git, cwd)?
    };
    if !dirty.is_empty() {
        let preview = dirty.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
        let suffix = if dirty.len() > 5 {
            format!(" (+{} arquivo(s))", dirty.len() - 5)
        } else {
            String::new()
        };
        return Err(FloorError::DirtyWorktree(format!(
            "{label} possui alterações não commitadas ({preview}{suffix}). Faça commit ou stash antes do merge."
        )));
    }
    Ok(())
}

fn checkout_target_branch(
    git: &dyn GitRunner,
    root: &Path,
    target_branch: &str,
) -> Result<(), FloorError> {
    let current = get_current_branch(git, root).ok();
    if current.as_deref() == Some(target_branch) {
        return Ok(());
    }

    let args = ["checkout", target_branch];
    let out = git.run(root, &args)?;
    if out.status_code != Some(0) {
        let detail = if !out.stderr.trim().is_empty() {
            out.stderr.trim()
        } else {
            out.stdout.trim()
        };
        return Err(FloorError::GitFailed(format!(
            "não foi possível alternar o Ground Floor para '{target_branch}': {detail}"
        )));
    }
    Ok(())
}

fn build_conflict_result(
    source_branch: &str,
    target_branch: &str,
    strategy: FloorMergeStrategy,
    conflicting_files: Vec<String>,
) -> FloorMergeResult {
    let count = conflicting_files.len();
    let message = format!(
        "Conflito ao executar {} de '{}' em '{}' ({count} arquivo(s)). A operação foi abortada de forma limpa.",
        strategy.as_label(),
        source_branch,
        target_branch
    );
    FloorMergeResult {
        merged: false,
        target_branch: target_branch.to_string(),
        source_branch: source_branch.to_string(),
        strategy,
        removed_floor: false,
        conflicting_files,
        message,
    }
}

pub(crate) fn floor_merge(
    manager: &FloorManager,
    git: &dyn GitRunner,
    request: &FloorMergeRequest,
) -> Result<FloorMergeResult, FloorError> {
    let (root, canonical_root) = validate_project_root(&request.project_root)?;
    if request.floor_id.trim().is_empty() || request.floor_id.contains('\0') {
        return Err(FloorError::InvalidFloorId(
            "floorId vazio ou contendo byte nulo".to_string(),
        ));
    }
    if request.floor_id == GROUND_FLOOR_ID {
        return Err(FloorError::CannotRemoveMainWorktree(
            "não é permitido fazer merge usando o Ground Floor como origem".to_string(),
        ));
    }

    let source_branch = validate_git_ref(&request.source_branch, "sourceBranch")?;
    let target_branch = validate_git_ref(&request.target_branch, "targetBranch")?;
    if source_branch == target_branch {
        return Err(FloorError::InvalidRef(
            "branch de origem e destino não podem ser iguais".to_string(),
        ));
    }

    let (floor_dir, canonical_floor) =
        resolve_existing_floor_dir(git, &root, &canonical_root, &request.floor_workdir)?;
    if canonical_floor == canonical_root {
        return Err(FloorError::CannotRemoveMainWorktree(
            "não é permitido usar a worktree principal (Ground Floor) como origem do merge"
                .to_string(),
        ));
    }

    let existing_worktrees = manager.list(&request.project_root)?;
    if let Some(main_wt) = existing_worktrees.iter().find(|wt| wt.is_main) {
        if canonical_or_normalized(Path::new(&main_wt.path)) == canonical_floor {
            return Err(FloorError::CannotRemoveMainWorktree(
                "não é permitido usar a worktree principal (Ground Floor) como origem do merge"
                    .to_string(),
            ));
        }
    }

    // Validate commit message before switching branches or mutating any worktree.
    let validated_commit_message = match request.strategy {
        FloorMergeStrategy::Merge => {
            let fallback_msg = format!("Merge branch '{source_branch}' into '{target_branch}'");
            Some(validate_commit_message(
                request.commit_message.as_deref(),
                &fallback_msg,
            )?)
        }
        FloorMergeStrategy::Squash => {
            let fallback_msg = format!("Squash merge '{source_branch}' into '{target_branch}'");
            Some(validate_commit_message(
                request.commit_message.as_deref(),
                &fallback_msg,
            )?)
        }
        FloorMergeStrategy::Rebase => None,
    };

    // Ensure the Floor worktree actually has `source_branch` checked out before merging/rebasing.
    let floor_checked_out = get_current_branch(git, &floor_dir)?;
    if floor_checked_out != source_branch {
        return Err(FloorError::InvalidRef(format!(
            "o Floor está em '{floor_checked_out}', mas sourceBranch informada é '{source_branch}'"
        )));
    }

    // Verify both worktrees are clean before modifying refs.
    ensure_clean_worktree(
        git,
        &floor_dir,
        &format!("O Floor '{source_branch}'"),
        false,
    )?;
    ensure_clean_worktree(git, &root, "O Ground Floor", true)?;

    if !ref_exists(git, &root, &source_branch) {
        return Err(FloorError::InvalidRef(format!(
            "branch de origem não encontrada: '{source_branch}'"
        )));
    }
    if !ref_exists(git, &root, &target_branch) {
        return Err(FloorError::InvalidRef(format!(
            "branch de destino não encontrada: '{target_branch}'"
        )));
    }

    checkout_target_branch(git, &root, &target_branch)?;

    let merge_outcome_message = match request.strategy {
        FloorMergeStrategy::Merge => {
            let commit_msg = validated_commit_message.as_deref().unwrap_or_default();
            let args = ["merge", "--no-ff", "-m", commit_msg, &source_branch];
            let out = git.run(&root, &args)?;
            if out.status_code != Some(0) {
                let conflicts = get_conflicting_files(git, &root);
                abort_merge(git, &root);
                if !conflicts.is_empty() {
                    return Ok(build_conflict_result(
                        &source_branch,
                        &target_branch,
                        request.strategy,
                        conflicts,
                    ));
                }
                return Err(format_git_failure(
                    &args,
                    &out.stderr,
                    &out.stdout,
                    out.status_code,
                ));
            }
            format!("Merge (--no-ff) de '{source_branch}' em '{target_branch}' concluído com sucesso.")
        }
        FloorMergeStrategy::Squash => {
            let merge_args = ["merge", "--squash", &source_branch];
            let out = git.run(&root, &merge_args)?;
            if out.status_code != Some(0) {
                let conflicts = get_conflicting_files(git, &root);
                abort_merge(git, &root);
                if !conflicts.is_empty() {
                    return Ok(build_conflict_result(
                        &source_branch,
                        &target_branch,
                        request.strategy,
                        conflicts,
                    ));
                }
                return Err(format_git_failure(
                    &merge_args,
                    &out.stderr,
                    &out.stdout,
                    out.status_code,
                ));
            }

            let staged_check_args = ["diff", "--cached", "--quiet"];
            let staged_check = match git.run(&root, &staged_check_args) {
                Ok(o) => o,
                Err(err) => {
                    abort_merge(git, &root);
                    return Err(err);
                }
            };
            if staged_check.status_code == Some(0) {
                remove_git_marker(git, &root, "SQUASH_MSG");
                format!(
                    "Nenhuma alteração nova para aplicar de '{source_branch}' em '{target_branch}'."
                )
            } else if staged_check.status_code == Some(1) {
                let commit_msg = validated_commit_message.as_deref().unwrap_or_default();
                let commit_args = ["commit", "-m", commit_msg];
                let commit_out = match git.run(&root, &commit_args) {
                    Ok(o) => o,
                    Err(err) => {
                        abort_merge(git, &root);
                        return Err(err);
                    }
                };
                if commit_out.status_code != Some(0) {
                    abort_merge(git, &root);
                    return Err(format_git_failure(
                        &commit_args,
                        &commit_out.stderr,
                        &commit_out.stdout,
                        commit_out.status_code,
                    ));
                }
                format!(
                    "Squash merge de '{source_branch}' em '{target_branch}' concluído com sucesso."
                )
            } else {
                abort_merge(git, &root);
                return Err(format_git_failure(
                    &staged_check_args,
                    &staged_check.stderr,
                    &staged_check.stdout,
                    staged_check.status_code,
                ));
            }
        }
        FloorMergeStrategy::Rebase => {
            let rebase_args = ["rebase", &target_branch];
            let rebase_out = git.run(&floor_dir, &rebase_args)?;
            if rebase_out.status_code != Some(0) {
                let conflicts = get_conflicting_files(git, &floor_dir);
                abort_rebase(git, &floor_dir);
                if !conflicts.is_empty() {
                    return Ok(build_conflict_result(
                        &source_branch,
                        &target_branch,
                        request.strategy,
                        conflicts,
                    ));
                }
                return Err(format_git_failure(
                    &rebase_args,
                    &rebase_out.stderr,
                    &rebase_out.stdout,
                    rebase_out.status_code,
                ));
            }

            let ff_args = ["merge", "--ff-only", &source_branch];
            let ff_out = git.run(&root, &ff_args)?;
            if ff_out.status_code != Some(0) {
                let conflicts = get_conflicting_files(git, &root);
                if !conflicts.is_empty() {
                    abort_merge(git, &root);
                    return Ok(build_conflict_result(
                        &source_branch,
                        &target_branch,
                        request.strategy,
                        conflicts,
                    ));
                }
                return Err(format_git_failure(
                    &ff_args,
                    &ff_out.stderr,
                    &ff_out.stdout,
                    ff_out.status_code,
                ));
            }
            format!(
                "Rebase de '{source_branch}' e fast-forward em '{target_branch}' concluído com sucesso."
            )
        }
    };

    if request.remove_floor_after {
        match manager.remove(&FloorRemoveRequest {
            project_root: request.project_root.clone(),
            floor_id: request.floor_id.clone(),
            worktree_path: request.floor_workdir.clone(),
            force: false,
        }) {
            Ok(_) => {
                return Ok(FloorMergeResult {
                    merged: true,
                    target_branch,
                    source_branch,
                    strategy: request.strategy,
                    removed_floor: true,
                    conflicting_files: Vec::new(),
                    message: format!("{merge_outcome_message} Floor removido com segurança."),
                });
            }
            Err(err) => {
                return Ok(FloorMergeResult {
                    merged: true,
                    target_branch,
                    source_branch,
                    strategy: request.strategy,
                    removed_floor: false,
                    conflicting_files: Vec::new(),
                    message: format!(
                        "{merge_outcome_message} Porém não foi possível remover o Floor automaticamente: {err}"
                    ),
                });
            }
        }
    }

    Ok(FloorMergeResult {
        merged: true,
        target_branch,
        source_branch,
        strategy: request.strategy,
        removed_floor: false,
        conflicting_files: Vec::new(),
        message: merge_outcome_message,
    })
}

fn is_gh_auth_error(combined_lower: &str) -> bool {
    combined_lower.contains("not logged into")
        || combined_lower.contains("gh auth login")
        || combined_lower.contains("authentication failed")
        || combined_lower.contains("auth token")
        || combined_lower.contains("http 401")
        || combined_lower.contains("bad credentials")
}

fn extract_pr_url(stdout: &str, stderr: &str) -> Option<String> {
    for line in stdout.lines().chain(stderr.lines()) {
        let trimmed = line.trim();
        if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub(crate) fn floor_open_pr(
    git: &dyn GitRunner,
    pr: &dyn PrRunner,
    request: &FloorOpenPrRequest,
) -> Result<FloorOpenPrResult, FloorError> {
    let (root, canonical_root) = validate_project_root(&request.project_root)?;
    let (floor_dir, _) =
        resolve_existing_floor_dir(git, &root, &canonical_root, &request.floor_workdir)?;

    let branch = validate_git_ref(&request.branch, "branch")?;
    let base_branch = validate_git_ref(&request.base_branch, "baseBranch")?;
    let title = validate_pr_title(&request.title)?;
    let body = validate_pr_body(&request.body)?;

    if request.push_branch {
        let push_args = ["push", "-u", "origin", "--", &branch];
        let push_out = git.run(&floor_dir, &push_args)?;
        if push_out.status_code != Some(0) {
            return Err(format_git_failure(
                &push_args,
                &push_out.stderr,
                &push_out.stdout,
                push_out.status_code,
            ));
        }
    }

    // Bind flag values with `=` so leading `-`/`--` in title or body cannot be parsed as flags.
    let base_arg = format!("--base={base_branch}");
    let head_arg = format!("--head={branch}");
    let title_arg = format!("--title={title}");
    let body_arg = format!("--body={body}");
    let mut args: Vec<&str> = vec![
        "pr",
        "create",
        &base_arg,
        &head_arg,
        &title_arg,
        &body_arg,
    ];
    if request.draft {
        args.push("--draft");
    }

    let pr_out = pr.run(&floor_dir, &args)?;
    if pr_out.status_code != Some(0) {
        let combined = format!("{}\n{}", pr_out.stderr, pr_out.stdout);
        let lower = combined.to_lowercase();
        if is_gh_auth_error(&lower) {
            return Err(FloorError::PrCliUnavailable(
                "GitHub CLI (gh) não está autenticado. Execute 'gh auth login' no terminal e tente novamente."
                    .to_string(),
            ));
        }
        let detail = if !pr_out.stderr.trim().is_empty() {
            pr_out.stderr.trim()
        } else if !pr_out.stdout.trim().is_empty() {
            pr_out.stdout.trim()
        } else {
            "sem detalhes"
        };
        return Err(FloorError::GitFailed(format!(
            "gh pr create falhou (exit {:?}): {detail}",
            pr_out.status_code
        )));
    }

    let Some(url) = extract_pr_url(&pr_out.stdout, &pr_out.stderr) else {
        return Err(FloorError::GitFailed(
            "gh pr create concluiu sem retornar uma URL http(s) válida para o Pull Request"
                .to_string(),
        ));
    };

    Ok(FloorOpenPrResult {
        url,
        branch,
        base_branch,
        pushed: request.push_branch,
    })
}

#[cfg(test)]
mod tests {
    use std::process::Command;
    use std::sync::{Arc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::floors::{FloorCreateRequest, FloorResourceCleanup, GitOutput, SystemGitRunner};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "maestrinho-landing-{label}-{}-{nanos}",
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

    struct FakePrRunner {
        calls: Mutex<Vec<Vec<String>>>,
        response: Mutex<Result<GitOutput, FloorError>>,
    }

    impl FakePrRunner {
        fn with_ok(stdout: &str) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                response: Mutex::new(Ok(GitOutput {
                    status_code: Some(0),
                    stdout: stdout.to_string(),
                    stderr: String::new(),
                })),
            }
        }

        fn with_err(err: FloorError) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                response: Mutex::new(Err(err)),
            }
        }

        fn with_exit(code: i32, stderr: &str) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                response: Mutex::new(Ok(GitOutput {
                    status_code: Some(code),
                    stdout: String::new(),
                    stderr: stderr.to_string(),
                })),
            }
        }

        fn calls(&self) -> Vec<Vec<String>> {
            self.calls.lock().unwrap_or_else(|p| p.into_inner()).clone()
        }
    }

    impl PrRunner for FakePrRunner {
        fn run(&self, _cwd: &Path, args: &[&str]) -> Result<GitOutput, FloorError> {
            self.calls
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(args.iter().map(|s| s.to_string()).collect());
            self.response
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        }
    }

    fn run_git(dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo(dir: &Path) {
        run_git(dir, &["init", "-b", "main"]);
        run_git(dir, &["config", "user.email", "test@maestrinho.dev"]);
        run_git(dir, &["config", "user.name", "Maestrinho Test"]);
        fs::write(dir.join("README.md"), "# Projeto Café\nlinha 1\n").expect("write README");
        run_git(dir, &["add", "README.md"]);
        run_git(dir, &["commit", "-m", "initial commit"]);
    }

    fn create_test_manager(pr: Arc<dyn PrRunner>) -> (FloorManager, Arc<RecordingCleanup>) {
        let cleanup = Arc::new(RecordingCleanup::new());
        let manager = FloorManager::with_pr_runner(
            Arc::new(SystemGitRunner::default()),
            cleanup.clone(),
            pr,
        );
        (manager, cleanup)
    }

    #[test]
    fn truncate_utf8_cuts_safely_on_multibyte_boundaries() {
        let text = "aé🚀z"; // 1 + 2 + 4 + 1 = 8 bytes
        let (cut, truncated) = truncate_utf8(text, 5);
        assert!(truncated);
        assert_eq!(cut, "aé");
        let (full, not_truncated) = truncate_utf8(text, 8);
        assert!(!not_truncated);
        assert_eq!(full, text);
    }

    #[test]
    fn diff_reports_files_ahead_behind_dirty_status_and_utf8_truncation() {
        let repo = TempDirGuard::new("Área Café diff");
        init_repo(repo.path());
        let root_str = repo.path().to_string_lossy().into_owned();
        let (manager, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

        let wt_rel = ".worktrees/feature ação";
        let created = manager
            .create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/acao-diff".to_string(),
                path: wt_rel.to_string(),
                base_ref: Some("main".to_string()),
                copy_env: false,
            })
            .expect("create worktree");
        let wt_path = PathBuf::from(&created.worktree.path);

        // Advance main by 1 commit (so feature is behind by 1).
        fs::write(repo.path().join("main_only.txt"), "main\n").expect("write main_only");
        run_git(repo.path(), &["add", "main_only.txt"]);
        run_git(repo.path(), &["commit", "-m", "main advance"]);

        // Add & modify files in worktree.
        fs::write(wt_path.join("novo_ação.txt"), "conteúdo café 🚀\n").expect("write novo");
        fs::write(
            wt_path.join("README.md"),
            "# Projeto Café\nlinha 1 alterada\n",
        )
        .expect("modify README");
        run_git(&wt_path, &["add", "."]);
        run_git(&wt_path, &["commit", "-m", "feature commit"]);

        // Add uncommitted file.
        fs::write(wt_path.join("rascunho.txt"), "dirty\n").expect("write dirty");

        let summary = manager
            .diff(&FloorDiffRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                base_ref: None,
            })
            .expect("diff summary");

        assert_eq!(summary.branch, "feat/acao-diff");
        assert_eq!(summary.base_ref, "main");
        assert_eq!(summary.ahead_count, 1);
        assert_eq!(summary.behind_count, 1);
        assert!(summary.has_uncommitted_changes);
        assert_eq!(summary.uncommitted_files, vec!["rascunho.txt"]);
        assert_eq!(summary.files.len(), 2);
        let added = summary
            .files
            .iter()
            .find(|f| f.path == "novo_ação.txt")
            .expect("added file");
        assert_eq!(added.status, "A");
        assert_eq!(added.additions, 1);
        assert_eq!(added.deletions, 0);
        let modified = summary
            .files
            .iter()
            .find(|f| f.path == "README.md")
            .expect("modified file");
        assert_eq!(modified.status, "M");
        assert_eq!(modified.additions, 1);
        assert_eq!(modified.deletions, 1);
        assert!(!summary.truncated);
        assert!(summary.patch.contains("conteúdo café"));

        // Verify UTF-8 safe truncation using a small limit.
        let truncated = floor_diff_with_limit(
            &SystemGitRunner::default(),
            &FloorDiffRequest {
                project_root: root_str,
                floor_workdir: wt_rel.to_string(),
                base_ref: Some("main".to_string()),
            },
            35,
        )
        .expect("truncated diff");
        assert!(truncated.truncated);
        assert!(truncated.patch.len() <= 35);
    }

    #[test]
    fn merge_supports_no_ff_squash_and_rebase_fast_forward() {
        // 1) --no-ff with remove_floor_after = true
        {
            let repo = TempDirGuard::new("merge-noff Café");
            init_repo(repo.path());
            let root_str = repo.path().to_string_lossy().into_owned();
            let (manager, cleanup) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

            let wt_rel = ".worktrees/feat-noff";
            let created = manager
                .create(&FloorCreateRequest {
                    project_root: root_str.clone(),
                    branch: "feat/noff".to_string(),
                    path: wt_rel.to_string(),
                    base_ref: Some("main".to_string()),
                    copy_env: false,
                })
                .expect("create");
            let wt_path = PathBuf::from(&created.worktree.path);
            fs::write(wt_path.join("noff.txt"), "ok\n").expect("write");
            run_git(&wt_path, &["add", "noff.txt"]);
            run_git(&wt_path, &["commit", "-m", "add noff"]);

            let result = manager
                .merge(&FloorMergeRequest {
                    project_root: root_str,
                    floor_id: "floor-noff".to_string(),
                    floor_workdir: wt_rel.to_string(),
                    source_branch: "feat/noff".to_string(),
                    target_branch: "main".to_string(),
                    strategy: FloorMergeStrategy::Merge,
                    commit_message: Some("Merge custom msg".to_string()),
                    remove_floor_after: true,
                })
                .expect("merge no-ff");

            assert!(result.merged);
            assert!(result.removed_floor);
            assert!(result.conflicting_files.is_empty());
            assert!(repo.path().join("noff.txt").exists());
            assert_eq!(cleanup.events(), vec!["cleanup:floor-noff"]);
        }

        // 2) --squash
        {
            let repo = TempDirGuard::new("merge-squash");
            init_repo(repo.path());
            let root_str = repo.path().to_string_lossy().into_owned();
            let (manager, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

            let wt_rel = ".worktrees/feat-squash";
            let created = manager
                .create(&FloorCreateRequest {
                    project_root: root_str.clone(),
                    branch: "feat/squash".to_string(),
                    path: wt_rel.to_string(),
                    base_ref: Some("main".to_string()),
                    copy_env: false,
                })
                .expect("create");
            let wt_path = PathBuf::from(&created.worktree.path);
            fs::write(wt_path.join("a.txt"), "a\n").expect("write a");
            run_git(&wt_path, &["add", "a.txt"]);
            run_git(&wt_path, &["commit", "-m", "c1"]);
            fs::write(wt_path.join("b.txt"), "b\n").expect("write b");
            run_git(&wt_path, &["add", "b.txt"]);
            run_git(&wt_path, &["commit", "-m", "c2"]);

            let result = manager
                .merge(&FloorMergeRequest {
                    project_root: root_str,
                    floor_id: "floor-squash".to_string(),
                    floor_workdir: wt_rel.to_string(),
                    source_branch: "feat/squash".to_string(),
                    target_branch: "main".to_string(),
                    strategy: FloorMergeStrategy::Squash,
                    commit_message: Some("feat: squash commit".to_string()),
                    remove_floor_after: false,
                })
                .expect("merge squash");

            assert!(result.merged);
            assert!(!result.removed_floor);
            assert!(repo.path().join("a.txt").exists());
            assert!(repo.path().join("b.txt").exists());
            let log = Command::new("git")
                .args(["log", "-1", "--pretty=%s"])
                .current_dir(repo.path())
                .output()
                .expect("log");
            assert_eq!(
                String::from_utf8_lossy(&log.stdout).trim(),
                "feat: squash commit"
            );
        }

        // 3) rebase + fast-forward
        {
            let repo = TempDirGuard::new("merge-rebase");
            init_repo(repo.path());
            let root_str = repo.path().to_string_lossy().into_owned();
            let (manager, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

            let wt_rel = ".worktrees/feat-rebase";
            let created = manager
                .create(&FloorCreateRequest {
                    project_root: root_str.clone(),
                    branch: "feat/rebase".to_string(),
                    path: wt_rel.to_string(),
                    base_ref: Some("main".to_string()),
                    copy_env: false,
                })
                .expect("create");
            let wt_path = PathBuf::from(&created.worktree.path);

            fs::write(repo.path().join("main2.txt"), "m\n").expect("write main2");
            run_git(repo.path(), &["add", "main2.txt"]);
            run_git(repo.path(), &["commit", "-m", "main2"]);

            fs::write(wt_path.join("rebase.txt"), "r\n").expect("write rebase");
            run_git(&wt_path, &["add", "rebase.txt"]);
            run_git(&wt_path, &["commit", "-m", "rebase commit"]);

            let result = manager
                .merge(&FloorMergeRequest {
                    project_root: root_str,
                    floor_id: "floor-rebase".to_string(),
                    floor_workdir: wt_rel.to_string(),
                    source_branch: "feat/rebase".to_string(),
                    target_branch: "main".to_string(),
                    strategy: FloorMergeStrategy::Rebase,
                    commit_message: None,
                    remove_floor_after: false,
                })
                .expect("merge rebase");

            assert!(result.merged);
            assert!(repo.path().join("main2.txt").exists());
            assert!(repo.path().join("rebase.txt").exists());
        }
    }

    #[test]
    fn merge_conflict_aborts_cleanly_for_all_strategies() {
        for strategy in [
            FloorMergeStrategy::Merge,
            FloorMergeStrategy::Squash,
            FloorMergeStrategy::Rebase,
        ] {
            let repo = TempDirGuard::new("conflict");
            init_repo(repo.path());
            let root_str = repo.path().to_string_lossy().into_owned();
            let (manager, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

            let wt_rel = ".worktrees/feat-conflict";
            let created = manager
                .create(&FloorCreateRequest {
                    project_root: root_str.clone(),
                    branch: "feat/conflict".to_string(),
                    path: wt_rel.to_string(),
                    base_ref: Some("main".to_string()),
                    copy_env: false,
                })
                .expect("create");
            let wt_path = PathBuf::from(&created.worktree.path);

            fs::write(repo.path().join("README.md"), "main version\n").expect("write main");
            run_git(repo.path(), &["add", "README.md"]);
            run_git(repo.path(), &["commit", "-m", "main edit"]);

            fs::write(wt_path.join("README.md"), "floor version\n").expect("write wt");
            run_git(&wt_path, &["add", "README.md"]);
            run_git(&wt_path, &["commit", "-m", "floor edit"]);

            let result = manager
                .merge(&FloorMergeRequest {
                    project_root: root_str,
                    floor_id: "floor-conflict".to_string(),
                    floor_workdir: wt_rel.to_string(),
                    source_branch: "feat/conflict".to_string(),
                    target_branch: "main".to_string(),
                    strategy,
                    commit_message: None,
                    remove_floor_after: true,
                })
                .expect("merge conflict returns structured result");

            assert!(!result.merged, "strategy {:?}", strategy);
            assert!(!result.removed_floor, "strategy {:?}", strategy);
            assert_eq!(result.conflicting_files, vec!["README.md"]);
            assert!(!repo.path().join(".git").join("MERGE_HEAD").exists());
            assert!(!repo.path().join(".git").join("SQUASH_MSG").exists());
            let git_runner = SystemGitRunner::default();
            assert!(!has_git_marker(&git_runner, &wt_path, "rebase-merge"));
            assert!(!has_git_marker(&git_runner, &wt_path, "rebase-apply"));
            assert!(get_ground_floor_uncommitted_files(&git_runner, repo.path())
                .expect("status root")
                .is_empty());
            assert!(get_uncommitted_files(&git_runner, &wt_path)
                .expect("status wt")
                .is_empty());
        }
    }

    struct FailingCommitGitRunner {
        inner: SystemGitRunner,
    }

    impl GitRunner for FailingCommitGitRunner {
        fn run(&self, project_root: &Path, args: &[&str]) -> Result<GitOutput, FloorError> {
            if args.first() == Some(&"commit") {
                return Ok(GitOutput {
                    status_code: Some(1),
                    stdout: String::new(),
                    stderr: "hook de commit falhou".to_string(),
                });
            }
            self.inner.run(project_root, args)
        }
    }

    #[test]
    fn squash_commit_failure_cleans_up_ground_floor_and_removes_squash_msg() {
        let repo = TempDirGuard::new("squash-commit-fail");
        init_repo(repo.path());
        let root_str = repo.path().to_string_lossy().into_owned();
        let (setup_mgr, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

        let wt_rel = ".worktrees/feat-sq-fail";
        let created = setup_mgr
            .create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/sq-fail".to_string(),
                path: wt_rel.to_string(),
                base_ref: Some("main".to_string()),
                copy_env: false,
            })
            .expect("create");
        let wt_path = PathBuf::from(&created.worktree.path);
        fs::write(wt_path.join("novo.txt"), "conteudo\n").expect("write");
        run_git(&wt_path, &["add", "novo.txt"]);
        run_git(&wt_path, &["commit", "-m", "feat"]);

        let failing_runner = Arc::new(FailingCommitGitRunner {
            inner: SystemGitRunner::default(),
        });
        let manager = FloorManager::with_pr_runner(
            failing_runner,
            Arc::new(RecordingCleanup::new()),
            Arc::new(FakePrRunner::with_ok("")),
        );

        let err = manager
            .merge(&FloorMergeRequest {
                project_root: root_str,
                floor_id: "floor-sq-fail".to_string(),
                floor_workdir: wt_rel.to_string(),
                source_branch: "feat/sq-fail".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Squash,
                commit_message: Some("msg válida".to_string()),
                remove_floor_after: false,
            })
            .expect_err("expected commit failure");
        assert!(matches!(err, FloorError::GitFailed(_)));
        assert!(!repo.path().join(".git").join("SQUASH_MSG").exists());
        assert!(!repo.path().join("novo.txt").exists());
        let git_runner = SystemGitRunner::default();
        assert!(get_ground_floor_uncommitted_files(&git_runner, repo.path())
            .expect("status root")
            .is_empty());
    }

    #[test]
    fn merge_validates_commit_message_and_source_branch_before_checkout() {
        let repo = TempDirGuard::new("merge-prechecks");
        init_repo(repo.path());
        run_git(repo.path(), &["checkout", "-b", "other-root"]);
        let root_str = repo.path().to_string_lossy().into_owned();
        let (manager, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

        let wt_rel = ".worktrees/feat-precheck";
        let created = manager
            .create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/precheck".to_string(),
                path: wt_rel.to_string(),
                base_ref: Some("main".to_string()),
                copy_env: false,
            })
            .expect("create");
        let wt_path = PathBuf::from(&created.worktree.path);
        fs::write(wt_path.join("a.txt"), "a\n").expect("write");
        run_git(&wt_path, &["add", "a.txt"]);
        run_git(&wt_path, &["commit", "-m", "commit"]);

        // Invalid commit message with null byte must fail BEFORE switching Ground Floor branch.
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str.clone(),
                floor_id: "floor-precheck".to_string(),
                floor_workdir: wt_rel.to_string(),
                source_branch: "feat/precheck".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Squash,
                commit_message: Some("bad\0msg".to_string()),
                remove_floor_after: false,
            }),
            Err(FloorError::InvalidRef(_))
        ));
        let git_runner = SystemGitRunner::default();
        assert_eq!(
            get_current_branch(&git_runner, repo.path()).expect("root branch"),
            "other-root"
        );

        // Switching floor worktree to another branch must make rebase/merge reject sourceBranch mismatch.
        run_git(&wt_path, &["checkout", "-b", "feat/divergente"]);
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str,
                floor_id: "floor-precheck".to_string(),
                floor_workdir: wt_rel.to_string(),
                source_branch: "feat/precheck".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Rebase,
                commit_message: None,
                remove_floor_after: false,
            }),
            Err(FloorError::InvalidRef(_))
        ));
        assert_eq!(
            get_current_branch(&git_runner, repo.path()).expect("root branch unchanged"),
            "other-root"
        );
    }

    #[test]
    fn parse_diff_files_handles_renames_in_numstat() {
        let name_status = "R100\tsrc/old.ts\tsrc/new.ts\nR085\tsrc/sub/a.ts\tsrc/sub/b.ts\n";
        let numstat = "0\t0\tsrc/old.ts => src/new.ts\n3\t1\tsrc/sub/{a.ts => b.ts}\n";
        let parsed = parse_diff_files(name_status, numstat);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].path, "src/new.ts");
        assert_eq!(parsed[0].status, "R");
        assert_eq!(parsed[0].additions, 0);
        assert_eq!(parsed[1].path, "src/sub/b.ts");
        assert_eq!(parsed[1].additions, 3);
        assert_eq!(parsed[1].deletions, 1);
    }

    #[test]
    fn merge_rejects_dirty_worktree_ground_floor_and_option_injection() {
        let repo = TempDirGuard::new("guards");
        init_repo(repo.path());
        let root_str = repo.path().to_string_lossy().into_owned();
        let (manager, _) = create_test_manager(Arc::new(FakePrRunner::with_ok("")));

        let wt_rel = ".worktrees/feat-guard";
        let created = manager
            .create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/guard".to_string(),
                path: wt_rel.to_string(),
                base_ref: Some("main".to_string()),
                copy_env: false,
            })
            .expect("create");
        let wt_path = PathBuf::from(&created.worktree.path);

        // Ground Floor rejected by id.
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str.clone(),
                floor_id: GROUND_FLOOR_ID.to_string(),
                floor_workdir: ".".to_string(),
                source_branch: "feat/guard".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Merge,
                commit_message: None,
                remove_floor_after: false,
            }),
            Err(FloorError::CannotRemoveMainWorktree(_))
        ));

        // Ground Floor rejected by path even with custom floor_id.
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str.clone(),
                floor_id: "floor-custom".to_string(),
                floor_workdir: ".".to_string(),
                source_branch: "feat/guard".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Merge,
                commit_message: None,
                remove_floor_after: false,
            }),
            Err(FloorError::CannotRemoveMainWorktree(_))
        ));

        // Option injection rejected in refs.
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str.clone(),
                floor_id: "floor-guard".to_string(),
                floor_workdir: wt_rel.to_string(),
                source_branch: "--upload-pack=evil".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Merge,
                commit_message: None,
                remove_floor_after: false,
            }),
            Err(FloorError::InvalidRef(_))
        ));
        assert!(matches!(
            manager.diff(&FloorDiffRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                base_ref: Some("-evil".to_string()),
            }),
            Err(FloorError::InvalidRef(_))
        ));
        assert!(matches!(
            manager.diff(&FloorDiffRequest {
                project_root: root_str.clone(),
                floor_workdir: "../escape".to_string(),
                base_ref: None,
            }),
            Err(FloorError::InvalidPath(_))
        ));

        // Dirty floor worktree rejected.
        fs::write(wt_path.join("uncommitted.txt"), "dirty\n").expect("write dirty");
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str.clone(),
                floor_id: "floor-guard".to_string(),
                floor_workdir: wt_rel.to_string(),
                source_branch: "feat/guard".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Merge,
                commit_message: None,
                remove_floor_after: false,
            }),
            Err(FloorError::DirtyWorktree(_))
        ));

        fs::remove_file(wt_path.join("uncommitted.txt")).expect("clean wt");
        fs::write(repo.path().join("root_dirty.txt"), "dirty\n").expect("dirty root");
        assert!(matches!(
            manager.merge(&FloorMergeRequest {
                project_root: root_str,
                floor_id: "floor-guard".to_string(),
                floor_workdir: wt_rel.to_string(),
                source_branch: "feat/guard".to_string(),
                target_branch: "main".to_string(),
                strategy: FloorMergeStrategy::Merge,
                commit_message: None,
                remove_floor_after: false,
            }),
            Err(FloorError::DirtyWorktree(_))
        ));
    }

    #[test]
    fn open_pr_handles_push_draft_and_gh_unavailable() {
        let repo = TempDirGuard::new("open-pr");
        init_repo(repo.path());
        let bare = TempDirGuard::new("open-pr-remote");
        run_git(bare.path(), &["init", "--bare"]);
        run_git(
            repo.path(),
            &["remote", "add", "origin", &bare.path().to_string_lossy()],
        );

        let root_str = repo.path().to_string_lossy().into_owned();
        let fake_pr = Arc::new(FakePrRunner::with_ok(
            "https://github.com/org/repo/pull/42\n",
        ));
        let (manager, _) = create_test_manager(fake_pr.clone());

        let wt_rel = ".worktrees/feat-pr";
        manager
            .create(&FloorCreateRequest {
                project_root: root_str.clone(),
                branch: "feat/pr-test".to_string(),
                path: wt_rel.to_string(),
                base_ref: Some("main".to_string()),
                copy_env: false,
            })
            .expect("create");

        // With push + draft
        let pr_res = manager
            .open_pr(&FloorOpenPrRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                branch: "feat/pr-test".to_string(),
                base_branch: "main".to_string(),
                title: "feat: novo PR".to_string(),
                body: "Descrição linha 1\nlinha 2".to_string(),
                draft: true,
                push_branch: true,
            })
            .expect("open pr with push");
        assert_eq!(pr_res.url, "https://github.com/org/repo/pull/42");
        assert!(pr_res.pushed);
        let calls = fake_pr.calls();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].contains(&"--draft".to_string()));
        assert!(calls[0].contains(&"--base=main".to_string()));
        assert!(calls[0].contains(&"--head=feat/pr-test".to_string()));
        assert!(calls[0].contains(&"--title=feat: novo PR".to_string()));
        assert!(calls[0].contains(&"--body=Descrição linha 1\nlinha 2".to_string()));

        // Without push + non-draft, and title/body starting with `--` must stay bound via `=`.
        let pr_res_2 = manager
            .open_pr(&FloorOpenPrRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                branch: "feat/pr-test".to_string(),
                base_branch: "main".to_string(),
                title: "--web".to_string(),
                body: "--draft=false".to_string(),
                draft: false,
                push_branch: false,
            })
            .expect("open pr without push");
        assert!(!pr_res_2.pushed);
        let calls = fake_pr.calls();
        assert!(!calls[1].contains(&"--draft".to_string()));
        assert!(calls[1].contains(&"--title=--web".to_string()));
        assert!(calls[1].contains(&"--body=--draft=false".to_string()));

        // stdout without http(s) URL must fail instead of returning arbitrary text.
        let bad_url_pr = Arc::new(FakePrRunner::with_ok("PR criado sem url valida\n"));
        let (mgr_bad_url, _) = create_test_manager(bad_url_pr);
        assert!(matches!(
            mgr_bad_url.open_pr(&FloorOpenPrRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                branch: "feat/pr-test".to_string(),
                base_branch: "main".to_string(),
                title: "feat: bad url".to_string(),
                body: String::new(),
                draft: false,
                push_branch: false,
            }),
            Err(FloorError::GitFailed(_))
        ));

        // Reject invalid title / injection
        assert!(matches!(
            manager.open_pr(&FloorOpenPrRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                branch: "feat/pr-test".to_string(),
                base_branch: "main".to_string(),
                title: "linha 1\nlinha 2".to_string(),
                body: String::new(),
                draft: false,
                push_branch: false,
            }),
            Err(FloorError::InvalidRef(_))
        ));

        // gh missing
        let missing_pr = Arc::new(FakePrRunner::with_err(FloorError::PrCliUnavailable(
            "gh não encontrado".to_string(),
        )));
        let (mgr_missing, _) = create_test_manager(missing_pr);
        assert!(matches!(
            mgr_missing.open_pr(&FloorOpenPrRequest {
                project_root: root_str.clone(),
                floor_workdir: wt_rel.to_string(),
                branch: "feat/pr-test".to_string(),
                base_branch: "main".to_string(),
                title: "feat: test".to_string(),
                body: String::new(),
                draft: false,
                push_branch: false,
            }),
            Err(FloorError::PrCliUnavailable(_))
        ));

        // gh unauthenticated
        let unauth_pr = Arc::new(FakePrRunner::with_exit(
            1,
            "You are not logged into any GitHub hosts. Run gh auth login",
        ));
        let (mgr_unauth, _) = create_test_manager(unauth_pr);
        assert!(matches!(
            mgr_unauth.open_pr(&FloorOpenPrRequest {
                project_root: root_str,
                floor_workdir: wt_rel.to_string(),
                branch: "feat/pr-test".to_string(),
                base_branch: "main".to_string(),
                title: "feat: test".to_string(),
                body: String::new(),
                draft: false,
                push_branch: false,
            }),
            Err(FloorError::PrCliUnavailable(_))
        ));
    }
}
