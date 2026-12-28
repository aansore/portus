use std::{error::Error as StdError, sync::Arc, time::Duration};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use reqwest::{header::CONTENT_TYPE, Method, StatusCode};
use serde::{de::DeserializeOwned, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::{watch, Mutex, RwLock};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message},
};
use zeroize::Zeroizing;

use crate::{
    crypto::{decrypt_b64, derive_vault_keys, encrypt_b64, generate_random_bytes},
    error::{PortusError, Result},
    models::{
        AuthResponse, DevicesResponse, KdfParams, KdfParamsRequest, KdfParamsResponse,
        LoginRequest, RefreshRequest, RefreshResponse, RegisterRequest, ServerHealth,
        ServerHealthResponse, SyncDevice, SyncPullResponse, SyncPushItem, SyncPushRequest,
        SyncPushResponse, SyncResult, SyncStatus, WsSyncAvailableMessage,
    },
    storage::VaultStorage,
};

const SYNC_RETRY_DELAY_SECS: u64 = 30;
const SYNC_WS_MAX_BACKOFF_SECS: u64 = 120;

#[derive(Default)]
struct SyncRuntime {
    syncing: bool,
    ws_connected: bool,
    last_error: Option<String>,
    offline: bool,
    offline_reason: Option<String>,
    last_failure_at: Option<std::time::Instant>,
    ws_shutdown: Option<watch::Sender<bool>>,
    auto_sync_running: bool,
    auto_sync_pending: bool,
}

pub struct SyncManager {
    http: reqwest::Client,
    storage: Arc<VaultStorage>,
    runtime: Arc<RwLock<SyncRuntime>>,
    sync_lock: Arc<Mutex<()>>,
    refresh_lock: Arc<Mutex<()>>,
}

