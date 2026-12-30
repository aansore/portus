use std::{collections::HashMap, path::PathBuf, sync::Arc};

use tauri::{AppHandle, Manager, State};

use crate::{
    crypto::generate_ed25519_keypair,
    error::Result,
    models::{
        AppSettings, ConnectionHistory, Host, HostGroup, KeyDeployResult, PlatformInfo,
        PortForwardRule, ServerHealth, SftpListResult, SftpOpenResult, Snippet,
        SnippetExecHostResult, SshConfigImportResult, SshKey, SyncDevice, SyncResult, SyncStatus,
        TerminalSessionInfo, TunnelStats, UpdateInfo, VaultImportBundle, VaultImportReport,
        VaultStatus,
    },
    mosh, pty,
    sftp::SftpManager,
    ssh::{
        deploy_public_key_to_host, exec_snippet_on_hosts, open_ssh_terminal_session,
        TerminalRegistry,
    },
    storage::VaultStorage,
    sync::SyncManager,
    tunnel::TunnelManager,
    updater,
};

pub struct AppState {
    pub storage: Arc<VaultStorage>,
    pub terminals: Arc<TerminalRegistry>,
    pub sftp: Arc<SftpManager>,
    pub tunnels: Arc<TunnelManager>,
    pub sync: Arc<SyncManager>,
}

// ============================================================================
// Vault Commands
// ============================================================================

#[tauri::command]
pub async fn vault_status(state: State<'_, AppState>) -> Result<VaultStatus> {
    state.storage.vault_status()
}

#[tauri::command]
pub async fn vault_setup(
    state: State<'_, AppState>,
    master_password: String,
) -> Result<VaultStatus> {
    state.storage.setup_vault(&master_password)
}

#[tauri::command]
pub async fn vault_unlock(
    app: AppHandle,
    state: State<'_, AppState>,
    master_password: String,
) -> Result<VaultStatus> {
    let status = state.storage.unlock_vault(&master_password)?;
    state.sync.ensure_ws_listener(app.clone()).await;
    state.sync.schedule_auto_sync(app);
    Ok(status)
}

