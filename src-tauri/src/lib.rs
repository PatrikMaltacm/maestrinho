pub mod commands;
pub mod contracts;
pub mod floors;
pub mod notes;
pub mod persistence;
pub mod providers;
pub mod pty;

use std::sync::Arc;

use tauri::Manager;

#[tauri::command]
fn health_check() -> &'static str {
    "ok"
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let pty_manager = Arc::new(pty::PtyManager::default());
    let note_watcher_manager = Arc::new(notes::NoteWatcherManager::default());
    let floor_cleanup = Arc::new(floors::CompositeFloorCleanup::new(vec![
        Arc::new(floors::PtyFloorCleanup::new(Arc::clone(&pty_manager))),
        Arc::new(notes::NotesFloorCleanup::new(Arc::clone(
            &note_watcher_manager,
        ))),
    ]));
    let floor_manager = Arc::new(floors::FloorManager::new(
        Arc::new(floors::SystemGitRunner::default()),
        floor_cleanup,
    ));
    let provider_registry = Arc::new(providers::ProviderRegistry::default_system());

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(pty_manager)
        .manage(note_watcher_manager)
        .manage(floor_manager)
        .manage(provider_registry)
        .invoke_handler(tauri::generate_handler![
            health_check,
            commands::workspace_open,
            commands::workspace_load,
            commands::workspace_save,
            commands::pty_spawn,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::providers_list,
            commands::provider_check_status,
            commands::provider_resolve_launch,
            commands::provider_resolve_login,
            commands::floor_list,
            commands::floor_create,
            commands::floor_remove,
            commands::floor_prune,
            commands::note_read,
            commands::note_write,
            commands::note_create,
            commands::note_watch,
            commands::note_unwatch
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let note_watchers = app_handle.state::<Arc<notes::NoteWatcherManager>>();
            note_watchers.unwatch_all();
            let manager = app_handle.state::<Arc<pty::PtyManager>>();
            let _ = manager.kill_all();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::health_check;

    #[test]
    fn health_check_returns_ok() {
        assert_eq!(health_check(), "ok");
    }
}