impl SyncManager {
    pub fn new(storage: Arc<VaultStorage>) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            http,
            storage,
            runtime: Arc::new(RwLock::new(SyncRuntime::default())),
            sync_lock: Arc::new(Mutex::new(())),
            refresh_lock: Arc::new(Mutex::new(())),
        }
    }

    pub async fn status(&self) -> Result<SyncStatus> {
        let rt = self.runtime.read().await;
        if !self.storage.is_unlocked() {
            return Ok(SyncStatus {
                configured: false,
                logged_in: false,
                server_url: self.storage.saved_server_url(),
                email: None,
                device_id: None,
                device_name: None,
                last_synced_at: None,
                server_cursor: 0,
                syncing: false,
                ws_connected: false,
                last_error: rt.last_error.clone(),
                role: None,
                display_name: None,
                must_change_password: false,
                offline: rt.offline,
                offline_reason: rt.offline_reason.clone(),
                pending_changes: 0,
            });
        }

        let creds = self.storage.load_sync_credentials()?;
        let configured = creds.server_url.as_deref().is_some_and(|s| !s.is_empty());
        let logged_in = configured && creds.access_token.as_deref().is_some_and(|s| !s.is_empty());
        let server_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .or_else(|| self.storage.saved_server_url());
        let pending_changes = self.storage.count_dirty_items().unwrap_or(0);

        Ok(SyncStatus {
            configured,
            logged_in,
            server_url,
            email: creds.email,
            device_id: creds.device_id,
            device_name: creds.device_name,
            last_synced_at: creds.last_synced_at,
            server_cursor: creds.server_cursor,
            syncing: rt.syncing,
            ws_connected: rt.ws_connected,
            last_error: rt.last_error.clone(),
            role: creds.role,
            display_name: creds.display_name,
            must_change_password: creds.must_change_password,
            offline: rt.offline,
            offline_reason: rt.offline_reason.clone(),
            pending_changes,
        })
    }

    pub async fn check_health(&self, server_url: String) -> Result<ServerHealth> {
        let base_url = normalize_server_url(&server_url)?;
        let url = format!("{base_url}/health");
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format_reqwest_error("Server health check", &url, e))?;
        let health: ServerHealthResponse =
            decode_json_response(resp, "Server health check").await?;
        if !health.status.eq_ignore_ascii_case("ok") {
            return Err(PortusError::Sync(format!(
                "Server health check at {url} returned status '{}' (db: {})",
                health.status, health.db
            )));
        }
        let _ = self.storage.save_server_url(&base_url);
        Ok(ServerHealth {
            status: health.status,
            db: health.db,
            server_url: base_url,
        })
    }

    pub async fn register(
        self: &Arc<Self>,
        app: AppHandle,
        server_url: String,
        email: String,
        master_password: String,
        device_name: Option<String>,
    ) -> Result<SyncStatus> {
        let base_url = normalize_server_url(&server_url)?;
        let _ = self.storage.save_server_url(&base_url);
        let email = email.trim().to_lowercase();
        let dev_name = resolve_device_name(device_name.as_deref());

        // Ensure local vault is initialized and matches master_password.
        let (kdf_salt, kdf_params, keys) = if self.storage.is_initialized() {
            let (salt, params, keys) = self
                .storage
                .verify_master_password_and_get_kdf(&master_password)?;
            if !self.storage.is_unlocked() {
                self.storage.unlock_vault(&master_password)?;
            }
            (salt, params, keys)
        } else {
            let salt_bytes = generate_random_bytes::<16>();
            let kdf_salt = B64.encode(salt_bytes);
            let kdf_params = KdfParams::default();
            let keys = derive_vault_keys(&master_password, &salt_bytes, &kdf_params)?;
            self.storage.setup_with_server_kdf(
                kdf_salt.clone(),
                kdf_params.clone(),
                keys.clone(),
            )?;
            (kdf_salt, kdf_params, keys)
        };

        let payload = RegisterRequest {
            email: email.clone(),
            auth_verifier: keys.auth_verifier_b64().to_string(),
            kdf_salt,
            kdf_params,
            device_name: dev_name.clone(),
            platform: std::env::consts::OS.to_string(),
            os_version: os_version_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
        };

        let url = format!("{base_url}/api/v1/auth/register");
        let resp = match self.http.post(&url).json(&payload).send().await {
            Ok(r) => r,
            Err(e) => {
                let err = format_reqwest_error("Registration", &url, e);
                self.set_last_error(Some(err.to_string())).await;
                return Err(err);
            }
        };

        let auth: AuthResponse = match decode_json_response(resp, "Registration").await {
            Ok(v) => v,
            Err(e) => {
                self.set_last_error(Some(e.to_string())).await;
                return Err(e);
            }
        };

        let _ = self.storage.set_relogin_required(false, None);
        let _ = self.storage.cache_unlocked_master_key();
        let sync_enc_key_b64 = Zeroizing::new(B64.encode(keys.sync_enc_key));
        self.persist_auth_session(&base_url, &email, &dev_name, &auth, Some(&sync_enc_key_b64))?;
        self.set_last_error(None).await;

        let _ = self.sync_now(app.clone()).await;
        self.ensure_ws_listener(app).await;
        self.status().await
    }

    pub async fn login(
        self: &Arc<Self>,
        app: AppHandle,
        server_url: String,
        email: String,
        master_password: String,
        device_name: Option<String>,
    ) -> Result<SyncStatus> {
        let base_url = normalize_server_url(&server_url)?;
        let _ = self.storage.save_server_url(&base_url);
        let email = email.trim().to_lowercase();
        let dev_name = resolve_device_name(device_name.as_deref());

        // 1. Fetch server KDF params
        let kdf_url = format!("{base_url}/api/v1/auth/kdf-params");
        let kdf_resp = match self
            .http
            .post(&kdf_url)
            .json(&KdfParamsRequest {
                email: email.clone(),
            })
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                let err = format_reqwest_error("Fetch KDF parameters", &kdf_url, e);
                self.set_last_error(Some(err.to_string())).await;
                return Err(err);
            }
        };
        let kdf: KdfParamsResponse =
            match decode_json_response(kdf_resp, "Fetch KDF parameters").await {
                Ok(v) => v,
                Err(e) => {
                    self.set_last_error(Some(e.to_string())).await;
                    return Err(e);
                }
            };
        let salt_bytes = B64
            .decode(&kdf.kdf_salt)
            .map_err(|e| PortusError::Sync(format!("Invalid server kdf_salt: {e}")))?;

        // 2. Derive master key + subkeys locally (never leaves device)
        let keys = derive_vault_keys(&master_password, &salt_bytes, &kdf.kdf_params)?;

        // 3. Authenticate with server using HKDF auth_verifier
        let login_req = LoginRequest {
            email: email.clone(),
            auth_verifier: keys.auth_verifier_b64().to_string(),
            device_name: dev_name.clone(),
            platform: std::env::consts::OS.to_string(),
            os_version: os_version_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
        };
        let login_url = format!("{base_url}/api/v1/auth/login");
        let login_resp = match self.http.post(&login_url).json(&login_req).send().await {
            Ok(r) => r,
            Err(e) => {
                let err = format_reqwest_error("Sync login", &login_url, e);
                self.set_last_error(Some(err.to_string())).await;
                return Err(err);
            }
        };

        let auth: AuthResponse = match decode_json_response(login_resp, "Sync login").await {
            Ok(v) => v,
            Err(e) => {
                self.set_last_error(Some(e.to_string())).await;
                return Err(e);
            }
        };

        // 4. Initialize or unlock local vault (recovering cleanly if server password was rotated/reset)
        if !self.storage.is_initialized() {
            self.storage.setup_with_server_kdf(
                auth.kdf_salt.clone(),
                auth.kdf_params.clone(),
                keys.clone(),
            )?;
        } else if !self.storage.is_unlocked() {
            match self.storage.unlock_vault(&master_password) {
                Ok(_) => {}
                Err(PortusError::InvalidMasterPassword) => {
                    self.storage.reset_vault_and_setup_with_server_kdf(
                        auth.kdf_salt.clone(),
                        auth.kdf_params.clone(),
                        keys.clone(),
                    )?;
                }
                Err(e) => return Err(e),
            }
        }

        let _ = self.storage.set_relogin_required(false, None);
        let _ = self.storage.cache_unlocked_master_key();
        let sync_enc_key_b64 = Zeroizing::new(B64.encode(keys.sync_enc_key));
        self.persist_auth_session(&base_url, &email, &dev_name, &auth, Some(&sync_enc_key_b64))?;
        self.set_last_error(None).await;

        let _ = self.sync_now(app.clone()).await;
        self.ensure_ws_listener(app).await;
        self.status().await
    }

    pub async fn logout(&self) -> Result<SyncStatus> {
        self.stop_ws_listener().await;
        if self.storage.is_unlocked() {
            let creds = self.storage.load_sync_credentials()?;
            if let (Some(base_url), Some(token)) = (creds.server_url, creds.access_token) {
                let _ = self
                    .http
                    .post(format!("{base_url}/api/v1/auth/logout"))
                    .bearer_auth(token)
                    .send()
                    .await;
            }
            self.storage.clear_sync_credentials()?;
        }
        let _ = self.storage.set_relogin_required(false, None);
        self.set_last_error(None).await;
        self.status().await
    }

    async fn emit_status(&self, app: &AppHandle) {
        if let Ok(status) = self.status().await {
            let _ = app.emit("sync:status", status);
        }
    }

    pub async fn sync_now(&self, app: AppHandle) -> Result<SyncResult> {
        let _guard = self.sync_lock.lock().await;
        if !self.storage.is_unlocked() {
            return Err(PortusError::VaultLocked);
        }

        {
            let mut rt = self.runtime.write().await;
            rt.syncing = true;
            rt.last_error = None;
        }
        self.emit_status(&app).await;

        let res = self.perform_sync_cycle(Some(&app)).await;

        {
            let mut rt = self.runtime.write().await;
            rt.syncing = false;
            match &res {
                Ok(_) => {
                    rt.offline = false;
                    rt.offline_reason = None;
                    rt.last_error = None;
                }
                Err(e) => {
                    let msg = e.to_string();
                    rt.offline = true;
                    rt.offline_reason = Some(classify_sync_offline_reason(&msg).to_string());
                    rt.last_error = Some(msg);
                }
            }
        }
        self.emit_status(&app).await;

        res
    }

    #[cfg(test)]
    pub(crate) async fn run_sync_cycle_without_events(&self) -> Result<SyncResult> {
        let _guard = self.sync_lock.lock().await;
        if !self.storage.is_unlocked() {
            return Err(PortusError::VaultLocked);
        }
        self.perform_sync_cycle(None).await
    }

    pub fn schedule_auto_sync(self: &Arc<Self>, app: AppHandle) {
        if !self.storage.is_unlocked() {
            return;
        }
        let Ok(creds) = self.storage.load_sync_credentials() else {
            return;
        };
        let has_session = creds.server_url.as_deref().is_some_and(|s| !s.is_empty())
            && creds.access_token.as_deref().is_some_and(|s| !s.is_empty());
        if !has_session {
            return;
        }

        let manager = self.clone();
        tokio::spawn(async move {
            {
                let mut rt = manager.runtime.write().await;
                rt.auto_sync_pending = true;
                if rt.auto_sync_running {
                    return;
                }
                rt.auto_sync_running = true;
            }

            loop {
                let cooldown_wait = {
                    let rt = manager.runtime.read().await;
                    rt.last_failure_at.and_then(|at| {
                        Duration::from_secs(SYNC_RETRY_DELAY_SECS).checked_sub(at.elapsed())
                    })
                };
                if let Some(remaining) = cooldown_wait {
                    tokio::time::sleep(remaining).await;
                } else {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                {
                    let mut rt = manager.runtime.write().await;
                    if !manager.storage.is_unlocked() {
                        rt.auto_sync_pending = false;
                        rt.auto_sync_running = false;
                        break;
                    }
                    rt.auto_sync_pending = false;
                }

                match manager.sync_now(app.clone()).await {
                    Ok(_) => {
                        let mut rt = manager.runtime.write().await;
                        rt.last_failure_at = None;
                    }
                    Err(PortusError::SessionRevoked(reason)) => {
                        manager.enter_offline_auth_degraded(&app, reason).await;
                        let mut rt = manager.runtime.write().await;
                        rt.last_failure_at = Some(std::time::Instant::now());
                        rt.auto_sync_pending = false;
                        rt.auto_sync_running = false;
                        break;
                    }
                    Err(_) => {
                        let mut rt = manager.runtime.write().await;
                        rt.last_failure_at = Some(std::time::Instant::now());
                        rt.auto_sync_pending = false;
                        rt.auto_sync_running = false;
                        break;
                    }
                }

                let mut rt = manager.runtime.write().await;
                if !rt.auto_sync_pending {
                    rt.auto_sync_running = false;
                    break;
                }
            }
        });
    }

    async fn perform_sync_cycle(&self, app: Option<&AppHandle>) -> Result<SyncResult> {
        let creds = self.storage.load_sync_credentials()?;
        let base_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Sync server is not configured".into()))?;
        let sync_key = self.storage.sync_encryption_key()?;

        let mut pushed_count = 0usize;
        let mut pulled_count = 0usize;
        let mut conflicts_resolved = 0usize;
        let mut server_cursor = creds.server_cursor;

        // 1. Push dirty local items (with at most 1 bounded follow-up pass if a conflict kept local edit)
        for pass in 0..2 {
            let dirty_items = self.storage.get_dirty_items()?;
            if dirty_items.is_empty() {
                break;
            }
            let mut push_items = Vec::with_capacity(dirty_items.len());
            let mut pushed_meta = Vec::with_capacity(dirty_items.len());
            for rec in dirty_items {
                let aad = format!("{}:{}", rec.item_type, rec.id);
                let (ciphertext, nonce) =
                    encrypt_b64(&sync_key, rec.plaintext_json.as_bytes(), aad.as_bytes())?;
                pushed_meta.push((rec.id.clone(), rec.item_type.clone(), rec.version));
                push_items.push(SyncPushItem {
                    id: rec.id,
                    item_type: rec.item_type,
                    ciphertext,
                    nonce,
                    version: rec.version,
                    deleted: rec.deleted,
                    updated_at: rec.updated_at,
                });
            }

            let push_resp: SyncPushResponse = self
                .authed_json(
                    Method::POST,
                    &base_url,
                    "/api/v1/sync/push",
                    Some(&SyncPushRequest { items: push_items }),
                )
                .await?;

            let pass_pushed = push_resp.accepted.len();
            pushed_count += pass_pushed;
            self.storage
                .mark_synced(&pushed_meta, &push_resp.accepted)?;

            let mut kept_local_dirty = false;
            for conflict in &push_resp.conflicts {
                let aad = format!("{}:{}", conflict.item_type, conflict.id);
                let plaintext = if conflict.ciphertext.is_empty() {
                    None
                } else {
                    let pt_bytes = decrypt_b64(
                        &sync_key,
                        &conflict.nonce,
                        &conflict.ciphertext,
                        aad.as_bytes(),
                    )?;
                    Some(String::from_utf8(pt_bytes).map_err(|e| {
                        PortusError::Sync(format!("Invalid UTF-8 in conflict item: {e}"))
                    })?)
                };
                if self.storage.apply_remote_item_with_mode(
                    &conflict.item_type,
                    &conflict.id,
                    plaintext.as_deref(),
                    conflict.version,
                    conflict.deleted,
                    &conflict.updated_at,
                    true,
                )? {
                    conflicts_resolved += 1;
                } else {
                    kept_local_dirty = true;
                }
            }

            // Only fast-forward past our own push when no conflicts occurred and the
            // server cursor incremented strictly by the number of items we pushed.
            // Otherwise, Step 2 pulls from the previous cursor so interleaved remote
            // changes from other devices are never skipped.
            if push_resp.conflicts.is_empty()
                && push_resp.server_cursor == server_cursor + (pass_pushed as i64)
            {
                server_cursor = push_resp.server_cursor;
            }

            if !kept_local_dirty || pass == 1 {
                break;
            }
        }

        // 2. Pull remote changes since server_cursor
        loop {
            let path = format!("/api/v1/sync/pull?since={server_cursor}&limit=200");
            let pull_resp: SyncPullResponse = self
                .authed_json::<(), SyncPullResponse>(Method::GET, &base_url, &path, None)
                .await?;

            for item in pull_resp.items {
                let aad = format!("{}:{}", item.item_type, item.id);
                let plaintext = if item.ciphertext.is_empty() {
                    None
                } else {
                    let pt_bytes =
                        decrypt_b64(&sync_key, &item.nonce, &item.ciphertext, aad.as_bytes())?;
                    Some(String::from_utf8(pt_bytes).map_err(|e| {
                        PortusError::Sync(format!("Invalid UTF-8 in pulled item: {e}"))
                    })?)
                };
                if self.storage.apply_remote_item(
                    &item.item_type,
                    &item.id,
                    plaintext.as_deref(),
                    item.version,
                    item.deleted,
                    &item.updated_at,
                )? {
                    pulled_count += 1;
                }
            }

            if pull_resp.server_cursor > server_cursor {
                server_cursor = pull_resp.server_cursor;
            }
            if !pull_resp.has_more {
                break;
            }
        }

        let synced_at = Utc::now().to_rfc3339();
        self.storage
            .save_sync_kv("server_cursor", Some(&server_cursor.to_string()))?;
        self.storage
            .save_sync_kv("last_synced_at", Some(&synced_at))?;

        let result = SyncResult {
            pushed: pushed_count,
            pulled: pulled_count,
            conflicts_resolved,
            server_cursor,
            synced_at,
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("sync:updated", result.clone());
        }
        Ok(result)
    }

    pub async fn list_devices(&self) -> Result<Vec<SyncDevice>> {
        let creds = self.storage.load_sync_credentials()?;
        let base_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;
        let resp: DevicesResponse = self
            .authed_json::<(), DevicesResponse>(Method::GET, &base_url, "/api/v1/devices", None)
            .await?;
        Ok(resp
            .devices
            .into_iter()
            .map(|d| SyncDevice {
                id: d.id,
                name: d.name,
                platform: d.platform,
                os_version: d.os_version,
                app_version: d.app_version,
                last_seen_at: d.last_seen_at,
                created_at: d.created_at,
                revoked: d.revoked,
                is_current: d.is_current,
            })
            .collect())
    }

    pub async fn revoke_device(&self, device_id: &str) -> Result<()> {
        let creds = self.storage.load_sync_credentials()?;
        let base_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;
        self.authed_empty(
            Method::DELETE,
            &base_url,
            &format!("/api/v1/devices/{device_id}"),
        )
        .await
    }

    pub async fn delete_device(&self, device_id: &str) -> Result<()> {
        let creds = self.storage.load_sync_credentials()?;
        let base_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;
        self.authed_empty(
            Method::DELETE,
            &base_url,
            &format!("/api/v1/devices/{device_id}/permanent"),
        )
        .await
    }

    pub async fn refresh_profile(&self) -> Result<SyncStatus> {
        if !self.storage.is_unlocked() {
            return self.status().await;
        }
        let creds = self.storage.load_sync_credentials()?;
        let has_session = creds.server_url.as_deref().is_some_and(|s| !s.is_empty())
            && creds.access_token.as_deref().is_some_and(|s| !s.is_empty());
        if !has_session {
            return self.status().await;
        }
        let _ = self
            .api_request("GET".to_string(), "/api/v1/auth/me".to_string(), None)
            .await?;
        self.status().await
    }

    pub async fn api_request(
        &self,
        method: String,
        path: String,
        body: Option<serde_json::Value>,
    ) -> Result<serde_json::Value> {
        let trimmed_path = path.trim();
        if !trimmed_path.starts_with("/api/v1/") {
            return Err(PortusError::InvalidInput(
                "API request path must start with '/api/v1/'".to_string(),
            ));
        }
        if trimmed_path.contains("://") || trimmed_path.chars().any(char::is_control) {
            return Err(PortusError::InvalidInput(
                "API request path contains invalid characters".to_string(),
            ));
        }

        let method_upper = method.trim().to_ascii_uppercase();
        let http_method = Method::from_bytes(method_upper.as_bytes()).map_err(|e| {
            PortusError::InvalidInput(format!("Invalid HTTP method '{method}': {e}"))
        })?;

        let creds = self.storage.load_sync_credentials()?;
        let base_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Sync server is not configured".into()))?;
        let mut token = creds
            .access_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;

        let url = format!("{base_url}{trimmed_path}");
        let context = format!("API request ({method_upper} {trimmed_path})");

        for attempt in 0..2 {
            let mut req = self
                .http
                .request(http_method.clone(), &url)
                .bearer_auth(&token);
            if let Some(ref b) = body {
                if !b.is_null() {
                    req = req.json(b);
                }
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format_reqwest_error(&context, &url, e))?;
            if resp.status() == StatusCode::UNAUTHORIZED {
                if attempt == 0 {
                    token = self.refresh_tokens(&base_url, &token).await?;
                    continue;
                }
                return Err(PortusError::SessionRevoked(
                    "Session expired or device revoked. Please sign in with your email and master password.".into(),
                ));
            }
            if resp.status() == StatusCode::FORBIDDEN && !trimmed_path.starts_with("/api/v1/admin")
            {
                let status = resp.status();
                let final_url = resp.url().to_string();
                let txt = resp.text().await.unwrap_or_default();
                let preview = collapse_preview(txt.as_bytes(), 240);
                if txt.to_ascii_lowercase().contains("account is disabled") {
                    return Err(PortusError::SessionRevoked(
                        "Your account has been disabled by an administrator.".to_string(),
                    ));
                }
                let detail = if preview.is_empty() {
                    "<empty body>".to_string()
                } else {
                    preview
                };
                return Err(PortusError::Sync(format!(
                    "{context} failed ({status}) from {final_url}: {detail}"
                )));
            }
            let val = decode_optional_json_response(resp, &context).await?;
            self.sync_metadata_after_api_request(&http_method, trimmed_path, &val);
            return Ok(val);
        }

        Err(PortusError::Sync(
            "Authentication failed after token refresh".into(),
        ))
    }

    pub async fn change_password(
        self: &Arc<Self>,
        app: AppHandle,
        current_password: String,
        new_password: String,
    ) -> Result<SyncStatus> {
        if !self.storage.is_unlocked() {
            return Err(PortusError::VaultLocked);
        }
        if current_password.is_empty() {
            return Err(PortusError::InvalidInput(
                "Current master password is required.".to_string(),
            ));
        }
        if new_password.chars().count() < 4 {
            return Err(PortusError::InvalidInput(
                "New master password must be at least 4 characters.".to_string(),
            ));
        }

        let creds = self.storage.load_sync_credentials()?;
        let base_url = creds
            .server_url
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Sync server is not configured".into()))?;
        let email = creds
            .email
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;

        self.sync_now(app).await?;

        let kdf_url = format!("{base_url}/api/v1/auth/kdf-params");
        let kdf_resp = self
            .http
            .post(&kdf_url)
            .json(&KdfParamsRequest {
                email: email.clone(),
            })
            .send()
            .await
            .map_err(|e| format_reqwest_error("Fetch KDF parameters", &kdf_url, e))?;
        let current_kdf: KdfParamsResponse =
            decode_json_response(kdf_resp, "Fetch KDF parameters").await?;
        let current_salt = B64
            .decode(&current_kdf.kdf_salt)
            .map_err(|e| PortusError::Sync(format!("Invalid server kdf_salt: {e}")))?;

        let current_keys =
            derive_vault_keys(&current_password, &current_salt, &current_kdf.kdf_params)?;

        let new_salt_bytes = generate_random_bytes::<16>();
        let new_kdf_salt = B64.encode(new_salt_bytes);
        let new_kdf_params = KdfParams::default();
        let new_keys = derive_vault_keys(&new_password, &new_salt_bytes, &new_kdf_params)?;

        let now_rfc3339 = Utc::now().to_rfc3339();
        let all_items = self.storage.get_all_sync_items()?;
        let mut push_items = Vec::with_capacity(all_items.len());
        for rec in all_items {
            let aad = format!("{}:{}", rec.item_type, rec.id);
            let (ciphertext, nonce) = if rec.deleted && rec.plaintext_json.is_empty() {
                (String::new(), String::new())
            } else {
                encrypt_b64(
                    &new_keys.sync_enc_key,
                    rec.plaintext_json.as_bytes(),
                    aad.as_bytes(),
                )?
            };
            let updated_at = if rec.updated_at.trim().is_empty() {
                now_rfc3339.clone()
            } else {
                rec.updated_at
            };
            push_items.push(SyncPushItem {
                id: rec.id,
                item_type: rec.item_type,
                ciphertext,
                nonce,
                version: rec.version,
                deleted: rec.deleted,
                updated_at,
            });
        }

        let payload = serde_json::json!({
            "current_auth_verifier": current_keys.auth_verifier_b64().as_str(),
            "new_auth_verifier": new_keys.auth_verifier_b64().as_str(),
            "new_kdf_salt": new_kdf_salt,
            "new_kdf_params": new_kdf_params,
            "items": push_items,
        });

        let resp = self
            .api_request(
                "POST".to_string(),
                "/api/v1/auth/change-password".to_string(),
                Some(payload),
            )
            .await?;

        let new_sync_enc_key_b64 = Zeroizing::new(B64.encode(new_keys.sync_enc_key));
        self.storage
            .save_sync_kv("sync_enc_key_b64", Some(&new_sync_enc_key_b64))?;
        self.storage
            .save_sync_kv("must_change_password", Some("false"))?;
        if let Some(cursor) = resp.get("sync_cursor").and_then(|v| v.as_i64()) {
            self.storage
                .save_sync_kv("server_cursor", Some(&cursor.to_string()))?;
        }

        if self
            .storage
            .verify_master_password_and_get_kdf(&current_password)
            .is_ok()
        {
            self.storage
                .update_vault_master_key(new_kdf_salt, new_kdf_params, new_keys)?;
        }

        self.set_last_error(None).await;
        self.status().await
    }

    fn sync_metadata_after_api_request(
        &self,
        method: &Method,
        path: &str,
        val: &serde_json::Value,
    ) {
        if *method == Method::POST && path == "/api/v1/auth/change-password" {
            let _ = self
                .storage
                .save_sync_kv("must_change_password", Some("false"));
        } else if *method == Method::GET && path == "/api/v1/auth/me" {
            if let Some(obj) = val.as_object() {
                if let Some(role) = obj.get("role").and_then(|v| v.as_str()) {
                    let trimmed = role.trim();
                    let _ = self.storage.save_sync_kv(
                        "role",
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed)
                        },
                    );
                }
                if let Some(dn) = obj.get("display_name").and_then(|v| v.as_str()) {
                    let trimmed = dn.trim();
                    let _ = self.storage.save_sync_kv(
                        "display_name",
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed)
                        },
                    );
                }
                if let Some(mcp) = obj.get("must_change_password").and_then(|v| v.as_bool()) {
                    let _ = self.storage.save_sync_kv(
                        "must_change_password",
                        Some(if mcp { "true" } else { "false" }),
                    );
                }
            }
        }
    }

    pub async fn ensure_ws_listener(self: &Arc<Self>, app: AppHandle) {
        self.stop_ws_listener().await;
        let Ok(creds) = self.storage.load_sync_credentials() else {
            return;
        };
        let (Some(base_url), Some(token), Some(own_device_id)) = (
            creds.server_url.filter(|s| !s.is_empty()),
            creds.access_token.filter(|s| !s.is_empty()),
            creds.device_id,
        ) else {
            return;
        };
        let _ = token;

        let (tx, mut rx) = watch::channel(false);
        {
            let mut rt = self.runtime.write().await;
            rt.ws_shutdown = Some(tx);
        }

        let manager = self.clone();
        tokio::spawn(async move {
            let mut backoff_secs = SYNC_RETRY_DELAY_SECS;
            loop {
                if *rx.borrow() || !manager.storage.is_unlocked() {
                    break;
                }
                let current_token = manager
                    .storage
                    .load_sync_credentials()
                    .ok()
                    .and_then(|c| c.access_token)
                    .unwrap_or_default();
                if current_token.is_empty() {
                    break;
                }

                let ws_base = to_ws_url(&base_url);
                let ws_url = format!("{ws_base}/api/v1/sync/ws");
                let req = match ws_url.into_client_request() {
                    Ok(mut r) => {
                        if let Ok(val) = HeaderValue::from_str(&format!("Bearer {current_token}")) {
                            r.headers_mut().insert("Authorization", val);
                        }
                        r
                    }
                    Err(_) => break,
                };

                match connect_async(req).await {
                    Ok((mut ws_stream, _)) => {
                        backoff_secs = SYNC_RETRY_DELAY_SECS;
                        {
                            let mut rt = manager.runtime.write().await;
                            rt.ws_connected = true;
                        }
                        manager.emit_status(&app).await;

                        // Immediately push any offline dirty edits & pull missed remote changes
                        // whenever the sync WebSocket connects or reconnects.
                        let catchup_mgr = manager.clone();
                        let catchup_app = app.clone();
                        tokio::spawn(async move {
                            if let Err(PortusError::SessionRevoked(reason)) =
                                catchup_mgr.sync_now(catchup_app.clone()).await
                            {
                                catchup_mgr
                                    .enter_offline_auth_degraded(&catchup_app, reason)
                                    .await;
                            }
                        });

                        let mut session_revoked = false;
                        loop {
                            tokio::select! {
                                _ = rx.changed() => {
                                    break;
                                }
                                frame = ws_stream.next() => {
                                    match frame {
                                        Some(Ok(Message::Ping(payload))) => {
                                            let _ = ws_stream.send(Message::Pong(payload)).await;
                                        }
                                        Some(Ok(Message::Text(text))) => {
                                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                                                let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                                if msg_type == "session_revoked" {
                                                    let reason = val
                                                        .get("reason")
                                                        .and_then(|v| v.as_str())
                                                        .unwrap_or("This device session was revoked.")
                                                        .to_string();
                                                    let human = if reason == "account_revoked" {
                                                        "Your account was disabled or revoked. Please sign in again.".to_string()
                                                    } else if reason == "device_revoked" {
                                                        "This device was revoked. Please sign in with your email and master password.".to_string()
                                                    } else {
                                                        format!("Session revoked ({reason}). Please sign in again.")
                                                    };
                                                    manager.enter_offline_auth_degraded(&app, human).await;
                                                    session_revoked = true;
                                                    break;
                                                }
                                            }
                                            if let Ok(msg) = serde_json::from_str::<WsSyncAvailableMessage>(&text) {
                                                if msg.msg_type == "sync_available" && msg.from_device_id != own_device_id {
                                                    if let Err(PortusError::SessionRevoked(reason)) =
                                                        manager.sync_now(app.clone()).await
                                                    {
                                                        manager.enter_offline_auth_degraded(&app, reason).await;
                                                        session_revoked = true;
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                        Some(Ok(Message::Close(Some(cf)))) => {
                                            if u16::from(cf.code) == 4001 {
                                                let reason = if cf.reason.is_empty() {
                                                    "This device was revoked. Please sign in with your email and master password.".to_string()
                                                } else {
                                                    format!("Session revoked ({}). Please sign in again.", cf.reason)
                                                };
                                                manager.enter_offline_auth_degraded(&app, reason).await;
                                                session_revoked = true;
                                            }
                                            break;
                                        }
                                        Some(Ok(Message::Close(None))) | Some(Err(_)) | None => break,
                                        _ => {}
                                    }
                                }
                            }
                        }
                        {
                            let mut rt = manager.runtime.write().await;
                            rt.ws_connected = false;
                        }
                        manager.emit_status(&app).await;
                        if session_revoked {
                            break;
                        }
                    }
                    Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => {
                        {
                            let mut rt = manager.runtime.write().await;
                            rt.ws_connected = false;
                            rt.offline = true;
                            if resp.status() == StatusCode::UNAUTHORIZED
                                || resp.status() == StatusCode::FORBIDDEN
                            {
                                rt.offline_reason = Some("auth_failed".to_string());
                            } else {
                                rt.offline_reason = Some("unreachable".to_string());
                            }
                        }
                        manager.emit_status(&app).await;
                        if resp.status() == StatusCode::UNAUTHORIZED {
                            match manager.refresh_tokens(&base_url, &current_token).await {
                                Ok(_) => {
                                    backoff_secs = 2;
                                    continue;
                                }
                                Err(PortusError::SessionRevoked(reason)) => {
                                    manager.enter_offline_auth_degraded(&app, reason).await;
                                    break;
                                }
                                Err(_) => {}
                            }
                        } else if resp.status() == StatusCode::FORBIDDEN {
                            manager
                                .enter_offline_auth_degraded(
                                    &app,
                                    "Your account or device access was revoked. Please sign in again.".to_string(),
                                )
                                .await;
                            break;
                        }
                    }
                    Err(_) => {
                        {
                            let mut rt = manager.runtime.write().await;
                            rt.ws_connected = false;
                            rt.offline = true;
                            if rt.offline_reason.is_none() {
                                rt.offline_reason = Some("unreachable".to_string());
                            }
                        }
                        manager.emit_status(&app).await;
                    }
                }

                if *rx.borrow() {
                    break;
                }
                tokio::select! {
                    _ = rx.changed() => break,
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                }
                backoff_secs = (backoff_secs * 2).min(SYNC_WS_MAX_BACKOFF_SECS);
            }
        });
    }

    pub async fn stop_ws_listener(&self) {
        let mut rt = self.runtime.write().await;
        if let Some(tx) = rt.ws_shutdown.take() {
            let _ = tx.send(true);
        }
        rt.ws_connected = false;
    }

    fn persist_auth_session(
        &self,
        base_url: &str,
        email: &str,
        device_name: &str,
        auth: &AuthResponse,
        sync_enc_key_b64: Option<&str>,
    ) -> Result<()> {
        self.storage.save_sync_kv("server_url", Some(base_url))?;
        self.storage.save_sync_kv("email", Some(email))?;
        self.storage.save_sync_kv("user_id", Some(&auth.user_id))?;
        self.storage
            .save_sync_kv("device_id", Some(&auth.device_id))?;
        self.storage
            .save_sync_kv("device_name", Some(device_name))?;
        self.storage
            .save_sync_kv("access_token", Some(&auth.access_token))?;
        self.storage
            .save_sync_kv("refresh_token", Some(&auth.refresh_token))?;
        self.storage.save_sync_kv(
            "role",
            auth.role
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        )?;
        self.storage.save_sync_kv(
            "display_name",
            auth.display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        )?;
        self.storage.save_sync_kv(
            "must_change_password",
            Some(if auth.must_change_password {
                "true"
            } else {
                "false"
            }),
        )?;
        if let Some(k) = sync_enc_key_b64 {
            self.storage.save_sync_kv("sync_enc_key_b64", Some(k))?;
        }
        Ok(())
    }

    pub async fn enter_offline_auth_degraded(&self, app: &AppHandle, reason: String) {
        self.stop_ws_listener().await;
        if self.storage.is_unlocked() {
            // Drop expired/revoked tokens while preserving local cached vault, server_url, email, and dirty edits.
            let _ = self.storage.save_sync_kv("access_token", None);
            let _ = self.storage.save_sync_kv("refresh_token", None);
        }
        {
            let mut rt = self.runtime.write().await;
            rt.syncing = false;
            rt.ws_connected = false;
            rt.offline = true;
            rt.offline_reason = Some("auth_failed".to_string());
            rt.last_error = Some(reason);
        }
        self.emit_status(app).await;
    }

    #[allow(dead_code)]
    pub async fn handle_session_revoked(&self, app: &AppHandle, reason: String) {
        self.stop_ws_listener().await;
        if self.storage.is_unlocked() {
            let _ = self.storage.clear_sync_credentials();
        }
        let _ = self
            .storage
            .set_relogin_required(true, Some(reason.clone()));
        let _ = self.storage.lock_vault();
        {
            let mut rt = self.runtime.write().await;
            rt.offline = true;
            rt.offline_reason = Some("auth_failed".to_string());
            rt.last_error = Some(reason.clone());
        }
        let _ = app.emit("auth:revoked", serde_json::json!({ "reason": reason }));
    }

    async fn refresh_tokens(&self, base_url: &str, failed_access_token: &str) -> Result<String> {
        let _guard = self.refresh_lock.lock().await;
        let creds = self.storage.load_sync_credentials()?;
        if let Some(current_access) = creds.access_token.as_deref().filter(|s| !s.is_empty()) {
            if !failed_access_token.is_empty() && current_access != failed_access_token {
                return Ok(current_access.to_string());
            }
        }
        let refresh_token = creds
            .refresh_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                PortusError::SessionRevoked(
                    "Refresh token missing; please sign in with your email and master password."
                        .into(),
                )
            })?;

        let url = format!("{base_url}/api/v1/auth/refresh");
        let resp = self
            .http
            .post(&url)
            .json(&RefreshRequest { refresh_token })
            .send()
            .await
            .map_err(|e| format_reqwest_error("Session refresh", &url, e))?;

        let status = resp.status();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            let preview = resp
                .text()
                .await
                .ok()
                .map(|t| collapse_preview(t.as_bytes(), 200))
                .unwrap_or_default();
            let msg = if preview.is_empty() {
                "This device session was revoked or expired. Please sign in with your email and master password.".to_string()
            } else {
                format!("Session revoked or expired ({preview}). Please sign in again.")
            };
            return Err(PortusError::SessionRevoked(msg));
        }

        let refreshed: RefreshResponse =
            decode_json_response(resp, "Session expired or device revoked").await?;
        self.storage
            .save_sync_kv("access_token", Some(&refreshed.access_token))?;
        self.storage
            .save_sync_kv("refresh_token", Some(&refreshed.refresh_token))?;
        Ok(refreshed.access_token)
    }

    async fn authed_json<B: Serialize, R: DeserializeOwned>(
        &self,
        method: Method,
        base_url: &str,
        path: &str,
        body: Option<&B>,
    ) -> Result<R> {
        let mut token = self
            .storage
            .load_sync_credentials()?
            .access_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;

        let url = format!("{base_url}{path}");
        let context = format!("Sync request ({path})");

        for attempt in 0..2 {
            let mut req = self.http.request(method.clone(), &url).bearer_auth(&token);
            if let Some(b) = body {
                req = req.json(b);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format_reqwest_error(&context, &url, e))?;
            if resp.status() == StatusCode::UNAUTHORIZED {
                if attempt == 0 {
                    token = self.refresh_tokens(base_url, &token).await?;
                    continue;
                }
                return Err(PortusError::SessionRevoked(
                    "Session expired or device revoked. Please sign in with your email and master password.".into(),
                ));
            }
            if resp.status() == StatusCode::FORBIDDEN && !path.starts_with("/api/v1/admin") {
                let status = resp.status();
                let final_url = resp.url().to_string();
                let txt = resp.text().await.unwrap_or_default();
                let preview = collapse_preview(txt.as_bytes(), 240);
                if txt.to_ascii_lowercase().contains("account is disabled") {
                    return Err(PortusError::SessionRevoked(
                        "Your account has been disabled by an administrator.".to_string(),
                    ));
                }
                let detail = if preview.is_empty() {
                    "<empty body>".to_string()
                } else {
                    preview
                };
                return Err(PortusError::Sync(format!(
                    "{context} failed ({status}) from {final_url}: {detail}"
                )));
            }
            return decode_json_response(resp, &context).await;
        }

        Err(PortusError::Sync(
            "Authentication failed after token refresh".into(),
        ))
    }

    async fn authed_empty(&self, method: Method, base_url: &str, path: &str) -> Result<()> {
        let mut token = self
            .storage
            .load_sync_credentials()?
            .access_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| PortusError::Sync("Not logged into sync server".into()))?;

        let url = format!("{base_url}{path}");
        let context = format!("Sync request ({path})");

        for attempt in 0..2 {
            let resp = self
                .http
                .request(method.clone(), &url)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(|e| format_reqwest_error(&context, &url, e))?;
            if resp.status() == StatusCode::UNAUTHORIZED {
                if attempt == 0 {
                    token = self.refresh_tokens(base_url, &token).await?;
                    continue;
                }
                return Err(PortusError::SessionRevoked(
                    "Session expired or device revoked. Please sign in with your email and master password.".into(),
                ));
            }
            if !resp.status().is_success() {
                let status = resp.status();
                let final_url = resp.url().to_string();
                let txt = resp.text().await.unwrap_or_default();
                if status == StatusCode::FORBIDDEN
                    && !path.starts_with("/api/v1/admin")
                    && txt.to_ascii_lowercase().contains("account is disabled")
                {
                    return Err(PortusError::SessionRevoked(
                        "Your account has been disabled by an administrator.".to_string(),
                    ));
                }
                let preview = collapse_preview(txt.as_bytes(), 240);
                return Err(PortusError::Sync(format!(
                    "{context} failed ({status}) from {final_url}: {preview}"
                )));
            }
            return Ok(());
        }

        Err(PortusError::Sync(
            "Authentication failed after token refresh".into(),
        ))
    }

    async fn set_last_error(&self, err: Option<String>) {
        let mut rt = self.runtime.write().await;
        match err {
            None => {
                rt.offline = false;
                rt.offline_reason = None;
                rt.last_error = None;
            }
            Some(msg) => {
                rt.offline = true;
                rt.offline_reason = Some(classify_sync_offline_reason(&msg).to_string());
                rt.last_error = Some(msg);
            }
        }
    }
}

