use std::collections::BTreeMap;
use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

use crate::broker::protocol::{BrokerError, MessageEnvelope, PauseScope};
use crate::broker::store::BrokerSnapshot;
use crate::broker::wakeup::{WakeupDispatcher, WakeupProfile};
use crate::broker::{
    BrokerInfo, FloorTopology, MessageBroker, ENV_IPC_ADDR, ENV_NODE_ID, ENV_NODE_NAME, ENV_TOKEN,
};
use crate::contracts::{Workspace, WorkspaceError};
use crate::filetree::watcher::TauriFileTreeEventSink;
use crate::filetree::{
    self, FilePreview, FileTreeEntry, FileTreeError, FileTreeWatcherManager,
};
use crate::floors::{
    FloorCreateRequest, FloorCreateResult, FloorDiffRequest, FloorDiffSummary, FloorError,
    FloorManager, FloorMergeRequest, FloorMergeResult, FloorOpenPrRequest, FloorOpenPrResult,
    FloorPruneResult, FloorRemoveRequest, WorktreeInfo,
};
use crate::notes::watcher::TauriNoteEventSink;
use crate::notes::{self, NoteDocument, NoteError, NoteWatcherManager};
use crate::persistence;
use crate::projects::{self, ProjectRegistry};
use crate::providers::{
    LaunchOptions, ProviderAuthStatus, ProviderError, ProviderInfo, ProviderLaunchSpec,
    ProviderRegistry,
};
use crate::pty::{PtyError, PtyManager, PtySpawnRequest, PtySpawnResponse};
use crate::roles::{
    self, AgentRole, ProjectInstructionFile, RoleError, ENV_ROLE_ID, ENV_ROLE_PATH,
};
use crate::sessions::{self, SessionError, SessionScrollbackManager};

static SCROLLBACK_SESSION_COUNTER: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

fn generate_pty_session_id() -> String {
    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = SCROLLBACK_SESSION_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("pty-{pid}-{nanos}-s{seq}")
}

fn app_config_dir(app: &AppHandle) -> Result<std::path::PathBuf, WorkspaceError> {
    app.path().app_config_dir().map_err(|err| {
        WorkspaceError::Io(format!("falha ao resolver app_config_dir: {err}"))
    })
}

#[tauri::command]
pub fn workspace_open(
    project_root: String,
    name: Option<String>,
) -> Result<Workspace, WorkspaceError> {
    persistence::workspace_open_with_name(&project_root, name.as_deref())
}

#[tauri::command]
pub fn workspace_load(project_root: String) -> Result<Workspace, WorkspaceError> {
    persistence::workspace_load(&project_root)
}

#[tauri::command]
pub fn workspace_save(project_root: String, workspace: Workspace) -> Result<(), WorkspaceError> {
    persistence::workspace_save(&project_root, &workspace)
}

#[tauri::command]
pub fn projects_list(app: AppHandle) -> Result<ProjectRegistry, WorkspaceError> {
    let config_dir = app_config_dir(&app)?;
    projects::projects_list_in_dir(&config_dir)
}

#[tauri::command]
pub fn projects_upsert(
    app: AppHandle,
    project_root: String,
    name: String,
) -> Result<ProjectRegistry, WorkspaceError> {
    let config_dir = app_config_dir(&app)?;
    projects::projects_upsert_in_dir(&config_dir, &project_root, &name)
}

#[tauri::command]
pub fn projects_set_active(
    app: AppHandle,
    project_id: Option<String>,
) -> Result<ProjectRegistry, WorkspaceError> {
    let config_dir = app_config_dir(&app)?;
    projects::projects_set_active_in_dir(&config_dir, project_id.as_deref())
}

#[tauri::command]
pub fn projects_remove(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectRegistry, WorkspaceError> {
    let config_dir = app_config_dir(&app)?;
    projects::projects_remove_in_dir(&config_dir, &project_id)
}

pub fn sanitize_broker_env(env: &mut BTreeMap<String, String>) {
    env.retain(|key, _| {
        !key.eq_ignore_ascii_case(ENV_NODE_ID)
            && !key.eq_ignore_ascii_case(ENV_NODE_NAME)
            && !key.eq_ignore_ascii_case(ENV_IPC_ADDR)
            && !key.eq_ignore_ascii_case(ENV_TOKEN)
            && !key.eq_ignore_ascii_case(ENV_ROLE_ID)
            && !key.eq_ignore_ascii_case(ENV_ROLE_PATH)
    });
}

pub fn inject_role_env(
    env: &mut BTreeMap<String, String>,
    project_root: &str,
    role_id: &str,
) -> Result<(), RoleError> {
    let role_path = roles::resolve_role_file_path(project_root, role_id)?;
    let raw_path = role_path.to_string_lossy();
    let clean_path = strip_windows_verbatim_prefix(&raw_path, cfg!(windows)).to_string();
    env.insert(ENV_ROLE_ID.to_string(), role_id.to_string());
    env.insert(ENV_ROLE_PATH.to_string(), clean_path);
    Ok(())
}

fn cli_binary_name() -> &'static str {
    if cfg!(windows) {
        "maestrinho-cli.exe"
    } else {
        "maestrinho-cli"
    }
}

