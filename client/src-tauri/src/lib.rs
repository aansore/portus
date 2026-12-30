pub mod commands;
pub mod crypto;
pub mod error;
pub mod models;
pub mod mosh;
pub mod pty;
pub mod sftp;
pub mod ssh;
pub mod storage;
pub mod sync;
pub mod tunnel;
pub mod updater;

use std::sync::Arc;

use tauri::Manager;

use crate::{
    commands::AppState, sftp::SftpManager, ssh::TerminalRegistry, storage::VaultStorage,
    sync::SyncManager, tunnel::TunnelManager,
};

#[cfg(target_os = "macos")]
fn disable_macos_press_and_hold() {
    let _ = std::process::Command::new("defaults")
        .args([
            "write",
            "io.portus.app",
            "ApplePressAndHoldEnabled",
            "-bool",
            "false",
        ])
        .status();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    disable_macos_press_and_hold();

    let builder = tauri::Builder::default().plugin(tauri_plugin_process::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir().unwrap_or_else(|_| {
                dirs::data_dir()
                    .unwrap_or_else(|| std::path::PathBuf::from("."))
                    .join("portus")
            });

            let storage = Arc::new(VaultStorage::new(data_dir)?);
            let terminals = Arc::new(TerminalRegistry::new());
            let sftp = Arc::new(SftpManager::new());
            let tunnels = Arc::new(TunnelManager::new());
            let sync = Arc::new(SyncManager::new(storage.clone()));

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                use tauri::{window::Color, Theme};
                if let Some(win) = app.get_webview_window("main") {
                    #[cfg(any(target_os = "windows", target_os = "linux"))]
                    {
                        let _ = win.set_decorations(false);
                    }
                    let initial_theme = storage
                        .settings_get()
                        .map(|s| s.ui_theme)
                        .unwrap_or_else(|_| "system".to_string());
                    match initial_theme.as_str() {
                        "light" => {
                            let _ = win.set_theme(Some(Theme::Light));
                            let _ = win.set_background_color(Some(Color(242, 244, 248, 255)));
                        }
                        "dark" => {
                            let _ = win.set_theme(Some(Theme::Dark));
                            let _ = win.set_background_color(Some(Color(9, 11, 16, 255)));
                        }
                        _ => {
                            let _ = win.set_theme(None);
                            let _ = win.set_background_color(Some(Color(9, 11, 16, 255)));
                        }
                    }
                }
            }

            app.manage(AppState {
                storage,
                terminals,
                sftp,
                tunnels,
                sync,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Vault
            commands::vault_status,
            commands::vault_setup,
            commands::vault_unlock,
            commands::vault_try_auto_unlock,
            commands::vault_set_lock_timeout,
            commands::vault_touch_activity,
            commands::vault_lock,
            // Hosts / Groups / History / SSH Config
            commands::host_list,
            commands::host_save,
            commands::host_delete,
            commands::group_list,
            commands::group_save,
            commands::group_delete,
            commands::history_list,
            commands::history_delete,
            commands::history_clear,
            commands::ssh_config_import,
            commands::ssh_config_export,
            // Keychain
            commands::key_list,
            commands::key_save,
            commands::key_delete,
            commands::key_generate_ed25519,
            commands::key_deploy_public_key,
            // Snippets
            commands::snippet_list,
            commands::snippet_save,
            commands::snippet_delete,
            commands::snippet_exec_on_hosts,
            // Terminal
            commands::ssh_connect,
            commands::local_pty_open,
            commands::mosh_connect,
            commands::terminal_write,
            commands::terminal_broadcast_write,
            commands::terminal_resize,
            commands::terminal_close,
            // SFTP
            commands::sftp_open,
            commands::sftp_close,
            commands::sftp_list_dir,
            commands::sftp_list_local_dir,
            commands::sftp_read_text,
            commands::sftp_write_text,
            commands::sftp_mkdir,
            commands::sftp_rename,
            commands::sftp_delete,
            commands::sftp_chmod,
            commands::sftp_upload,
            commands::sftp_upload_stream_start,
            commands::sftp_upload_stream_chunk,
            commands::sftp_upload_stream_finish,
            commands::sftp_download,
            // Tunnels
            commands::tunnel_rule_list,
            commands::tunnel_rule_save,
            commands::tunnel_rule_delete,
            commands::tunnel_start,
            commands::tunnel_stop,
            commands::tunnel_status_list,
            // Sync
            commands::sync_check_health,
            commands::sync_register,
            commands::sync_login,
            commands::sync_logout,
            commands::sync_now,
            commands::sync_status,
            commands::sync_refresh_profile,
            commands::sync_list_devices,
            commands::sync_revoke_device,
            commands::sync_delete_device,
            commands::sync_api_request,
            commands::sync_change_password,
            // Settings / Updater / Platform
            commands::settings_get,
            commands::settings_save,
            commands::vault_import_atomic,
            commands::vault_export_save_file,
            commands::app_save_server_url,
            commands::updater_check,
            commands::updater_download_and_install,
            commands::app_platform_info,
            commands::window_set_theme,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Portus application");
}
