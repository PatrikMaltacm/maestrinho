pub mod broker;
pub mod commands;
pub mod contracts;
pub mod filetree;
pub mod floors;
pub mod hooks;
pub mod notes;
pub mod persistence;
pub mod projects;
pub mod providers;
pub mod pty;
pub mod roles;
pub mod sessions;
pub mod skills;

use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager};

#[tauri::command]
fn health_check() -> &'static str {
    "ok"
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let provider_registry = Arc::new(providers::ProviderRegistry::default_system());
    let _ = hooks::install_maestrinho_hooks_for_current_user(&provider_registry);
    let _ = skills::install_maestrinho_skill_for_current_user();
    let pty_manager = Arc::new(pty::PtyManager::default());
    let session_scrollback = Arc::new(sessions::SessionScrollbackManager::default());
    let note_watcher_manager = Arc::new(notes::NoteWatcherManager::default());
    let filetree_watcher_manager = Arc::new(filetree::FileTreeWatcherManager::default());
    let message_broker = Arc::new(broker::MessageBroker::default());
    let wakeup_writer: Arc<dyn broker::wakeup::PtyWriter> = pty_manager.clone();
    let wakeup_dispatcher = Arc::new(broker::wakeup::WakeupDispatcher::new(
        Arc::clone(&message_broker),
        wakeup_writer,
        broker::wakeup::WakeupConfig::default(),
    ));
    let exit_broker = Arc::clone(&message_broker);
    let exit_wakeup = Arc::clone(&wakeup_dispatcher);
    let exit_scrollback = Arc::clone(&session_scrollback);
    pty_manager.set_on_session_exit(Arc::new(move |session_id| {
        exit_scrollback.unregister_session(session_id);
        exit_wakeup.clear_session(session_id);
        exit_broker.revoke_by_session(session_id);
    }));
    let output_wakeup = Arc::clone(&wakeup_dispatcher);
    let output_scrollback = Arc::clone(&session_scrollback);
    pty_manager.set_on_session_output(Arc::new(move |session_id, bytes| {
        output_wakeup.record_output(session_id, bytes, std::time::Instant::now());
        output_scrollback.record_output(session_id, bytes);
    }));
    let broker_server = broker::transport::BrokerServer::start(Arc::clone(&message_broker)).ok();
    let broker_server_state = Arc::new(Mutex::new(broker_server));
    wakeup_dispatcher.start();

    let floor_cleanup = Arc::new(floors::CompositeFloorCleanup::new(vec![
        Arc::new(floors::PtyFloorCleanup::new(Arc::clone(&pty_manager))),
        Arc::new(notes::NotesFloorCleanup::new(Arc::clone(
            &note_watcher_manager,
        ))),
        Arc::new(filetree::FileTreeFloorCleanup::new(Arc::clone(
            &filetree_watcher_manager,
        ))),
        Arc::new(broker::BrokerFloorCleanup::new(Arc::clone(&message_broker))),
    ]));
    let floor_manager = Arc::new(floors::FloorManager::new(
        Arc::new(floors::SystemGitRunner::default()),
        floor_cleanup,
    ));

    let broker_for_events = Arc::clone(&message_broker);
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(pty_manager)
        .manage(session_scrollback)
        .manage(note_watcher_manager)
        .manage(filetree_watcher_manager)
        .manage(message_broker)
        .manage(wakeup_dispatcher)
        .manage(broker_server_state)
        .manage(floor_manager)
        .manage(provider_registry)
        .invoke_handler(tauri::generate_handler![
            health_check,
            commands::workspace_open,
            commands::workspace_load,
            commands::workspace_save,
            commands::projects_list,
            commands::projects_upsert,
            commands::projects_set_active,
            commands::projects_remove,
            commands::pty_spawn,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::providers_list,
            commands::provider_check_status,
            commands::provider_resolve_launch,
            commands::provider_resolve_login,
            commands::provider_list_agy_conversations,
            commands::session_read_scrollback,
            commands::session_clear_scrollback,
            commands::session_cleanup_orphans,
            commands::floor_list,
            commands::floor_create,
            commands::floor_remove,
            commands::floor_prune,
            commands::floor_diff,
            commands::floor_merge,
            commands::floor_open_pr,
            commands::note_read,
            commands::note_write,
            commands::note_create,
            commands::note_watch,
            commands::note_unwatch,
            commands::filetree_list_dir,
            commands::filetree_read_preview,
            commands::filetree_watch,
            commands::filetree_unwatch,
            commands::broker_sync_topology,
            commands::broker_snapshot,
            commands::broker_set_paused,
            commands::broker_approve_message,
            commands::broker_reject_message,
            commands::broker_info,
            commands::role_list,
            commands::role_save,
            commands::role_delete,
            commands::role_load_project_instructions
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    let app_handle_for_session_bound = app.handle().clone();
    broker_for_events.set_on_provider_session_bound(Arc::new(move |event| {
        let _ = app_handle_for_session_bound.emit(broker::SESSION_BOUND_EVENT_NAME, event);
    }));

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let wakeup = app_handle.state::<Arc<broker::wakeup::WakeupDispatcher>>();
            wakeup.stop();
            let server_state = app_handle
                .state::<Arc<Mutex<Option<broker::transport::BrokerServer>>>>();
            let server = server_state
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take();
            if let Some(mut srv) = server {
                srv.stop();
            }
            let note_watchers = app_handle.state::<Arc<notes::NoteWatcherManager>>();
            note_watchers.unwatch_all();
            let filetree_watchers = app_handle.state::<Arc<filetree::FileTreeWatcherManager>>();
            filetree_watchers.unwatch_all();
            let manager = app_handle.state::<Arc<pty::PtyManager>>();
            let _ = manager.kill_all();
            let scrollback = app_handle.state::<Arc<sessions::SessionScrollbackManager>>();
            scrollback.stop();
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