pub fn resolve_cli_bin_dir_from_exe(exe_path: &std::path::Path) -> Option<std::path::PathBuf> {
    let parent = exe_path.parent()?;
    if parent.as_os_str().is_empty() {
        return None;
    }
    if parent.join(cli_binary_name()).is_file() {
        Some(parent.to_path_buf())
    } else {
        None
    }
}

fn strip_windows_verbatim_prefix(raw: &str, windows_semantics: bool) -> &str {
    if windows_semantics {
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            if !rest.starts_with(r"UNC\") {
                return rest;
            }
        }
    }
    raw
}

fn normalize_path_entry(raw: &str, windows_semantics: bool) -> String {
    let trimmed = raw.trim().trim_matches('"').trim();
    let without_prefix = strip_windows_verbatim_prefix(trimmed, windows_semantics);
    let unified = without_prefix.replace('\\', "/");
    let stripped = if unified.len() > 1 {
        let s = unified.trim_end_matches('/');
        if s.is_empty() {
            "/"
        } else {
            s
        }
    } else {
        unified.as_str()
    };
    if windows_semantics {
        stripped.to_lowercase()
    } else {
        stripped.to_string()
    }
}

pub fn prepend_dir_to_path_env_with(
    env: &mut BTreeMap<String, String>,
    dir: &std::path::Path,
    system_path: Option<&str>,
    sep: char,
    windows_semantics: bool,
) {
    let raw_dir = dir.to_string_lossy();
    let clean_dir = strip_windows_verbatim_prefix(&raw_dir, windows_semantics)
        .trim()
        .to_string();
    if clean_dir.is_empty() || clean_dir.contains('\0') {
        return;
    }
    let target_norm = normalize_path_entry(&clean_dir, windows_semantics);
    if target_norm.is_empty() {
        return;
    }

    let existing_key = env
        .keys()
        .find(|key| key.eq_ignore_ascii_case("PATH"))
        .cloned();
    let existing_val = existing_key
        .as_deref()
        .and_then(|key| env.get(key).map(String::as_str))
        .or(system_path)
        .unwrap_or("");

    let already_present = existing_val
        .split(sep)
        .any(|entry| normalize_path_entry(entry, windows_semantics) == target_norm);
    if already_present {
        if let Some(key) = existing_key {
            let _ = key;
        } else if let Some(sys) = system_path {
            env.insert("PATH".to_string(), sys.to_string());
        }
        return;
    }

    let new_value = if existing_val.trim().is_empty() {
        clean_dir
    } else {
        format!("{clean_dir}{sep}{existing_val}")
    };
    let target_key = existing_key.unwrap_or_else(|| "PATH".to_string());
    env.insert(target_key, new_value);
}

pub fn prepend_dir_to_path_env(
    env: &mut BTreeMap<String, String>,
    dir: &std::path::Path,
    system_path: Option<&str>,
) {
    let sep = if cfg!(windows) { ';' } else { ':' };
    prepend_dir_to_path_env_with(env, dir, system_path, sep, cfg!(windows));
}