#[tauri::command]
pub async fn vault_try_auto_unlock(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VaultStatus> {
    let status = state.storage.try_auto_unlock()?;
    if status.unlocked {
        state.sync.ensure_ws_listener(app.clone()).await;
        state.sync.schedule_auto_sync(app);
    }
    Ok(status)
}

#[tauri::command]
pub async fn vault_set_lock_timeout(
    state: State<'_, AppState>,
    minutes: Option<i64>,
) -> Result<VaultStatus> {
    state.storage.set_lock_timeout_minutes(minutes)
}

#[tauri::command]
pub async fn vault_touch_activity(state: State<'_, AppState>) -> Result<()> {
    state.storage.touch_activity()
}

#[tauri::command]
pub async fn vault_lock(state: State<'_, AppState>) -> Result<VaultStatus> {
    state.sync.stop_ws_listener().await;
    state.storage.lock_vault()
}

// ============================================================================
// Hosts / Groups / History / SSH Config Commands
// ============================================================================

#[tauri::command]
pub async fn host_list(state: State<'_, AppState>) -> Result<Vec<Host>> {
    state.storage.host_list()
}

#[tauri::command]
pub async fn host_save(app: AppHandle, state: State<'_, AppState>, host: Host) -> Result<Host> {
    let saved = state.storage.host_save(host)?;
    state.sync.schedule_auto_sync(app);
    Ok(saved)
}

#[tauri::command]
pub async fn host_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.storage.host_delete(&id)?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn group_list(state: State<'_, AppState>) -> Result<Vec<HostGroup>> {
    state.storage.group_list()
}

#[tauri::command]
pub async fn group_save(
    app: AppHandle,
    state: State<'_, AppState>,
    group: HostGroup,
) -> Result<HostGroup> {
    let saved = state.storage.group_save(group)?;
    state.sync.schedule_auto_sync(app);
    Ok(saved)
}

#[tauri::command]
pub async fn group_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.storage.group_delete(&id)?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn history_list(
    state: State<'_, AppState>,
    limit: usize,
) -> Result<Vec<ConnectionHistory>> {
    state.storage.history_list(limit)
}

#[tauri::command]
pub async fn history_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.storage.history_delete(&id)?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn history_clear(app: AppHandle, state: State<'_, AppState>) -> Result<()> {
    state.storage.history_clear()?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn ssh_config_import(
    app: AppHandle,
    state: State<'_, AppState>,
    content: String,
) -> Result<SshConfigImportResult> {
    let res = state.storage.ssh_config_import(&content)?;
    if res.imported_count > 0 {
        state.sync.schedule_auto_sync(app);
    }
    Ok(res)
}

#[tauri::command]
pub async fn ssh_config_export(state: State<'_, AppState>) -> Result<String> {
    state.storage.ssh_config_export()
}

// ============================================================================
// Keychain Commands
// ============================================================================

#[tauri::command]
pub async fn key_list(state: State<'_, AppState>) -> Result<Vec<SshKey>> {
    state.storage.key_list()
}

#[tauri::command]
pub async fn key_save(app: AppHandle, state: State<'_, AppState>, key: SshKey) -> Result<SshKey> {
    let saved = state.storage.key_save(key)?;
    state.sync.schedule_auto_sync(app);
    Ok(saved)
}

#[tauri::command]
pub async fn key_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.storage.key_delete(&id)?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn key_generate_ed25519(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    passphrase: Option<String>,
    comment: Option<String>,
) -> Result<SshKey> {
    let generated = generate_ed25519_keypair(passphrase.as_deref(), comment.as_deref())?;
    let key = SshKey {
        id: String::new(),
        name,
        key_type: "ed25519".to_string(),
        public_key: generated.public_key,
        private_key: generated.private_key,
        passphrase: passphrase.filter(|s| !s.is_empty()),
        certificate: None,
        fingerprint: generated.fingerprint,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let saved = state.storage.key_save(key)?;
    state.sync.schedule_auto_sync(app);
    Ok(saved)
}

#[tauri::command]
pub async fn key_deploy_public_key(
    state: State<'_, AppState>,
    host_id: String,
    key_id: String,
) -> Result<KeyDeployResult> {
    deploy_public_key_to_host(state.storage.clone(), &host_id, &key_id).await
}

// ============================================================================
// Snippets Commands
// ============================================================================

#[tauri::command]
pub async fn snippet_list(state: State<'_, AppState>) -> Result<Vec<Snippet>> {
    state.storage.snippet_list()
}

#[tauri::command]
pub async fn snippet_save(
    app: AppHandle,
    state: State<'_, AppState>,
    snippet: Snippet,
) -> Result<Snippet> {
    let saved = state.storage.snippet_save(snippet)?;
    state.sync.schedule_auto_sync(app);
    Ok(saved)
}

#[tauri::command]
pub async fn snippet_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.storage.snippet_delete(&id)?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn snippet_exec_on_hosts(
    state: State<'_, AppState>,
    snippet_id: String,
    host_ids: Vec<String>,
    variables: HashMap<String, String>,
) -> Result<Vec<SnippetExecHostResult>> {
    exec_snippet_on_hosts(state.storage.clone(), &snippet_id, host_ids, variables).await
}

// ============================================================================
// Terminal Commands
// ============================================================================

#[tauri::command]
pub async fn ssh_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo> {
    let host = state.storage.host_get(&host_id)?;
    open_ssh_terminal_session(
        app,
        state.storage.clone(),
        state.terminals.clone(),
        state.sync.clone(),
        host,
        cols,
        rows,
    )
    .await
}

#[tauri::command]
pub async fn local_pty_open(
    app: AppHandle,
    state: State<'_, AppState>,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo> {
    pty::open_local_pty(app, state.terminals.clone(), shell, cols, rows)
}

#[tauri::command]
pub async fn mosh_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo> {
    mosh::connect_mosh_session(
        app,
        state.storage.clone(),
        state.terminals.clone(),
        state.sync.clone(),
        &host_id,
        cols,
        rows,
    )
    .await
}

#[tauri::command]
pub async fn terminal_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<()> {
    state.terminals.write(&session_id, &data)
}

#[tauri::command]
pub async fn terminal_broadcast_write(
    state: State<'_, AppState>,
    session_ids: Vec<String>,
    data: String,
) -> Result<()> {
    state.terminals.broadcast_write(&session_ids, &data)
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    state.terminals.resize(&session_id, cols, rows)
}

#[tauri::command]
pub async fn terminal_close(state: State<'_, AppState>, session_id: String) -> Result<()> {
    state.terminals.close(&session_id)
}

// ============================================================================
// SFTP Commands
// ============================================================================

#[tauri::command]
pub async fn sftp_open(state: State<'_, AppState>, host_id: String) -> Result<SftpOpenResult> {
    state.sftp.open(state.storage.clone(), &host_id).await
}

#[tauri::command]
pub async fn sftp_close(state: State<'_, AppState>, sftp_id: String) -> Result<()> {
    state.sftp.close(&sftp_id).await
}

#[tauri::command]
pub async fn sftp_list_dir(
    state: State<'_, AppState>,
    sftp_id: String,
    path: String,
) -> Result<SftpListResult> {
    state.sftp.list_dir(&sftp_id, &path).await
}

#[tauri::command]
pub async fn sftp_list_local_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<SftpListResult> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "android")]
    {
        let ext_root = PathBuf::from("/storage/emulated/0");
        if std::fs::read_dir(&ext_root)
            .ok()
            .and_then(|mut it| it.next())
            .is_some()
        {
            candidates.push(ext_root);
        }
        let ext_download = PathBuf::from("/storage/emulated/0/Download");
        if std::fs::read_dir(&ext_download).is_ok() {
            candidates.push(ext_download);
        }
        if let Ok(p) = app.path().document_dir() {
            candidates.push(p);
        }
        if let Ok(p) = app.path().download_dir() {
            candidates.push(p);
        }
        candidates.push(state.storage.data_dir().join("sftp_files"));
        if let Ok(p) = app.path().app_cache_dir() {
            candidates.push(p);
        }
    }
    #[cfg(target_os = "ios")]
    {
        if let Ok(p) = app.path().document_dir() {
            candidates.push(p);
        }
        if let Ok(p) = app.path().download_dir() {
            candidates.push(p);
        }
        candidates.push(state.storage.data_dir().join("sftp_files"));
        if let Ok(p) = app.path().app_cache_dir() {
            candidates.push(p);
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(p) = dirs::home_dir() {
            candidates.push(p);
        }
        if let Ok(p) = app.path().home_dir() {
            candidates.push(p);
        }
        if let Ok(p) = app.path().document_dir() {
            candidates.push(p);
        }
        if let Ok(p) = app.path().download_dir() {
            candidates.push(p);
        }
        if let Ok(p) = std::env::current_dir() {
            candidates.push(p);
        }
        candidates.push(state.storage.data_dir().join("sftp_files"));
        candidates.push(PathBuf::from("/"));
    }
    state.sftp.list_local_dir(path, &candidates)
}

#[tauri::command]
pub async fn sftp_read_text(
    state: State<'_, AppState>,
    sftp_id: String,
    remote_path: String,
) -> Result<String> {
    state.sftp.read_text(&sftp_id, &remote_path).await
}

#[tauri::command]
pub async fn sftp_write_text(
    state: State<'_, AppState>,
    sftp_id: String,
    remote_path: String,
    content: String,
) -> Result<()> {
    state
        .sftp
        .write_text(&sftp_id, &remote_path, &content)
        .await
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    sftp_id: String,
    remote_path: String,
) -> Result<()> {
    state.sftp.mkdir(&sftp_id, &remote_path).await
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    sftp_id: String,
    old_path: String,
    new_path: String,
) -> Result<()> {
    state.sftp.rename(&sftp_id, &old_path, &new_path).await
}

#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    sftp_id: String,
    remote_path: String,
    is_dir: bool,
) -> Result<()> {
    state.sftp.delete(&sftp_id, &remote_path, is_dir).await
}

