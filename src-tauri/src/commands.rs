use std::collections::BTreeMap;
use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

use crate::broker::protocol::{BrokerError, MessageEnvelope, PauseScope};
use crate::broker::store::BrokerSnapshot;
use crate::broker::wakeup::{WakeupDispatcher, WakeupProfile};
use crate::broker::{
    BrokerInfo, FloorTopology, MessageBroker, ENV_IPC_ADDR, ENV_NODE_ID, ENV_TOKEN,
};
use crate::contracts::{Workspace, WorkspaceError};
use crate::floors::{
    FloorCreateRequest, FloorCreateResult, FloorError, FloorManager, FloorPruneResult,
    FloorRemoveRequest, WorktreeInfo,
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
            && !key.eq_ignore_ascii_case(ENV_IPC_ADDR)
            && !key.eq_ignore_ascii_case(ENV_TOKEN)
    });
}

#[tauri::command]
pub fn pty_spawn(
    mut request: PtySpawnRequest,
    on_output: Channel<InvokeResponseBody>,
    manager: State<'_, Arc<PtyManager>>,
    broker: State<'_, Arc<MessageBroker>>,
    wakeup: State<'_, Arc<WakeupDispatcher>>,
) -> Result<PtySpawnResponse, PtyError> {
    // Always strip caller-supplied MAESTRINHO_* vars case-insensitively (even when node_id is None).
    sanitize_broker_env(&mut request.env);

    let inferred_profile = WakeupProfile::infer_from_command(request.command.as_deref());
    let bound_node_id = request.node_id.clone();
    if let Some(ref node_id) = bound_node_id {
        let injected = broker
            .env_for_node(node_id, &request.floor_id)
            .map_err(|err| PtyError::SpawnFailed(err.to_string()))?;
        for (key, value) in injected {
            request.env.insert(key, value);
        }
    }

    match manager.spawn(request, Arc::new(on_output)) {
        Ok(response) => {
            wakeup.set_session_profile(&response.id, inferred_profile);
            if let Some(node_id) = bound_node_id {
                broker.bind_session_node(&response.id, &node_id);
            }
            Ok(response)
        }
        Err(err) => {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_broker_env_strips_maestrinho_keys_case_insensitively() {
        let mut env = BTreeMap::new();
        env.insert("maestrinho_token".to_string(), "spoofed".to_string());
        env.insert("Maestrinho_Node_Id".to_string(), "qa".to_string());
        env.insert("MAESTRINHO_IPC_ADDR".to_string(), "evil".to_string());
        env.insert("PATH".to_string(), "C:\\Windows".to_string());

        sanitize_broker_env(&mut env);

        assert_eq!(env.len(), 1);
        assert_eq!(env.get("PATH").map(String::as_str), Some("C:\\Windows"));
    }
}