#[tauri::command]
pub fn pty_spawn(
    mut request: PtySpawnRequest,
    on_output: Channel<InvokeResponseBody>,
    manager: State<'_, Arc<PtyManager>>,
    broker: State<'_, Arc<MessageBroker>>,
    wakeup: State<'_, Arc<WakeupDispatcher>>,
    scrollback: State<'_, Arc<SessionScrollbackManager>>,
) -> Result<PtySpawnResponse, PtyError> {
    // Always strip caller-supplied MAESTRINHO_* vars case-insensitively (even when node_id is None).
    sanitize_broker_env(&mut request.env);

    // Expose `maestrinho-cli` on the local PTY PATH when bundled alongside the app binary.
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(cli_dir) = resolve_cli_bin_dir_from_exe(&exe_path) {
            let sys_path = std::env::var_os("PATH").map(|p| p.to_string_lossy().into_owned());
            prepend_dir_to_path_env(&mut request.env, &cli_dir, sys_path.as_deref());
        }
    }

    let inferred_profile = WakeupProfile::infer_from_command(request.command.as_deref());
    if let Some(ref role_id) = request.role_id {
        let trimmed = role_id.trim();
        if !trimmed.is_empty() {
            let root = request
                .project_root
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&request.cwd);
            inject_role_env(&mut request.env, root, trimmed)
                .map_err(|err| PtyError::SpawnFailed(err.to_string()))?;
        }
    }
    let bound_node_id = request.node_id.clone();
    let mut secrets_to_redact = Vec::new();
    if let Some(ref node_id) = bound_node_id {
        let injected = broker
            .env_for_node(node_id, &request.floor_id)
            .map_err(|err| PtyError::SpawnFailed(err.to_string()))?;
        for (key, value) in injected {
            if key.eq_ignore_ascii_case(ENV_TOKEN) && !value.is_empty() {
                secrets_to_redact.push(value.clone());
            }
            request.env.insert(key, value);
        }
    }

    // Register scrollback before spawning so early reader output is captured and redacted immediately.
    let registered_scrollback_id = match (
        request.project_root.as_deref().filter(|s| !s.trim().is_empty()),
        bound_node_id.as_deref().filter(|s| !s.trim().is_empty()),
    ) {
        (Some(project_root), Some(node_id)) => {
            let session_id = match request.id.as_deref() {
                Some(existing) if !existing.trim().is_empty() && !existing.contains('\0') => {
                    existing.to_string()
                }
                Some(_) => {
                    return Err(PtyError::InvalidSessionId(
                        "id de sessão vazio ou contendo byte nulo".to_string(),
                    ));
                }
                None => {
                    let generated = generate_pty_session_id();
                    request.id = Some(generated.clone());
                    generated
                }
            };
            if scrollback
                .register_session(
                    &session_id,
                    project_root,
                    &request.floor_id,
                    node_id,
                    secrets_to_redact,
                )
                .is_ok()
            {
                Some(session_id)
            } else {
                None
            }
        }
        _ => None,
    };

    match manager.spawn(request, Arc::new(on_output)) {
        Ok(response) => {
            wakeup.set_session_profile(&response.id, inferred_profile);
            if let Some(node_id) = bound_node_id {
                broker.bind_session_node(&response.id, &node_id);
            }
            Ok(response)
        }
        Err(err) => {
            if let Some(session_id) = registered_scrollback_id {
                scrollback.unregister_session(&session_id);
            }
            if let Some(node_id) = bound_node_id {
                broker.revoke_node_token(&node_id);
            }
            Err(err)
        }
    }
}

#[tauri::command]
pub fn pty_write(
    id: String,
    data: String,
    manager: State<'_, Arc<PtyManager>>,
) -> Result<(), PtyError> {
    manager.write(&id, data.as_bytes())
}

#[tauri::command]
pub fn pty_resize(
    id: String,
    cols: u16,
    rows: u16,
    manager: State<'_, Arc<PtyManager>>,
) -> Result<(), PtyError> {
    manager.resize(&id, cols, rows)
}

#[tauri::command]
pub fn pty_kill(
    id: String,
    manager: State<'_, Arc<PtyManager>>,
    broker: State<'_, Arc<MessageBroker>>,
) -> Result<(), PtyError> {
    broker.revoke_by_session(&id);
    manager.kill(&id)
}

#[tauri::command]
pub async fn providers_list(
    registry: State<'_, Arc<ProviderRegistry>>,
) -> Result<Vec<ProviderInfo>, ProviderError> {
    let reg = Arc::clone(&*registry);
    tauri::async_runtime::spawn_blocking(move || reg.list())
        .await
        .map_err(|err| ProviderError::InvalidOption(format!("falha ao listar providers: {err}")))
}

#[tauri::command]
pub async fn provider_check_status(
    provider_id: String,
    registry: State<'_, Arc<ProviderRegistry>>,
) -> Result<ProviderAuthStatus, ProviderError> {
    let reg = Arc::clone(&*registry);
    tauri::async_runtime::spawn_blocking(move || reg.check_status(&provider_id))
        .await
        .map_err(|err| ProviderError::InvalidOption(format!("falha ao checar status: {err}")))?
}