fn classify_sync_offline_reason(message: &str) -> &'static str {
    let lower = message.to_ascii_lowercase();
    if lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("deadline exceeded")
        || lower.contains("abort")
    {
        return "timeout";
    }
    if lower.contains("401")
        || lower.contains("403")
        || lower.contains("unauthorized")
        || lower.contains("forbidden")
        || lower.contains("revoked")
        || lower.contains("session expired")
        || lower.contains("token expired")
        || lower.contains("authentication failed")
        || lower.contains("account is disabled")
    {
        return "auth_failed";
    }
    "unreachable"
}

fn format_reqwest_error(context: &str, url: &str, err: reqwest::Error) -> PortusError {
    let mut chain = vec![err.to_string()];
    let mut cur: Option<&(dyn StdError + 'static)> = StdError::source(&err);
    while let Some(src) = cur {
        let s = src.to_string();
        if chain.last() != Some(&s) {
            chain.push(s);
        }
        cur = src.source();
    }
    PortusError::Sync(format!(
        "{context} failed connecting to {url}: {}",
        chain.join(": ")
    ))
}

fn collapse_preview(bytes: &[u8], max_chars: usize) -> String {
    let lossy = String::from_utf8_lossy(bytes);
    let mut out = String::new();
    let mut last_space = false;
    for ch in lossy.trim().chars() {
        let mapped = if ch.is_whitespace() { ' ' } else { ch };
        if mapped == ' ' {
            if last_space || out.is_empty() {
                continue;
            }
            last_space = true;
        } else {
            last_space = false;
        }
        if out.chars().count() >= max_chars {
            out.push_str("...");
            break;
        }
        out.push(mapped);
    }
    out
}

fn parse_json_body<T: DeserializeOwned>(
    status: StatusCode,
    url: &str,
    content_type: &str,
    body: &[u8],
    context: &str,
) -> Result<T> {
    let ct_display = if content_type.trim().is_empty() {
        "<none>"
    } else {
        content_type.trim()
    };
    let preview = collapse_preview(body, 240);

    if !status.is_success() {
        let detail = if preview.is_empty() {
            "<empty body>".to_string()
        } else {
            preview
        };
        return Err(PortusError::Sync(format!(
            "{context} failed ({status}) from {url}: {detail}"
        )));
    }

    if preview.is_empty() {
        return Err(PortusError::Sync(format!(
            "{context} received an empty HTTP {status} response from {url}. Verify the Sync Server URL points to a running Portus server."
        )));
    }

    match serde_json::from_slice::<T>(body) {
        Ok(val) => Ok(val),
        Err(serde_err) => {
            let ct_lower = content_type.to_ascii_lowercase();
            let preview_lower = preview.to_ascii_lowercase();
            if ct_lower.contains("text/html")
                || ct_lower.contains("application/xhtml")
                || preview_lower.starts_with("<!doctype")
                || preview_lower.starts_with("<html")
                || preview_lower.starts_with("<?xml")
            {
                return Err(PortusError::Sync(format!(
                    "{context} expected JSON from {url} (HTTP {status}, content-type: {ct_display}), but received HTML. Check your Sync Server URL and reverse proxy (Caddy/Nginx) configuration."
                )));
            }
            Err(PortusError::Sync(format!(
                "{context} received invalid JSON from {url} (HTTP {status}, content-type: {ct_display}): {serde_err}. Body preview: {preview}"
            )))
        }
    }
}

async fn decode_json_response<T: DeserializeOwned>(
    resp: reqwest::Response,
    context: &str,
) -> Result<T> {
    let status = resp.status();
    let url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let body = resp
        .bytes()
        .await
        .map_err(|e| format_reqwest_error(context, &url, e))?;
    parse_json_body(status, &url, &content_type, &body, context)
}

async fn decode_optional_json_response(
    resp: reqwest::Response,
    context: &str,
) -> Result<serde_json::Value> {
    let status = resp.status();
    let url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let body = resp
        .bytes()
        .await
        .map_err(|e| format_reqwest_error(context, &url, e))?;
    if status == StatusCode::NO_CONTENT
        || (status.is_success() && collapse_preview(&body, 240).is_empty())
    {
        return Ok(serde_json::Value::Null);
    }
    parse_json_body(status, &url, &content_type, &body, context)
}

fn normalize_server_url(raw: &str) -> Result<String> {
    let mut s = raw.trim().trim_end_matches('/').to_string();
    if s.is_empty() {
        return Err(PortusError::InvalidInput(
            "Sync server URL cannot be empty (example: https://sync.example.com or http://192.168.1.10:8080)".into(),
        ));
    }

    loop {
        let lower = s.to_ascii_lowercase();
        if lower.ends_with("/health") {
            let new_len = s.len() - "/health".len();
            s.truncate(new_len);
        } else if lower.ends_with("/api/v1") {
            let new_len = s.len() - "/api/v1".len();
            s.truncate(new_len);
        } else {
            break;
        }
        s = s.trim_end_matches('/').to_string();
    }

    let lower = s.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(PortusError::InvalidInput(
            "Sync server URL must start with http:// or https:// (for example: http://192.168.1.10:8080 or https://sync.example.com)".into(),
        ));
    }

    if lower.starts_with("http://") && !s.starts_with("http://") {
        s = format!("http://{}", &s[7..]);
    } else if lower.starts_with("https://") && !s.starts_with("https://") {
        s = format!("https://{}", &s[8..]);
    }

    let host_part = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or("");
    if host_part.is_empty() {
        return Err(PortusError::InvalidInput(
            "Sync server URL must include a hostname or IP address (for example: http://192.168.1.10:8080 or https://sync.example.com)".into(),
        ));
    }

    Ok(s)
}