#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    sftp_id: String,
    remote_path: String,
    mode: u32,
) -> Result<()> {
    state.sftp.chmod(&sftp_id, &remote_path, mode).await
}

#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    sftp_id: String,
    transfer_id: String,
    local_path: String,
    remote_path: String,
    resume: bool,
) -> Result<()> {
    state
        .sftp
        .upload(
            app,
            &sftp_id,
            &transfer_id,
            &local_path,
            &remote_path,
            resume,
        )
        .await
}

#[tauri::command]
pub async fn sftp_upload_stream_start(
    app: AppHandle,
    state: State<'_, AppState>,
    sftp_id: String,
    transfer_id: String,
    local_name: String,
    remote_path: String,
    total_bytes: u64,
) -> Result<()> {
    state
        .sftp
        .upload_stream_start(
            app,
            &sftp_id,
            &transfer_id,
            &local_name,
            &remote_path,
            total_bytes,
        )
        .await
}

#[tauri::command]
pub async fn sftp_upload_stream_chunk(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    data_base64: String,
) -> Result<u64> {
    state
        .sftp
        .upload_stream_chunk(app, &transfer_id, &data_base64)
        .await
}

#[tauri::command]
pub async fn sftp_upload_stream_finish(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    cancel: bool,
) -> Result<()> {
    state
        .sftp
        .upload_stream_finish(app, &transfer_id, cancel)
        .await
}