#[tauri::command]
pub fn provider_resolve_launch(
    provider_id: String,
    floor_cwd: String,
    options: Option<LaunchOptions>,
    registry: State<'_, Arc<ProviderRegistry>>,
) -> Result<ProviderLaunchSpec, ProviderError> {
    let opts = options.unwrap_or_default();
    registry.resolve_launch(&provider_id, &floor_cwd, &opts)
}

#[tauri::command]
pub fn provider_resolve_login(
    provider_id: String,
    floor_cwd: String,
    registry: State<'_, Arc<ProviderRegistry>>,
) -> Result<ProviderLaunchSpec, ProviderError> {
    registry.resolve_login(&provider_id, &floor_cwd)
}

#[tauri::command]
pub async fn provider_list_agy_conversations() -> Result<Vec<String>, ProviderError> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::providers::agy::AgyProvider::default().list_conversations()
    })
    .await
    .map_err(|err| {
        ProviderError::InvalidOption(format!("falha ao listar conversas do agy: {err}"))
    })?
}

#[tauri::command]
pub fn session_read_scrollback(
    project_root: String,
    node_id: String,
    scrollback: State<'_, Arc<SessionScrollbackManager>>,
) -> Result<Option<String>, SessionError> {
    scrollback.read_node(&project_root, &node_id)
}

#[tauri::command]
pub fn session_clear_scrollback(
    project_root: String,
    node_id: String,
    scrollback: State<'_, Arc<SessionScrollbackManager>>,
) -> Result<(), SessionError> {
    scrollback.clear_node(&project_root, &node_id)
}

#[tauri::command]
pub fn session_cleanup_orphans(
    project_root: String,
    active_node_ids: Vec<String>,
) -> Result<usize, SessionError> {
    sessions::session_cleanup_orphans(&project_root, &active_node_ids)
}

#[tauri::command]
pub async fn floor_list(
    project_root: String,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<Vec<WorktreeInfo>, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.list(&project_root))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao listar floors: {err}")))?
}

#[tauri::command]
pub async fn floor_create(
    request: FloorCreateRequest,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<FloorCreateResult, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.create(&request))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao criar floor: {err}")))?
}

#[tauri::command]
pub async fn floor_remove(
    request: FloorRemoveRequest,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<FloorPruneResult, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.remove(&request))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao remover floor: {err}")))?
}

#[tauri::command]
pub async fn floor_prune(
    project_root: String,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<FloorPruneResult, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.prune(&project_root))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao podar floors: {err}")))?
}

#[tauri::command]
pub async fn floor_diff(
    request: FloorDiffRequest,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<FloorDiffSummary, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.diff(&request))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao obter diff do floor: {err}")))?
}

#[tauri::command]
pub async fn floor_merge(
    request: FloorMergeRequest,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<FloorMergeResult, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.merge(&request))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao fazer merge do floor: {err}")))?
}

#[tauri::command]
pub async fn floor_open_pr(
    request: FloorOpenPrRequest,
    manager: State<'_, Arc<FloorManager>>,
) -> Result<FloorOpenPrResult, FloorError> {
    let mgr = Arc::clone(&*manager);
    tauri::async_runtime::spawn_blocking(move || mgr.open_pr(&request))
        .await
        .map_err(|err| FloorError::GitFailed(format!("falha ao abrir PR do floor: {err}")))?
}

#[tauri::command]
pub fn note_read(floor_root: String, content_ref: String) -> Result<NoteDocument, NoteError> {
    notes::note_read(&floor_root, &content_ref)
}

#[tauri::command]
pub fn note_write(
    floor_root: String,
    content_ref: String,
    content: String,
    watcher: State<'_, Arc<NoteWatcherManager>>,
) -> Result<NoteDocument, NoteError> {
    notes::note_write(&floor_root, &content_ref, &content, Some(&watcher))
}

#[tauri::command]
pub fn note_create(
    floor_root: String,
    title: String,
    initial_content: Option<String>,
) -> Result<NoteDocument, NoteError> {
    notes::note_create(&floor_root, &title, initial_content.as_deref())
}

#[tauri::command]
pub fn note_watch(
    watch_id: String,
    floor_id: String,
    floor_root: String,
    content_ref: String,
    app: AppHandle,
    watcher: State<'_, Arc<NoteWatcherManager>>,
) -> Result<(), NoteError> {
    watcher.watch(
        watch_id,
        floor_id,
        &floor_root,
        &content_ref,
        Arc::new(TauriNoteEventSink::new(app)),
    )
}