fn to_ws_url(http_url: &str) -> String {
    if let Some(rest) = http_url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = http_url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        http_url.to_string()
    }
}

fn resolve_device_name(provided: Option<&str>) -> String {
    if let Some(trimmed) = provided.map(str::trim).filter(|s| !s.is_empty()) {
        return trimmed.chars().take(64).collect();
    }
    default_device_name()
}

fn default_device_name() -> String {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return s.chars().take(64).collect();
                }
            }
        }
    }
    #[cfg(target_os = "android")]
    {
        let getprop = |prop: &str| -> String {
            std::process::Command::new("getprop")
                .arg(prop)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default()
        };
        let mfg = getprop("ro.product.manufacturer");
        let model = getprop("ro.product.model");
        let combined = match (mfg.is_empty(), model.is_empty()) {
            (false, false)
                if !model
                    .to_ascii_lowercase()
                    .starts_with(&mfg.to_ascii_lowercase()) =>
            {
                format!("{mfg} {model}")
            }
            (_, false) => model,
            _ => String::new(),
        };
        if !combined.is_empty() {
            return combined.chars().take(64).collect();
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(raw) = std::fs::read_to_string("/etc/hostname") {
            let s = raw.trim().to_string();
            if !s.is_empty() {
                return s.chars().take(64).collect();
            }
        }
    }
    let env_or_cmd = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                std::process::Command::new("hostname")
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .filter(|s| !s.is_empty())
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                None
            }
        });
    env_or_cmd
        .unwrap_or_else(|| format!("Portus-{}", std::env::consts::OS))
        .chars()
        .take(64)
        .collect()
}

