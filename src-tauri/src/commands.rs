use crate::contracts::{Workspace, WorkspaceError};
use crate::persistence;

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
