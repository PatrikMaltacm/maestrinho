use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, State};

use crate::contracts::{Workspace, WorkspaceError};
use crate::floors::{
    FloorCreateRequest, FloorCreateResult, FloorError, FloorManager, FloorPruneResult,
    FloorRemoveRequest, WorktreeInfo,
};
use crate::notes::watcher::TauriNoteEventSink;
use crate::notes::{self, NoteDocument, NoteError, NoteWatcherManager};
use crate::persistence;
use crate::providers::{
    LaunchOptions, ProviderAuthStatus, ProviderError, ProviderInfo, ProviderLaunchSpec,
    ProviderRegistry,
};
use crate::pty::{PtyError, PtyManager, PtySpawnRequest, PtySpawnResponse};

#[tauri::command]
pub fn workspace_open(project_root: String) -> Result<Workspace, WorkspaceError> {
    persistence::workspace_open(&project_root)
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
pub fn pty_spawn(
    request: PtySpawnRequest,
    on_output: Channel<InvokeResponseBody>,
    manager: State<'_, Arc<PtyManager>>,
) -> Result<PtySpawnResponse, PtyError> {
    manager.spawn(request, Arc::new(on_output))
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
pub fn pty_kill(id: String, manager: State<'_, Arc<PtyManager>>) -> Result<(), PtyError> {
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