#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    sftp_id: String,
    transfer_id: String,
    remote_path: String,
    local_path: String,
    resume: bool,
) -> Result<()> {
    state
        .sftp
        .download(
            app,
            &sftp_id,
            &transfer_id,
            &remote_path,
            &local_path,
            resume,
        )
        .await
}

// ============================================================================
// Tunnel Commands
// ============================================================================

#[tauri::command]
pub async fn tunnel_rule_list(state: State<'_, AppState>) -> Result<Vec<PortForwardRule>> {
    state.storage.tunnel_rule_list()
}

#[tauri::command]
pub async fn tunnel_rule_save(
    app: AppHandle,
    state: State<'_, AppState>,
    rule: PortForwardRule,
) -> Result<PortForwardRule> {
    let saved = state.storage.tunnel_rule_save(rule)?;
    state.sync.schedule_auto_sync(app);
    Ok(saved)
}

#[tauri::command]
pub async fn tunnel_rule_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<()> {
    let _ = state.tunnels.stop(app.clone(), &id).await;
    state.storage.tunnel_rule_delete(&id)?;
    state.sync.schedule_auto_sync(app);
    Ok(())
}

#[tauri::command]
pub async fn tunnel_start(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
) -> Result<TunnelStats> {
    state
        .tunnels
        .start(app, state.storage.clone(), &rule_id)
        .await
}

#[tauri::command]
pub async fn tunnel_stop(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
) -> Result<TunnelStats> {
    state.tunnels.stop(app, &rule_id).await
}

#[tauri::command]
pub async fn tunnel_status_list(state: State<'_, AppState>) -> Result<Vec<TunnelStats>> {
    state.tunnels.status_list(&state.storage)
}

// ============================================================================
// Sync Commands
// ============================================================================

#[tauri::command]
pub async fn sync_check_health(
    state: State<'_, AppState>,
    server_url: String,
) -> Result<ServerHealth> {
    state.sync.check_health(server_url).await
}

#[tauri::command]
pub async fn sync_register(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
    email: String,
    master_password: String,
    device_name: Option<String>,
) -> Result<SyncStatus> {
    state
        .sync
        .register(app, server_url, email, master_password, device_name)
        .await
}

#[tauri::command]
pub async fn sync_login(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
    email: String,
    master_password: String,
    device_name: Option<String>,
) -> Result<SyncStatus> {
    state
        .sync
        .login(app, server_url, email, master_password, device_name)
        .await
}

#[tauri::command]
pub async fn sync_logout(state: State<'_, AppState>) -> Result<SyncStatus> {
    state.sync.logout().await
}

async fn map_revoked<T>(app: &AppHandle, state: &State<'_, AppState>, res: Result<T>) -> Result<T> {
    if let Err(crate::error::PortusError::SessionRevoked(ref reason)) = res {
        state
            .sync
            .enter_offline_auth_degraded(app, reason.clone())
            .await;
    }
    res
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, state: State<'_, AppState>) -> Result<SyncResult> {
    let res = state.sync.sync_now(app.clone()).await;
    map_revoked(&app, &state, res).await
}

#[tauri::command]
pub async fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus> {
    state.sync.status().await
}