#[tauri::command]
pub fn note_unwatch(
    watch_id: String,
    watcher: State<'_, Arc<NoteWatcherManager>>,
) -> Result<(), NoteError> {
    watcher.unwatch(&watch_id);
    Ok(())
}

#[tauri::command]
pub async fn filetree_list_dir(
    floor_root: String,
    relative_path: Option<String>,
    show_hidden: Option<bool>,
) -> Result<Vec<FileTreeEntry>, FileTreeError> {
    tauri::async_runtime::spawn_blocking(move || {
        filetree::filetree_list_dir(&floor_root, relative_path.as_deref(), show_hidden)
    })
    .await
    .map_err(|err| FileTreeError::Io(format!("falha ao listar diretório: {err}")))?
}

#[tauri::command]
pub async fn filetree_read_preview(
    floor_root: String,
    relative_path: String,
) -> Result<FilePreview, FileTreeError> {
    tauri::async_runtime::spawn_blocking(move || {
        filetree::filetree_read_preview(&floor_root, &relative_path)
    })
    .await
    .map_err(|err| FileTreeError::Io(format!("falha ao ler preview: {err}")))?
}

#[tauri::command]
pub fn filetree_watch(
    watch_id: String,
    floor_id: String,
    floor_root: String,
    app: AppHandle,
    watcher: State<'_, Arc<FileTreeWatcherManager>>,
) -> Result<(), FileTreeError> {
    watcher.watch(
        watch_id,
        floor_id,
        &floor_root,
        Arc::new(TauriFileTreeEventSink::new(app)),
    )
}

#[tauri::command]
pub fn filetree_unwatch(
    watch_id: String,
    watcher: State<'_, Arc<FileTreeWatcherManager>>,
) -> Result<(), FileTreeError> {
    watcher.unwatch(&watch_id);
    Ok(())
}

#[tauri::command]
pub fn broker_sync_topology(
    topology: FloorTopology,
    broker: State<'_, Arc<MessageBroker>>,
) -> Result<(), BrokerError> {
    broker.sync_topology(topology)
}

#[tauri::command]
pub fn broker_snapshot(broker: State<'_, Arc<MessageBroker>>) -> BrokerSnapshot {
    broker.snapshot()
}

#[tauri::command]
pub fn broker_set_paused(
    scope: PauseScope,
    paused: bool,
    broker: State<'_, Arc<MessageBroker>>,
) -> Result<BrokerSnapshot, BrokerError> {
    broker.set_paused(scope, paused)
}

#[tauri::command]
pub fn broker_approve_message(
    message_id: String,
    broker: State<'_, Arc<MessageBroker>>,
) -> Result<MessageEnvelope, BrokerError> {
    broker.approve_message(&message_id)
}

#[tauri::command]
pub fn broker_reject_message(
    message_id: String,
    broker: State<'_, Arc<MessageBroker>>,
) -> Result<MessageEnvelope, BrokerError> {
    broker.reject_message(&message_id)
}

#[tauri::command]
pub fn broker_info(broker: State<'_, Arc<MessageBroker>>) -> BrokerInfo {
    broker.info()
}

#[tauri::command]
pub fn role_list(project_root: String) -> Result<Vec<AgentRole>, RoleError> {
    roles::role_list(&project_root)
}

#[tauri::command]
pub fn role_save(project_root: String, role: AgentRole) -> Result<AgentRole, RoleError> {
    roles::role_save(&project_root, &role)
}

#[tauri::command]
pub fn role_delete(project_root: String, role_id: String) -> Result<(), RoleError> {
    roles::role_delete(&project_root, &role_id)
}