fn os_version_string() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sync_url_and_ws_conversion() {
        assert_eq!(
            normalize_server_url("https://sync.example.com/").unwrap(),
            "https://sync.example.com"
        );
        assert_eq!(
            normalize_server_url("http://192.168.1.10:8080/health").unwrap(),
            "http://192.168.1.10:8080"
        );
        assert_eq!(
            normalize_server_url("http://192.168.1.10:8080/health/").unwrap(),
            "http://192.168.1.10:8080"
        );
        assert_eq!(
            normalize_server_url("https://sync.example.com/api/v1/").unwrap(),
            "https://sync.example.com"
        );
        assert_eq!(
            normalize_server_url("  HTTP://127.0.0.1:8080/API/V1/  ").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(normalize_server_url("ftp://bad").is_err());
        assert!(normalize_server_url("").is_err());
        assert!(normalize_server_url("https:///health").is_err());
        assert_eq!(
            to_ws_url("https://sync.example.com"),
            "wss://sync.example.com"
        );
        assert_eq!(to_ws_url("http://127.0.0.1:8080"), "ws://127.0.0.1:8080");
    }

    #[test]
    fn e2ee_sync_item_payload_roundtrip_with_aad() {
        let key = generate_random_bytes::<32>();
        let aad = b"host:h-123";
        let json = br#"{"id":"h-123","hostname":"10.0.0.5"}"#;
        let (ct, nonce) = encrypt_b64(&key, json, aad).unwrap();
        let pt = decrypt_b64(&key, &nonce, &ct, aad).unwrap();
        assert_eq!(pt, json);
        assert!(decrypt_b64(&key, &nonce, &ct, b"group:h-123").is_err());
    }

    #[test]
    fn parse_json_body_decodes_go_server_contract() {
        let health: ServerHealthResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/health",
            "application/json",
            br#"{"status":"ok","db":"sqlite"}"#,
            "Health",
        )
        .unwrap();
        assert_eq!(health.status, "ok");
        assert_eq!(health.db, "sqlite");

        let auth: AuthResponse = parse_json_body(
            StatusCode::CREATED,
            "http://127.0.0.1:8080/api/v1/auth/register",
            "application/json",
            br#"{"user_id":"u1","device_id":"d1","kdf_salt":"c2FsdA==","kdf_params":{"memory_kib":65536,"iterations":3,"parallelism":1},"access_token":"jwt","refresh_token":"ref","expires_in":900}"#,
            "Register",
        )
        .unwrap();
        assert_eq!(auth.user_id, "u1");
        assert_eq!(auth.kdf_params.memory_kib, 65536);

        let kdf: KdfParamsResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/api/v1/auth/kdf-params",
            "application/json",
            br#"{"kdf_salt":"c2FsdA==","kdf_params":{"memory_kib":65536,"iterations":3,"parallelism":1}}"#,
            "KDF",
        )
        .unwrap();
        assert_eq!(kdf.kdf_salt, "c2FsdA==");

        let devices: DevicesResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/api/v1/devices",
            "application/json",
            br#"{"devices":[{"id":"d1","name":"Laptop","platform":"linux","os_version":"linux-x86_64","app_version":"0.1.1","last_seen_at":"2026-12-13T13:59:16.808061378Z","created_at":"2026-12-13T13:59:16.571564546Z","revoked":false,"is_current":true}]}"#,
            "Devices",
        )
        .unwrap();
        assert_eq!(devices.devices.len(), 1);
        assert!(devices.devices[0].is_current);

        let push: SyncPushResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/api/v1/sync/push",
            "application/json",
            br#"{"accepted":["h1"],"conflicts":[],"server_cursor":1}"#,
            "Push",
        )
        .unwrap();
        assert_eq!(push.accepted, vec!["h1"]);
        assert_eq!(push.server_cursor, 1);

        let pull: SyncPullResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/api/v1/sync/pull",
            "application/json",
            br#"{"items":[{"id":"h1","item_type":"host","ciphertext":"Y2lwaGVy","nonce":"bm9uY2U=","version":1,"deleted":false,"updated_at":"2026-12-13T13:57:00.123456789Z","server_cursor":1}],"server_cursor":1,"has_more":false}"#,
            "Pull",
        )
        .unwrap();
        assert_eq!(pull.items.len(), 1);
        assert!(!pull.has_more);

        let refresh: RefreshResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/api/v1/auth/refresh",
            "application/json",
            br#"{"access_token":"jwt2","refresh_token":"ref2","expires_in":900}"#,
            "Refresh",
        )
        .unwrap();
        assert_eq!(refresh.access_token, "jwt2");
    }

    #[test]
    fn parse_json_body_reports_html_empty_and_malformed_diagnostics() {
        let empty_err = parse_json_body::<ServerHealthResponse>(
            StatusCode::OK,
            "https://sync.example.com/health",
            "application/json",
            b"   ",
            "Server health check",
        )
        .unwrap_err()
        .to_string();
        assert!(empty_err.contains("empty HTTP 200 OK"), "{empty_err}");

        let html_err = parse_json_body::<AuthResponse>(
            StatusCode::OK,
            "https://sync.example.com/api/v1/auth/login",
            "text/html; charset=utf-8",
            b"<!DOCTYPE html><html><body>Welcome to Nginx</body></html>",
            "Sync login",
        )
        .unwrap_err()
        .to_string();
        assert!(html_err.contains("received HTML"), "{html_err}");

        let bad_json_err = parse_json_body::<AuthResponse>(
            StatusCode::OK,
            "https://sync.example.com/api/v1/auth/login",
            "application/json",
            br#"{"unexpected":"shape"}"#,
            "Sync login",
        )
        .unwrap_err()
        .to_string();
        assert!(bad_json_err.contains("invalid JSON"), "{bad_json_err}");
        assert!(bad_json_err.contains("Body preview:"), "{bad_json_err}");

        let http_err = parse_json_body::<AuthResponse>(
            StatusCode::BAD_GATEWAY,
            "https://sync.example.com/api/v1/auth/login",
            "text/plain",
            b"upstream refused",
            "Sync login",
        )
        .unwrap_err()
        .to_string();
        assert!(http_err.contains("502 Bad Gateway"), "{http_err}");
        assert!(http_err.contains("upstream refused"), "{http_err}");
    }

    #[test]
    fn auth_response_and_sync_status_role_metadata_contract() {
        let auth: AuthResponse = parse_json_body(
            StatusCode::OK,
            "http://127.0.0.1:8080/api/v1/auth/login",
            "application/json",
            br#"{"user_id":"u1","device_id":"d1","email":"admin@portus.local","display_name":"Admin","role":"admin","must_change_password":true,"kdf_salt":"c2FsdA==","kdf_params":{"memory_kib":65536,"iterations":3,"parallelism":1},"access_token":"jwt","refresh_token":"ref","expires_in":900}"#,
            "Login",
        )
        .unwrap();
        assert_eq!(auth.role.as_deref(), Some("admin"));
        assert_eq!(auth.display_name.as_deref(), Some("Admin"));
        assert!(auth.must_change_password);

        let status = SyncStatus {
            configured: true,
            logged_in: true,
            server_url: Some("https://sync.example.com".to_string()),
            email: Some("admin@portus.local".to_string()),
            device_id: Some("d1".to_string()),
            device_name: Some("Laptop".to_string()),
            last_synced_at: None,
            server_cursor: 5,
            syncing: false,
            ws_connected: true,
            last_error: None,
            role: Some("admin".to_string()),
            display_name: Some("Admin".to_string()),
            must_change_password: true,
            offline: false,
            offline_reason: None,
            pending_changes: 0,
        };
        let serialized = serde_json::to_value(&status).unwrap();
        assert_eq!(serialized["role"], "admin");
        assert_eq!(serialized["displayName"], "Admin");
        assert_eq!(serialized["mustChangePassword"], true);
    }

    #[tokio::test]
    async fn api_request_handles_validation_200_204_empty_401_refresh_and_errors() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dir = std::env::temp_dir().join(format!("portus_sync_test_{}", uuid::Uuid::new_v4()));
        let storage = Arc::new(VaultStorage::new(dir.clone()).unwrap());
        storage.setup_vault("test-master-password").unwrap();
        let manager = SyncManager::new(storage.clone());

        // Invalid path / method checks before touching network
        let bad_path = manager
            .api_request("GET".into(), "/health".into(), None)
            .await
            .unwrap_err()
            .to_string();
        assert!(bad_path.contains("/api/v1/"), "{bad_path}");

        let bad_method = manager
            .api_request("BAD METHOD".into(), "/api/v1/admin/users".into(), None)
            .await
            .unwrap_err()
            .to_string();
        assert!(bad_method.contains("Invalid HTTP method"), "{bad_method}");

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");

        let req_count = Arc::new(AtomicUsize::new(0));
        let req_count_srv = req_count.clone();
        let server_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let counter = req_count_srv.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req_text = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req_text.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let path = parts.next().unwrap_or("");
                    let lower = req_text.to_ascii_lowercase();
                    let _ = counter.fetch_add(1, Ordering::SeqCst);

                    let response = match (method, path) {
                        ("GET", "/api/v1/auth/me") => {
                            if lower.contains("authorization: bearer token-1") {
                                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{\"error\":\"expired token\"}"
                                    .to_string()
                            } else if lower.contains("authorization: bearer token-2") {
                                let body = r#"{"id":"u1","email":"admin@portus.local","display_name":"Root Admin","role":"admin","must_change_password":false}"#;
                                format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                    body.len()
                                )
                            } else {
                                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                            }
                        }
                        ("POST", "/api/v1/auth/refresh") => {
                            let body = r#"{"access_token":"token-2","refresh_token":"refresh-2","expires_in":900}"#;
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            )
                        }
                        ("DELETE", "/api/v1/admin/users/u2") => {
                            "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".to_string()
                        }
                        ("POST", "/api/v1/admin/empty-ok") => {
                            "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                        }
                        ("POST", "/api/v1/auth/change-password") => {
                            "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".to_string()
                        }
                        ("GET", "/api/v1/admin/forbidden") => {
                            let body = r#"{"error":"admin privileges required"}"#;
                            format!(
                                "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            )
                        }
                        _ => {
                            "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nnot found".to_string()
                        }
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        storage.save_sync_kv("server_url", Some(&base_url)).unwrap();
        storage
            .save_sync_kv("email", Some("admin@portus.local"))
            .unwrap();
        storage
            .save_sync_kv("access_token", Some("token-1"))
            .unwrap();
        storage
            .save_sync_kv("refresh_token", Some("refresh-1"))
            .unwrap();
        storage
            .save_sync_kv("must_change_password", Some("true"))
            .unwrap();

        // 401 -> refresh -> retry succeeds and updates tokens + metadata
        let me = manager
            .api_request("get".into(), "/api/v1/auth/me".into(), None)
            .await
            .unwrap();
        assert_eq!(me["role"], "admin");
        assert_eq!(me["display_name"], "Root Admin");
        let creds = storage.load_sync_credentials().unwrap();
        assert_eq!(creds.access_token.as_deref(), Some("token-2"));
        assert_eq!(creds.refresh_token.as_deref(), Some("refresh-2"));
        assert_eq!(creds.role.as_deref(), Some("admin"));
        assert_eq!(creds.display_name.as_deref(), Some("Root Admin"));
        assert!(!creds.must_change_password);

        // 204 No Content -> Null
        let del = manager
            .api_request("DELETE".into(), "/api/v1/admin/users/u2".into(), None)
            .await
            .unwrap();
        assert_eq!(del, serde_json::Value::Null);

        // 200 empty body -> Null
        let empty_ok = manager
            .api_request(
                "POST".into(),
                "/api/v1/admin/empty-ok".into(),
                Some(serde_json::json!({})),
            )
            .await
            .unwrap();
        assert_eq!(empty_ok, serde_json::Value::Null);

        // change-password clears must_change_password
        storage
            .save_sync_kv("must_change_password", Some("true"))
            .unwrap();
        let cp = manager
            .api_request(
                "POST".into(),
                "/api/v1/auth/change-password".into(),
                Some(serde_json::json!({})),
            )
            .await
            .unwrap();
        assert_eq!(cp, serde_json::Value::Null);
        assert!(
            !storage
                .load_sync_credentials()
                .unwrap()
                .must_change_password
        );

        // 403 error surfaces message cleanly
        let err = manager
            .api_request("GET".into(), "/api/v1/admin/forbidden".into(), None)
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains("403 Forbidden"), "{err}");
        assert!(err.contains("admin privileges required"), "{err}");

        assert!(req_count.load(Ordering::SeqCst) >= 6);
        server_task.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn session_revoked_vs_sync_errors_and_device_name_detection() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dev_name = default_device_name();
        assert!(!dev_name.trim().is_empty());
        assert_eq!(
            resolve_device_name(Some("  My Custom Laptop  ")),
            "My Custom Laptop"
        );
        assert_eq!(resolve_device_name(None), dev_name);

        let dir =
            std::env::temp_dir().join(format!("portus_revoked_test_{}", uuid::Uuid::new_v4()));
        let storage = Arc::new(VaultStorage::new(dir.clone()).unwrap());
        storage.setup_vault("test-master-password").unwrap();
        let manager = SyncManager::new(storage.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");

        let server_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req_text = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req_text.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let path = parts.next().unwrap_or("");
                    let response = match (method, path) {
                        ("GET", "/api/v1/devices") => {
                            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{\"error\":\"device revoked\"}"
                        }
                        ("POST", "/api/v1/auth/refresh") => {
                            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{\"error\":\"device revoked\"}"
                        }
                        ("GET", "/api/v1/admin/users") => {
                            "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: 37\r\nConnection: close\r\n\r\n{\"error\":\"admin privileges required\"}"
                        }
                        _ => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        storage.save_sync_kv("server_url", Some(&base_url)).unwrap();
        storage
            .save_sync_kv("access_token", Some("stale-jwt"))
            .unwrap();
        storage
            .save_sync_kv("refresh_token", Some("revoked-rt"))
            .unwrap();

        // 401 + 401 refresh returns SessionRevoked (not plain Sync).
        let err = manager.list_devices().await.unwrap_err();
        assert!(
            matches!(err, PortusError::SessionRevoked(_)),
            "expected SessionRevoked, got: {err:?}"
        );

        // Admin 403 does not trigger SessionRevoked.
        let admin_err = manager
            .api_request("GET".into(), "/api/v1/admin/users".into(), None)
            .await
            .unwrap_err();
        assert!(
            matches!(admin_err, PortusError::Sync(_)),
            "expected plain Sync error for admin 403, got: {admin_err:?}"
        );

        server_task.abort();

        // Offline/network refused returns Sync, never SessionRevoked.
        storage
            .save_sync_kv("server_url", Some("http://127.0.0.1:9"))
            .unwrap();
        let net_err = manager.list_devices().await.unwrap_err();
        assert!(
            matches!(net_err, PortusError::Sync(_)),
            "expected Sync error when offline, got: {net_err:?}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn sync_cycle_pulls_interleaved_remote_items_without_cursor_skip() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dir = std::env::temp_dir().join(format!(
            "portus_sync_interleave_test_{}",
            uuid::Uuid::new_v4()
        ));
        let storage = Arc::new(VaultStorage::new(dir.clone()).unwrap());
        storage.setup_vault("test-master-password").unwrap();

        let enc_key = generate_random_bytes::<32>();
        let enc_key_b64 = B64.encode(enc_key);

        // Save local host (dirty = 1, version = 1) while local server_cursor is 1.
        let local_host = storage
            .host_save(crate::models::Host {
                id: "local-host-1".to_string(),
                name: "Local Added Host".to_string(),
                hostname: "10.10.0.1".to_string(),
                port: 22,
                username: "root".to_string(),
                group_id: None,
                tags: vec![],
                pinned: false,
                protocol: "ssh".to_string(),
                auth_type: "password".to_string(),
                password: Some("pw".to_string()),
                key_id: None,
                certificate: None,
                jump_host_id: None,
                proxy_type: "none".to_string(),
                proxy_host: None,
                proxy_port: None,
                proxy_username: None,
                proxy_password: None,
                agent_forwarding: false,
                keepalive_interval_secs: 30,
                auto_reconnect: true,
                notes: None,
                icon: None,
                created_at: String::new(),
                updated_at: String::new(),
            })
            .unwrap();

        // Prepare an encrypted remote host inserted by Device B at cursor 2.
        let remote_ts = Utc::now().to_rfc3339();
        let remote_host = crate::models::Host {
            id: "remote-host-2".to_string(),
            name: "Remote Added Host".to_string(),
            hostname: "10.10.0.2".to_string(),
            port: 2222,
            username: "ubuntu".to_string(),
            group_id: None,
            tags: vec!["prod".to_string()],
            pinned: true,
            protocol: "ssh".to_string(),
            auth_type: "password".to_string(),
            password: None,
            key_id: None,
            certificate: None,
            jump_host_id: None,
            proxy_type: "none".to_string(),
            proxy_host: None,
            proxy_port: None,
            proxy_username: None,
            proxy_password: None,
            agent_forwarding: false,
            keepalive_interval_secs: 30,
            auto_reconnect: true,
            notes: None,
            icon: None,
            created_at: remote_ts.clone(),
            updated_at: remote_ts.clone(),
        };
        let (remote_ct, remote_nonce) = encrypt_b64(
            &enc_key,
            serde_json::to_string(&remote_host).unwrap().as_bytes(),
            b"host:remote-host-2",
        )
        .unwrap();
        let (local_ct, local_nonce) = encrypt_b64(
            &enc_key,
            serde_json::to_string(&local_host).unwrap().as_bytes(),
            b"host:local-host-1",
        )
        .unwrap();

        let pull_items_json = serde_json::json!({
            "items": [
                {
                    "id": "remote-host-2",
                    "item_type": "host",
                    "ciphertext": remote_ct,
                    "nonce": remote_nonce,
                    "version": 1,
                    "deleted": false,
                    "updated_at": remote_ts,
                    "server_cursor": 2
                },
                {
                    "id": "local-host-1",
                    "item_type": "host",
                    "ciphertext": local_ct,
                    "nonce": local_nonce,
                    "version": 1,
                    "deleted": false,
                    "updated_at": local_host.updated_at,
                    "server_cursor": 3
                }
            ],
            "server_cursor": 3,
            "has_more": false
        })
        .to_string();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");

        let seen_since_1 = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen_since_1_srv = seen_since_1.clone();

        let server_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let pull_body = pull_items_json.clone();
                let seen_flag = seen_since_1_srv.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 16384];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req_text = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req_text.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let path = parts.next().unwrap_or("");

                    let response = match method {
                        "POST" if path == "/api/v1/sync/push" => {
                            // Device B took cursor 2 earlier, so Device A's single-item push lands at cursor 3.
                            let body = r#"{"accepted":["local-host-1"],"conflicts":[],"server_cursor":3}"#;
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            )
                        }
                        "GET" if path.starts_with("/api/v1/sync/pull?since=1") => {
                            seen_flag.store(true, std::sync::atomic::Ordering::SeqCst);
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{pull_body}",
                                pull_body.len()
                            )
                        }
                        "GET" if path.starts_with("/api/v1/sync/pull") => {
                            let body = r#"{"items":[],"server_cursor":3,"has_more":false}"#;
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            )
                        }
                        _ => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        storage.save_sync_kv("server_url", Some(&base_url)).unwrap();
        storage
            .save_sync_kv("email", Some("sync@example.com"))
            .unwrap();
        storage
            .save_sync_kv("access_token", Some("jwt-ok"))
            .unwrap();
        storage
            .save_sync_kv("refresh_token", Some("rt-ok"))
            .unwrap();
        storage.save_sync_kv("server_cursor", Some("1")).unwrap();
        storage
            .save_sync_kv("sync_enc_key_b64", Some(&enc_key_b64))
            .unwrap();

        let manager = SyncManager::new(storage.clone());
        let res = manager.run_sync_cycle_without_events().await.unwrap();

        assert!(
            seen_since_1.load(std::sync::atomic::Ordering::SeqCst),
            "client must pull from old cursor 1 when push server_cursor jumps past +pushed_count"
        );
        assert_eq!(res.pushed, 1);
        assert_eq!(res.pulled, 1); // remote-host-2 counted, echoed local-host-1 deduplicated
        assert_eq!(res.server_cursor, 3);
        let hosts = storage.host_list().unwrap();
        assert_eq!(hosts.len(), 2);
        assert!(hosts.iter().any(|h| h.id == "remote-host-2"));

        server_task.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn concurrent_refresh_tokens_uses_single_flight_lock() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dir = std::env::temp_dir().join(format!(
            "portus_sync_refresh_lock_test_{}",
            uuid::Uuid::new_v4()
        ));
        let storage = Arc::new(VaultStorage::new(dir.clone()).unwrap());
        storage.setup_vault("test-master-password").unwrap();
        storage
            .save_sync_kv("access_token", Some("old-jwt"))
            .unwrap();
        storage
            .save_sync_kv("refresh_token", Some("single-use-rt-1"))
            .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");

        let refresh_calls = Arc::new(AtomicUsize::new(0));
        let refresh_calls_srv = refresh_calls.clone();

        let server_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let calls = refresh_calls_srv.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let response = if first_line.starts_with("POST /api/v1/auth/refresh ") {
                        let count = calls.fetch_add(1, Ordering::SeqCst) + 1;
                        tokio::time::sleep(Duration::from_millis(80)).await;
                        if count == 1 {
                            let body = r#"{"access_token":"new-jwt-1","refresh_token":"single-use-rt-2","expires_in":2592000}"#;
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            )
                        } else {
                            let body = r#"{"error":"invalid or expired refresh token"}"#;
                            format!(
                                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            )
                        }
                    } else {
                        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            .to_string()
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        let manager = Arc::new(SyncManager::new(storage.clone()));
        let (r1, r2) = tokio::join!(
            manager.refresh_tokens(&base_url, "old-jwt"),
            manager.refresh_tokens(&base_url, "old-jwt")
        );

        assert_eq!(r1.unwrap(), "new-jwt-1");
        assert_eq!(r2.unwrap(), "new-jwt-1");
        assert_eq!(
            refresh_calls.load(Ordering::SeqCst),
            1,
            "concurrent refresh callers sharing old access token must only hit /refresh once"
        );

        let creds = storage.load_sync_credentials().unwrap();
        assert_eq!(creds.access_token.as_deref(), Some("new-jwt-1"));
        assert_eq!(creds.refresh_token.as_deref(), Some("single-use-rt-2"));

        server_task.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