#[tauri::command]
pub async fn sync_refresh_profile(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SyncStatus> {
    let res = state.sync.refresh_profile().await;
    map_revoked(&app, &state, res).await
}

#[tauri::command]
pub async fn sync_list_devices(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<SyncDevice>> {
    let res = state.sync.list_devices().await;
    map_revoked(&app, &state, res).await
}

#[tauri::command]
pub async fn sync_revoke_device(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
) -> Result<()> {
    let res = state.sync.revoke_device(&device_id).await;
    map_revoked(&app, &state, res).await
}

#[tauri::command]
pub async fn sync_delete_device(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
) -> Result<()> {
    let res = state.sync.delete_device(&device_id).await;
    map_revoked(&app, &state, res).await
}

#[tauri::command]
pub async fn sync_api_request(
    app: AppHandle,
    state: State<'_, AppState>,
    method: String,
    path: String,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value> {
    let res = state.sync.api_request(method, path, body).await;
    map_revoked(&app, &state, res).await
}

#[tauri::command]
pub async fn sync_change_password(
    app: AppHandle,
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<SyncStatus> {
    let res = state
        .sync
        .change_password(app.clone(), current_password, new_password)
        .await;
    map_revoked(&app, &state, res).await
}

// ============================================================================
// Settings / Updater / Platform Commands
// ============================================================================

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<AppSettings> {
    state.storage.settings_get()
}

#[tauri::command]
pub async fn settings_save(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings> {
    if !settings.custom_server_url.trim().is_empty() {
        let _ = state.storage.save_server_url(&settings.custom_server_url);
    }
    state.storage.settings_save(settings)
}

#[tauri::command]
pub async fn vault_import_atomic(
    app: AppHandle,
    state: State<'_, AppState>,
    bundle: VaultImportBundle,
) -> Result<VaultImportReport> {
    let report = state.storage.vault_import_atomic(bundle)?;
    if report.groups_written > 0
        || report.hosts_written > 0
        || report.keys_written > 0
        || report.snippets_written > 0
        || report.tunnels_written > 0
    {
        state.sync.schedule_auto_sync(app);
    }
    Ok(report)
}

#[tauri::command]
pub async fn vault_export_save_file(
    app: AppHandle,
    state: State<'_, AppState>,
    filename: String,
    content: String,
) -> Result<String> {
    let safe_name = std::path::Path::new(&filename)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.contains(".."))
        .unwrap_or_else(|| "portus-export.json".to_string());

    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "android")]
    {
        candidates.push(PathBuf::from("/storage/emulated/0/Download"));
    }
    if let Ok(dl) = app.path().download_dir() {
        candidates.push(dl);
    }
    candidates.push(state.storage.data_dir().join("exports"));

    let mut last_err: Option<std::io::Error> = None;
    for dir in candidates {
        if let Err(err) = std::fs::create_dir_all(&dir) {
            last_err = Some(err);
            continue;
        }
        let target = dir.join(&safe_name);
        match std::fs::write(&target, content.as_bytes()) {
            Ok(()) => return Ok(target.to_string_lossy().to_string()),
            Err(err) => last_err = Some(err),
        }
    }

    Err(crate::error::PortusError::Io(last_err.unwrap_or_else(
        || std::io::Error::other("No writable export directory found"),
    )))
}

#[tauri::command]
pub async fn app_save_server_url(state: State<'_, AppState>, server_url: String) -> Result<()> {
    state.storage.save_server_url(&server_url)
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: Option<String>,
) -> Result<UpdateInfo> {
    let settings = state
        .storage
        .settings_get()
        .unwrap_or_else(|_| AppSettings::default());
    updater::check_for_updates(&app, server_url, &settings).await
}

#[tauri::command]
pub async fn updater_download_and_install(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: Option<String>,
) -> Result<()> {
    let settings = state
        .storage
        .settings_get()
        .unwrap_or_else(|_| AppSettings::default());
    updater::download_and_install(&app, server_url, &settings).await
}

#[tauri::command]
pub async fn app_platform_info(app: AppHandle) -> Result<PlatformInfo> {
    let is_mobile = cfg!(any(target_os = "android", target_os = "ios"));
    Ok(PlatformInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        is_mobile,
        is_desktop: !is_mobile,
        app_version: app.package_info().version.to_string(),
    })
}

#[tauri::command]
pub async fn window_set_theme(app: AppHandle, is_dark: bool) -> Result<()> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri::{window::Color, Manager, Theme};
        if let Some(win) = app.get_webview_window("main") {
            let theme = if is_dark { Theme::Dark } else { Theme::Light };
            let bg = if is_dark {
                Color(9, 11, 16, 255)
            } else {
                Color(242, 244, 248, 255)
            };
            let _ = win.set_theme(Some(theme));
            let _ = win.set_background_color(Some(bg));
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, is_dark);
    }
    Ok(())
}
