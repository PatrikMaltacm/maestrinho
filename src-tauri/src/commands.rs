use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::contracts::{Workspace, WorkspaceError};
use crate::persistence;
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
    manager: State<'_, PtyManager>,
) -> Result<PtySpawnResponse, PtyError> {
    manager.spawn(request, Arc::new(on_output))
}

#[tauri::command]
pub fn pty_write(
    id: String,
    data: String,
    manager: State<'_, PtyManager>,
) -> Result<(), PtyError> {
    manager.write(&id, data.as_bytes())
}

#[tauri::command]
pub fn pty_resize(
    id: String,
    cols: u16,
    rows: u16,
    manager: State<'_, PtyManager>,
) -> Result<(), PtyError> {
    manager.resize(&id, cols, rows)
}

#[tauri::command]
pub fn pty_kill(id: String, manager: State<'_, PtyManager>) -> Result<(), PtyError> {
    manager.kill(&id)
}
