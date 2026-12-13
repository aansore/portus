use std::{sync::Arc, time::Duration};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Utc;
use futures_util::StreamExt;
use reqwest::{Method, StatusCode};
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
        LoginRequest, RefreshRequest, RefreshResponse, RegisterRequest, SyncDevice,
        SyncPullResponse, SyncPushItem, SyncPushRequest, SyncPushResponse, SyncResult, SyncStatus,
        WsSyncAvailableMessage,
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

        let resp = self
            .http
            .post(format!("{base_url}/api/v1/auth/register"))
            .json(&payload)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let msg = format!("Registration failed ({status}): {body}");
            self.set_last_error(Some(msg.clone())).await;
            return Err(PortusError::Sync(msg));
        }

        let auth: AuthResponse = resp.json().await?;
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
        let kdf_resp = self
            .http
            .post(format!("{base_url}/api/v1/auth/kdf-params"))
            .json(&KdfParamsRequest {
                email: email.clone(),
            })
            .send()
            .await?;
        if !kdf_resp.status().is_success() {
            let status = kdf_resp.status();
            let body = kdf_resp.text().await.unwrap_or_default();
            let msg = format!("Failed to fetch KDF parameters ({status}): {body}");
            self.set_last_error(Some(msg.clone())).await;
            return Err(PortusError::Sync(msg));
        }
        let kdf: KdfParamsResponse = kdf_resp.json().await?;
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
        let login_resp = self
            .http
            .post(format!("{base_url}/api/v1/auth/login"))
            .json(&login_req)
            .send()
            .await?;

        if !login_resp.status().is_success() {
            let status = login_resp.status();
            let body = login_resp.text().await.unwrap_or_default();
            let msg = format!("Sync login failed ({status}): {body}");
            self.set_last_error(Some(msg.clone())).await;
            return Err(PortusError::Sync(msg));
        }
        let auth: AuthResponse = login_resp.json().await?;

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

        let resp = self
            .http
            .post(format!("{base_url}/api/v1/auth/refresh"))
            .json(&RefreshRequest { refresh_token })
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(PortusError::Sync(format!(
                "Session expired or device revoked ({status}): {body}"
            )));
        }

        let refreshed: RefreshResponse = resp.json().await?;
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

        for attempt in 0..2 {
            let mut req = self
                .http
                .request(method.clone(), format!("{base_url}{path}"))
                .bearer_auth(&token);
            if let Some(b) = body {
                req = req.json(b);
            }
            let resp = req.send().await?;
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                token = self.refresh_tokens(base_url).await?;
                continue;
            }
            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(PortusError::Sync(format!(
                    "Sync server error ({status}) on {path}: {txt}"
                )));
            }
            return Ok(resp.json::<R>().await?);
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

        for attempt in 0..2 {
            let resp = self
                .http
                .request(method.clone(), format!("{base_url}{path}"))
                .bearer_auth(&token)
                .send()
                .await?;
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                token = self.refresh_tokens(base_url).await?;
                continue;
            }
            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(PortusError::Sync(format!(
                    "Sync server error ({status}) on {path}: {txt}"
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

fn normalize_server_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(PortusError::InvalidInput(
            "Sync server URL cannot be empty".into(),
        ));
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(PortusError::InvalidInput(
            "Sync server URL must start with http:// or https://".into(),
        ));
    }
    Ok(trimmed.to_string())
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
            normalize_server_url("https://sync.portus.local/").unwrap(),
            "https://sync.portus.local"
        );
        assert!(normalize_server_url("ftp://bad").is_err());
        assert_eq!(
            to_ws_url("https://sync.portus.local"),
            "wss://sync.portus.local"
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
}
