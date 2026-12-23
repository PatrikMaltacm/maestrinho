pub mod commands;
pub mod contracts;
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
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(pty::PtyManager::default())
        .manage(Arc::new(providers::ProviderRegistry::default_system()))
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
            commands::provider_resolve_login
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let manager = app_handle.state::<pty::PtyManager>();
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