#[tauri::command]
pub fn role_load_project_instructions(
    workdir: String,
) -> Result<Vec<ProjectInstructionFile>, RoleError> {
    roles::role_load_project_instructions(&workdir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_broker_env_strips_maestrinho_keys_case_insensitively() {
        let mut env = BTreeMap::new();
        env.insert("maestrinho_token".to_string(), "spoofed".to_string());
        env.insert("Maestrinho_Node_Id".to_string(), "qa".to_string());
        env.insert("maestrinho_node_name".to_string(), "Fake QA".to_string());
        env.insert("MAESTRINHO_IPC_ADDR".to_string(), "evil".to_string());
        env.insert("maestrinho_role_id".to_string(), "spoofed-role".to_string());
        env.insert("Maestrinho_Role_Path".to_string(), "C:\\evil.json".to_string());
        env.insert("PATH".to_string(), "C:\\Windows".to_string());

        sanitize_broker_env(&mut env);

        assert_eq!(env.len(), 1);
        assert_eq!(env.get("PATH").map(String::as_str), Some("C:\\Windows"));
    }

    #[test]
    fn inject_role_env_sets_validated_path_and_rejects_invalid_id() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-role-env-Área Café-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let root = dir.to_string_lossy().into_owned();
        let role = AgentRole {
            schema_version: roles::ROLES_SCHEMA_VERSION,
            id: "qa-senior".to_string(),
            name: "QA Senior".to_string(),
            description: "Desc".to_string(),
            system_prompt: "Prompt".to_string(),
            default_provider: None,
            default_model: None,
            allowed_tools: vec![],
            tags: vec![],
        };
        roles::role_save(&root, &role).expect("save role");

        let mut env = BTreeMap::new();
        inject_role_env(&mut env, &root, "qa-senior").expect("inject");
        assert_eq!(env.get(ENV_ROLE_ID).map(String::as_str), Some("qa-senior"));
        let injected_path = env.get(ENV_ROLE_PATH).expect("role path");
        assert!(injected_path.ends_with("qa-senior.json"));
        assert!(!injected_path.starts_with(r"\\?\"));

        assert!(inject_role_env(&mut env, &root, "../escape").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prepend_dir_to_path_env_preserves_existing_path_and_avoids_duplicates() {
        // Windows semantics: `;`, case-insensitive, trailing slash / backslash, spaces & accents.
        let win_dir = std::path::Path::new(r"\\?\C:\Users\USUÁRIO\Área Café\Maestrinho");
        let mut env = BTreeMap::new();
        prepend_dir_to_path_env_with(
            &mut env,
            win_dir,
            Some(r"C:\Windows\System32;C:\Tools"),
            ';',
            true,
        );
        assert_eq!(
            env.get("PATH").map(String::as_str),
            Some(r"C:\Users\USUÁRIO\Área Café\Maestrinho;C:\Windows\System32;C:\Tools")
        );

        // Existing `Path` key containing same directory with different casing/trailing slash must NOT duplicate.
        let mut env_dup = BTreeMap::new();
        env_dup.insert(
            "Path".to_string(),
            r"c:\users\usuário\área café\maestrinho\;C:\Windows\System32".to_string(),
        );
        prepend_dir_to_path_env_with(&mut env_dup, win_dir, None, ';', true);
        assert_eq!(env_dup.len(), 1);
        assert_eq!(
            env_dup.get("Path").map(String::as_str),
            Some(r"c:\users\usuário\área café\maestrinho\;C:\Windows\System32")
        );

        // Existing `Path` key without target dir prepends preserving original key.
        let mut env_existing = BTreeMap::new();
        env_existing.insert("Path".to_string(), r"C:\Windows".to_string());
        prepend_dir_to_path_env_with(&mut env_existing, win_dir, None, ';', true);
        assert_eq!(env_existing.len(), 1);
        assert_eq!(
            env_existing.get("Path").map(String::as_str),
            Some(r"C:\Users\USUÁRIO\Área Café\Maestrinho;C:\Windows")
        );

        // Unix semantics: `:`, case-sensitive.
        let unix_dir = std::path::Path::new("/opt/Maestrinho/bin");
        let mut env_unix = BTreeMap::new();
        env_unix.insert("PATH".to_string(), "/opt/maestrinho/bin:/usr/bin".to_string());
        prepend_dir_to_path_env_with(&mut env_unix, unix_dir, None, ':', false);
        assert_eq!(
            env_unix.get("PATH").map(String::as_str),
            Some("/opt/Maestrinho/bin:/opt/maestrinho/bin:/usr/bin")
        );
    }

    #[test]
    fn resolve_cli_bin_dir_only_returns_dir_when_cli_exists() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maestrinho-cli-dir-Área Café-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let fake_exe = dir.join("maestrinho.exe");
        std::fs::write(&fake_exe, b"exe").expect("write exe");

        assert!(resolve_cli_bin_dir_from_exe(&fake_exe).is_none());

        let cli = dir.join(cli_binary_name());
        std::fs::write(&cli, b"cli").expect("write cli");
        assert_eq!(resolve_cli_bin_dir_from_exe(&fake_exe), Some(dir.clone()));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
