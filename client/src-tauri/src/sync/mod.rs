use std::{error::Error as StdError, sync::Arc, time::Duration};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Utc;
use futures_util::StreamExt;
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

#[derive(Default)]
struct SyncRuntime {
    syncing: bool,
    ws_connected: bool,
    last_error: Option<String>,
    ws_shutdown: Option<watch::Sender<bool>>,
}

pub struct SyncManager {
    http: reqwest::Client,
    storage: Arc<VaultStorage>,
    runtime: Arc<RwLock<SyncRuntime>>,
    sync_lock: Arc<Mutex<()>>,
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
        }
    }

    pub async fn status(&self) -> Result<SyncStatus> {
        let rt = self.runtime.read().await;
        if !self.storage.is_unlocked() {
            return Ok(SyncStatus {
                configured: false,
                logged_in: false,
                server_url: None,
                email: None,
                device_id: None,
                device_name: None,
                last_synced_at: None,
                server_cursor: 0,
                syncing: false,
                ws_connected: false,
                last_error: rt.last_error.clone(),
            });
        }

        let creds = self.storage.load_sync_credentials()?;
        let configured = creds.server_url.as_deref().is_some_and(|s| !s.is_empty());
        let logged_in = configured && creds.access_token.as_deref().is_some_and(|s| !s.is_empty());

        Ok(SyncStatus {
            configured,
            logged_in,
            server_url: creds.server_url,
            email: creds.email,
            device_id: creds.device_id,
            device_name: creds.device_name,
            last_synced_at: creds.last_synced_at,
            server_cursor: creds.server_cursor,
            syncing: rt.syncing,
            ws_connected: rt.ws_connected,
            last_error: rt.last_error.clone(),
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
        device_name: String,
    ) -> Result<SyncStatus> {
        let base_url = normalize_server_url(&server_url)?;
        let email = email.trim().to_lowercase();
        let dev_name = if device_name.trim().is_empty() {
            default_device_name()
        } else {
            device_name.trim().to_string()
        };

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
        device_name: String,
    ) -> Result<SyncStatus> {
        let base_url = normalize_server_url(&server_url)?;
        let email = email.trim().to_lowercase();
        let dev_name = if device_name.trim().is_empty() {
            default_device_name()
        } else {
            device_name.trim().to_string()
        };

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

        // 4. Initialize or unlock local vault
        if !self.storage.is_initialized() {
            self.storage.setup_with_server_kdf(
                auth.kdf_salt.clone(),
                auth.kdf_params.clone(),
                keys.clone(),
            )?;
        } else if !self.storage.is_unlocked() {
            self.storage.unlock_vault(&master_password)?;
        }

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
        self.set_last_error(None).await;
        self.status().await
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

        let res = self.perform_sync_cycle(&app).await;

        {
            let mut rt = self.runtime.write().await;
            rt.syncing = false;
            if let Err(ref e) = res {
                rt.last_error = Some(e.to_string());
            }
        }

        res
    }

    async fn perform_sync_cycle(&self, app: &AppHandle) -> Result<SyncResult> {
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

        // 1. Push dirty local items
        let dirty_items = self.storage.get_dirty_items()?;
        if !dirty_items.is_empty() {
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

            pushed_count = push_resp.accepted.len();
            self.storage
                .mark_synced(&pushed_meta, &push_resp.accepted)?;

            for conflict in push_resp.conflicts {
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
                if self.storage.apply_remote_item(
                    &conflict.item_type,
                    &conflict.id,
                    plaintext.as_deref(),
                    conflict.version,
                    conflict.deleted,
                    &conflict.updated_at,
                )? {
                    conflicts_resolved += 1;
                }
            }
            if push_resp.server_cursor > server_cursor {
                server_cursor = push_resp.server_cursor;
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
        let _ = app.emit("sync:updated", result.clone());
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
            let mut backoff_secs = 2u64;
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
                        backoff_secs = 2;
                        {
                            let mut rt = manager.runtime.write().await;
                            rt.ws_connected = true;
                        }
                        loop {
                            tokio::select! {
                                _ = rx.changed() => {
                                    break;
                                }
                                frame = ws_stream.next() => {
                                    match frame {
                                        Some(Ok(Message::Text(text))) => {
                                            if let Ok(msg) = serde_json::from_str::<WsSyncAvailableMessage>(&text) {
                                                if msg.msg_type == "sync_available" && msg.from_device_id != own_device_id {
                                                    let _ = manager.sync_now(app.clone()).await;
                                                }
                                            }
                                        }
                                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                                        _ => {}
                                    }
                                }
                            }
                        }
                        let mut rt = manager.runtime.write().await;
                        rt.ws_connected = false;
                    }
                    Err(_) => {
                        let mut rt = manager.runtime.write().await;
                        rt.ws_connected = false;
                    }
                }

                if *rx.borrow() {
                    break;
                }
                tokio::select! {
                    _ = rx.changed() => break,
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                }
                backoff_secs = (backoff_secs * 2).min(60);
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
        if let Some(k) = sync_enc_key_b64 {
            self.storage.save_sync_kv("sync_enc_key_b64", Some(k))?;
        }
        Ok(())
    }

    async fn refresh_tokens(&self, base_url: &str) -> Result<String> {
        let creds = self.storage.load_sync_credentials()?;
        let refresh_token = creds
            .refresh_token
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                PortusError::Sync("Refresh token missing; please sign in again".into())
            })?;

        let url = format!("{base_url}/api/v1/auth/refresh");
        let resp = self
            .http
            .post(&url)
            .json(&RefreshRequest { refresh_token })
            .send()
            .await
            .map_err(|e| format_reqwest_error("Session refresh", &url, e))?;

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
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                token = self.refresh_tokens(base_url).await?;
                continue;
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
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                token = self.refresh_tokens(base_url).await?;
                continue;
            }
            if !resp.status().is_success() {
                let status = resp.status();
                let final_url = resp.url().to_string();
                let txt = resp.text().await.unwrap_or_default();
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
        self.runtime.write().await.last_error = err;
    }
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

fn default_device_name() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| format!("Portus-{}", std::env::consts::OS))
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
}
