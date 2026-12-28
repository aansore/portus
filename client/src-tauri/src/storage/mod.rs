pub mod ssh_config;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    crypto::{
        decrypt_b64, derive_subkeys, derive_vault_keys, encrypt_b64, generate_random_bytes,
        inspect_private_key, DerivedVaultKeys,
    },
    error::{PortusError, Result},
    models::{
        AppSettings, ConnectionHistory, Host, HostGroup, KdfParams, PortForwardRule, Snippet,
        SshConfigImportResult, SshKey, VaultImportBundle, VaultImportReport, VaultStatus,
    },
};

const VAULT_META_FILE: &str = "vault_meta.json";
const VAULT_DB_FILE: &str = "vault.db";
const CLIENT_PREFS_FILE: &str = "client_prefs.json";
const SESSION_WRAP_KEY_FILE: &str = ".session_wrap_key";
const CANARY_PLAINTEXT: &[u8] = b"portus-vault-canary-v1";
const CANARY_AAD: &[u8] = b"vault-canary";
const SESSION_WRAP_AAD: &[u8] = b"portus-session-wrap-v1";
pub const MAX_CONNECTION_HISTORY_ITEMS: usize = 15;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultMeta {
    kdf_salt_b64: String,
    kdf_params: KdfParams,
    canary_nonce_b64: String,
    canary_ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WrappedSessionKey {
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ClientPrefs {
    #[serde(default)]
    saved_server_url: Option<String>,
    /// None = Never lock (stay unlocked across restarts); Some(0) = Lock on exit; Some(n) = idle timeout in minutes.
    #[serde(default)]
    lock_timeout_minutes: Option<i64>,
    #[serde(default)]
    last_activity_at: Option<String>,
    #[serde(default)]
    relogin_required: bool,
    #[serde(default)]
    relogin_reason: Option<String>,
    #[serde(default)]
    wrapped_master_key: Option<WrappedSessionKey>,
}

#[derive(Debug, Clone)]
pub struct LocalSyncRecord {
    pub id: String,
    pub item_type: String,
    pub plaintext_json: String,
    pub version: i64,
    pub deleted: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default)]
pub struct StoredSyncCredentials {
    pub server_url: Option<String>,
    pub email: Option<String>,
    pub user_id: Option<String>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub server_cursor: i64,
    pub last_synced_at: Option<String>,
    pub sync_enc_key_b64: Option<String>,
    pub role: Option<String>,
    pub display_name: Option<String>,
    pub must_change_password: bool,
}

struct VaultInner {
    keys: Option<DerivedVaultKeys>,
    conn: Option<Connection>,
}

pub struct VaultStorage {
    data_dir: PathBuf,
    inner: Mutex<VaultInner>,
    prefs_lock: Mutex<()>,
}

impl VaultStorage {
    pub fn new(data_dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&data_dir)?;
        Ok(Self {
            data_dir,
            inner: Mutex::new(VaultInner {
                keys: None,
                conn: None,
            }),
            prefs_lock: Mutex::new(()),
        })
    }

    pub fn data_dir(&self) -> &std::path::Path {
        &self.data_dir
    }

    fn meta_path(&self) -> PathBuf {
        self.data_dir.join(VAULT_META_FILE)
    }

    fn db_path(&self) -> PathBuf {
        self.data_dir.join(VAULT_DB_FILE)
    }

    fn prefs_path(&self) -> PathBuf {
        self.data_dir.join(CLIENT_PREFS_FILE)
    }

    fn session_wrap_key_path(&self) -> PathBuf {
        self.data_dir.join(SESSION_WRAP_KEY_FILE)
    }

    fn read_meta(&self) -> Result<Option<VaultMeta>> {
        let p = self.meta_path();
        if !p.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&p)?;
        let meta: VaultMeta = serde_json::from_str(&raw)?;
        Ok(Some(meta))
    }

    fn write_meta(&self, meta: &VaultMeta) -> Result<()> {
        let raw = serde_json::to_string_pretty(meta)?;
        fs::write(self.meta_path(), raw)?;
        Ok(())
    }

    fn read_prefs_unlocked(&self) -> ClientPrefs {
        let p = self.prefs_path();
        if !p.exists() {
            return ClientPrefs::default();
        }
        match fs::read_to_string(&p) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            Err(_) => ClientPrefs::default(),
        }
    }

    fn write_prefs_unlocked(&self, prefs: &ClientPrefs) -> Result<()> {
        let raw = serde_json::to_string_pretty(prefs)?;
        let target = self.prefs_path();
        let tmp = self.data_dir.join(format!("{CLIENT_PREFS_FILE}.tmp"));
        fs::write(&tmp, raw)?;
        set_restrictive_permissions(&tmp);
        fs::rename(&tmp, &target)?;
        set_restrictive_permissions(&target);
        Ok(())
    }

    fn get_or_create_session_wrap_key_unlocked(&self) -> Result<[u8; 32]> {
        if let Some(existing) = self.read_session_wrap_key_unlocked() {
            return Ok(existing);
        }
        let key = generate_random_bytes::<32>();
        let path = self.session_wrap_key_path();
        let tmp = self.data_dir.join(format!("{SESSION_WRAP_KEY_FILE}.tmp"));
        fs::write(&tmp, key)?;
        set_restrictive_permissions(&tmp);
        fs::rename(&tmp, &path)?;
        set_restrictive_permissions(&path);
        Ok(key)
    }

    fn read_session_wrap_key_unlocked(&self) -> Option<[u8; 32]> {
        let bytes = fs::read(self.session_wrap_key_path()).ok()?;
        if bytes.len() != 32 {
            return None;
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&bytes);
        Some(key)
    }

    fn delete_session_wrap_key_unlocked(&self) {
        let p = self.session_wrap_key_path();
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }

    pub fn is_initialized(&self) -> bool {
        self.meta_path().exists()
    }

    pub fn is_unlocked(&self) -> bool {
        let guard = self.inner.lock().expect("vault mutex poisoned");
        guard.keys.is_some() && guard.conn.is_some()
    }

    pub fn vault_status(&self) -> Result<VaultStatus> {
        let meta = self.read_meta()?;
        let unlocked = self.is_unlocked();
        let prefs = {
            let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
            self.read_prefs_unlocked()
        };
        Ok(VaultStatus {
            initialized: meta.is_some(),
            unlocked,
            saved_server_url: prefs.saved_server_url,
            lock_timeout_minutes: prefs.lock_timeout_minutes,
            relogin_required: prefs.relogin_required,
            relogin_reason: prefs.relogin_reason,
            session_expires_at: None,
        })
    }

    pub fn saved_server_url(&self) -> Option<String> {
        let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
        self.read_prefs_unlocked()
            .saved_server_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub fn save_server_url(&self, url: &str) -> Result<()> {
        let trimmed = url.trim().trim_end_matches('/').to_string();
        if trimmed.is_empty() {
            return Ok(());
        }
        let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
        let mut prefs = self.read_prefs_unlocked();
        prefs.saved_server_url = Some(trimmed);
        self.write_prefs_unlocked(&prefs)
    }

    pub fn set_lock_timeout_minutes(&self, minutes: Option<i64>) -> Result<VaultStatus> {
        let normalized = minutes.map(|m| if m <= 0 { 0 } else { m });
        {
            let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
            let mut prefs = self.read_prefs_unlocked();
            prefs.lock_timeout_minutes = normalized;
            if normalized == Some(0) {
                prefs.wrapped_master_key = None;
                self.delete_session_wrap_key_unlocked();
            } else {
                prefs.last_activity_at = Some(Utc::now().to_rfc3339());
            }
            self.write_prefs_unlocked(&prefs)?;
        }
        if normalized != Some(0) && self.is_unlocked() {
            self.cache_unlocked_master_key()?;
        }
        self.vault_status()
    }

    pub fn touch_activity(&self) -> Result<()> {
        let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
        let mut prefs = self.read_prefs_unlocked();
        prefs.last_activity_at = Some(Utc::now().to_rfc3339());
        self.write_prefs_unlocked(&prefs)
    }

    pub fn set_relogin_required(&self, required: bool, reason: Option<String>) -> Result<()> {
        let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
        let mut prefs = self.read_prefs_unlocked();
        prefs.relogin_required = required;
        prefs.relogin_reason = if required { reason } else { None };
        if required {
            prefs.wrapped_master_key = None;
            self.delete_session_wrap_key_unlocked();
        }
        self.write_prefs_unlocked(&prefs)
    }

    pub fn cache_unlocked_master_key(&self) -> Result<()> {
        let master_key = {
            let guard = self.inner.lock().expect("vault mutex poisoned");
            match guard.keys.as_ref() {
                Some(k) if guard.conn.is_some() => Some(k.master_key),
                _ => None,
            }
        };
        let Some(master_key) = master_key else {
            return Ok(());
        };

        let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
        let mut prefs = self.read_prefs_unlocked();
        if prefs.relogin_required || prefs.lock_timeout_minutes == Some(0) {
            return Ok(());
        }
        let wrap_key = self.get_or_create_session_wrap_key_unlocked()?;
        let (ciphertext_b64, nonce_b64) = encrypt_b64(&wrap_key, &master_key, SESSION_WRAP_AAD)?;
        prefs.wrapped_master_key = Some(WrappedSessionKey {
            nonce_b64,
            ciphertext_b64,
        });
        prefs.last_activity_at = Some(Utc::now().to_rfc3339());
        self.write_prefs_unlocked(&prefs)
    }

    pub fn clear_cached_session_key(&self) -> Result<()> {
        let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
        let mut prefs = self.read_prefs_unlocked();
        prefs.wrapped_master_key = None;
        self.delete_session_wrap_key_unlocked();
        self.write_prefs_unlocked(&prefs)
    }

    pub fn try_auto_unlock(&self) -> Result<VaultStatus> {
        if self.is_unlocked() {
            let _ = self.touch_activity();
            return self.vault_status();
        }
        let Some(meta) = self.read_meta()? else {
            return self.vault_status();
        };

        let master_key_opt: Option<[u8; 32]> = {
            let _guard = self.prefs_lock.lock().expect("prefs mutex poisoned");
            let mut prefs = self.read_prefs_unlocked();
            if prefs.relogin_required || prefs.lock_timeout_minutes == Some(0) {
                if prefs.wrapped_master_key.is_some() {
                    prefs.wrapped_master_key = None;
                    self.delete_session_wrap_key_unlocked();
                    let _ = self.write_prefs_unlocked(&prefs);
                }
                None
            } else {
                let expired = match prefs.lock_timeout_minutes {
                    None => false,
                    Some(mins) if mins <= 0 => true,
                    Some(mins) => match prefs.last_activity_at.as_deref() {
                        None => true,
                        Some(ts) => match DateTime::parse_from_rfc3339(ts) {
                            Ok(dt) => {
                                Utc::now().signed_duration_since(dt.with_timezone(&Utc))
                                    >= chrono::Duration::minutes(mins)
                            }
                            Err(_) => true,
                        },
                    },
                };

                if expired {
                    prefs.wrapped_master_key = None;
                    self.delete_session_wrap_key_unlocked();
                    let _ = self.write_prefs_unlocked(&prefs);
                    None
                } else if let (Some(wrapped), Some(wrap_key)) = (
                    prefs.wrapped_master_key.clone(),
                    self.read_session_wrap_key_unlocked(),
                ) {
                    match decrypt_b64(
                        &wrap_key,
                        &wrapped.nonce_b64,
                        &wrapped.ciphertext_b64,
                        SESSION_WRAP_AAD,
                    ) {
                        Ok(pt) if pt.len() == 32 => {
                            let mut arr = [0u8; 32];
                            arr.copy_from_slice(&pt);
                            Some(arr)
                        }
                        _ => {
                            prefs.wrapped_master_key = None;
                            self.delete_session_wrap_key_unlocked();
                            let _ = self.write_prefs_unlocked(&prefs);
                            None
                        }
                    }
                } else {
                    None
                }
            }
        };

        let Some(master_key) = master_key_opt else {
            return self.vault_status();
        };

        let keys = derive_subkeys(&master_key)?;
        if self.verify_and_open(meta, keys).is_err() {
            let _ = self.clear_cached_session_key();
            return self.vault_status();
        }
        let _ = self.touch_activity();
        self.vault_status()
    }

    pub fn setup_vault(&self, master_password: &str) -> Result<VaultStatus> {
        if master_password.chars().count() < 4 {
            return Err(PortusError::InvalidInput(
                "Master password must be at least 4 characters.".to_string(),
            ));
        }
        if self.is_initialized() {
            return Err(PortusError::VaultAlreadyInitialized);
        }

        let salt = generate_random_bytes::<16>();
        let kdf_params = KdfParams::default();
        let keys = derive_vault_keys(master_password, &salt, &kdf_params)?;
        self.initialize_with_keys(B64.encode(salt), kdf_params, keys)
    }

    pub fn setup_with_server_kdf(
        &self,
        kdf_salt_b64: String,
        kdf_params: KdfParams,
        keys: DerivedVaultKeys,
    ) -> Result<VaultStatus> {
        if self.is_initialized() {
            return Err(PortusError::VaultAlreadyInitialized);
        }
        self.initialize_with_keys(kdf_salt_b64, kdf_params, keys)
    }

    pub fn reset_vault_and_setup_with_server_kdf(
        &self,
        kdf_salt_b64: String,
        kdf_params: KdfParams,
        keys: DerivedVaultKeys,
    ) -> Result<VaultStatus> {
        {
            let mut guard = self.inner.lock().expect("vault mutex poisoned");
            guard.keys = None;
            guard.conn = None;
        }
        for p in [
            self.db_path(),
            self.data_dir.join(format!("{VAULT_DB_FILE}-wal")),
            self.data_dir.join(format!("{VAULT_DB_FILE}-shm")),
            self.meta_path(),
        ] {
            if p.exists() {
                let _ = fs::remove_file(p);
            }
        }
        let _ = self.clear_cached_session_key();
        self.initialize_with_keys(kdf_salt_b64, kdf_params, keys)
    }

    fn initialize_with_keys(
        &self,
        kdf_salt_b64: String,
        kdf_params: KdfParams,
        keys: DerivedVaultKeys,
    ) -> Result<VaultStatus> {
        let (canary_ciphertext_b64, canary_nonce_b64) =
            encrypt_b64(&keys.sync_enc_key, CANARY_PLAINTEXT, CANARY_AAD)?;
        let meta = VaultMeta {
            kdf_salt_b64,
            kdf_params,
            canary_nonce_b64,
            canary_ciphertext_b64,
        };

        let conn = open_sqlcipher_db(&self.db_path(), &keys)?;
        self.write_meta(&meta)?;

        {
            let mut guard = self.inner.lock().expect("vault mutex poisoned");
            guard.keys = Some(keys);
            guard.conn = Some(conn);
        }

        let _ = self.cache_unlocked_master_key();
        self.vault_status()
    }

    pub fn unlock_vault(&self, master_password: &str) -> Result<VaultStatus> {
        let meta = self.read_meta()?.ok_or(PortusError::VaultNotInitialized)?;
        let salt = B64
            .decode(&meta.kdf_salt_b64)
            .map_err(|e| PortusError::Storage(format!("Invalid vault salt: {e}")))?;

        let keys = derive_vault_keys(master_password, &salt, &meta.kdf_params)?;
        self.verify_and_open(meta, keys)?;
        let _ = self.cache_unlocked_master_key();
        self.vault_status()
    }

    pub fn verify_master_password_and_get_kdf(
        &self,
        master_password: &str,
    ) -> Result<(String, KdfParams, DerivedVaultKeys)> {
        let meta = self.read_meta()?.ok_or(PortusError::VaultNotInitialized)?;
        let salt = B64
            .decode(&meta.kdf_salt_b64)
            .map_err(|e| PortusError::Storage(format!("Invalid vault salt: {e}")))?;
        let keys = derive_vault_keys(master_password, &salt, &meta.kdf_params)?;
        let pt = decrypt_b64(
            &keys.sync_enc_key,
            &meta.canary_nonce_b64,
            &meta.canary_ciphertext_b64,
            CANARY_AAD,
        )
        .map_err(|_| PortusError::InvalidMasterPassword)?;
        if pt.as_slice() != CANARY_PLAINTEXT {
            return Err(PortusError::InvalidMasterPassword);
        }
        Ok((meta.kdf_salt_b64, meta.kdf_params, keys))
    }

    fn verify_and_open(&self, meta: VaultMeta, keys: DerivedVaultKeys) -> Result<()> {
        let pt = decrypt_b64(
            &keys.sync_enc_key,
            &meta.canary_nonce_b64,
            &meta.canary_ciphertext_b64,
            CANARY_AAD,
        )
        .map_err(|_| PortusError::InvalidMasterPassword)?;
        if pt.as_slice() != CANARY_PLAINTEXT {
            return Err(PortusError::InvalidMasterPassword);
        }

        let conn = open_sqlcipher_db(&self.db_path(), &keys)?;
        let mut guard = self.inner.lock().expect("vault mutex poisoned");
        guard.keys = Some(keys);
        guard.conn = Some(conn);
        Ok(())
    }

    pub fn lock_vault(&self) -> Result<VaultStatus> {
        {
            let mut guard = self.inner.lock().expect("vault mutex poisoned");
            guard.keys = None;
            guard.conn = None;
        }
        let _ = self.clear_cached_session_key();
        self.vault_status()
    }

    pub fn update_vault_master_key(
        &self,
        kdf_salt_b64: String,
        kdf_params: KdfParams,
        keys: DerivedVaultKeys,
    ) -> Result<()> {
        let mut meta = self.read_meta()?.ok_or(PortusError::VaultNotInitialized)?;
        let (canary_ciphertext_b64, canary_nonce_b64) =
            encrypt_b64(&keys.sync_enc_key, CANARY_PLAINTEXT, CANARY_AAD)?;

        {
            let mut guard = self.inner.lock().expect("vault mutex poisoned");
            let conn = guard.conn.as_ref().ok_or(PortusError::VaultLocked)?;
            let pragma = keys.db_key_sqlcipher_pragma();
            conn.execute_batch(&format!("PRAGMA rekey = \"{}\";", *pragma))?;

            meta.kdf_salt_b64 = kdf_salt_b64;
            meta.kdf_params = kdf_params;
            meta.canary_nonce_b64 = canary_nonce_b64;
            meta.canary_ciphertext_b64 = canary_ciphertext_b64;

            self.write_meta(&meta)?;
            guard.keys = Some(keys);
        }

        let _ = self.cache_unlocked_master_key();
        Ok(())
    }

    pub fn sync_encryption_key(&self) -> Result<[u8; 32]> {
        // Prefer sync-specific encryption key if logged into an account with a different server salt.
        let creds = self.load_sync_credentials()?;
        if let Some(ref b64_key) = creds.sync_enc_key_b64 {
            let decoded = B64
                .decode(b64_key)
                .map_err(|e| PortusError::Crypto(format!("Invalid stored sync key: {e}")))?;
            if decoded.len() == 32 {
                let mut arr = [0u8; 32];
                arr.copy_from_slice(&decoded);
                return Ok(arr);
            }
        }
        let guard = self.inner.lock().expect("vault mutex poisoned");
        let keys = guard.keys.as_ref().ok_or(PortusError::VaultLocked)?;
        Ok(keys.sync_enc_key)
    }

    fn with_conn<F, T>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&Connection) -> Result<T>,
    {
        let guard = self.inner.lock().expect("vault mutex poisoned");
        let conn = guard.conn.as_ref().ok_or(PortusError::VaultLocked)?;
        f(conn)
    }

    // ========================================================================
    // Hosts CRUD
    // ========================================================================

    pub fn host_list(&self) -> Result<Vec<Host>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, hostname, port, username, group_id, tags_json, pinned,
                        protocol, auth_type, password, key_id, certificate, jump_host_id,
                        proxy_type, proxy_host, proxy_port, proxy_username, proxy_password,
                        agent_forwarding, keepalive_interval_secs, auto_reconnect, notes,
                        created_at, updated_at, icon
                 FROM hosts
                 WHERE deleted = 0
                 ORDER BY pinned DESC, updated_at DESC",
            )?;
            let rows = stmt.query_map([], row_to_host)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
    }

    pub fn host_get(&self, id: &str) -> Result<Host> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, hostname, port, username, group_id, tags_json, pinned,
                        protocol, auth_type, password, key_id, certificate, jump_host_id,
                        proxy_type, proxy_host, proxy_port, proxy_username, proxy_password,
                        agent_forwarding, keepalive_interval_secs, auto_reconnect, notes,
                        created_at, updated_at, icon
                 FROM hosts WHERE id = ?1 AND deleted = 0",
                params![id],
                row_to_host,
            )
            .optional()?
            .ok_or_else(|| PortusError::NotFound(format!("Host '{id}' not found")))
        })
    }

    pub fn host_save(&self, mut host: Host) -> Result<Host> {
        let now = Utc::now().to_rfc3339();
        if host.id.trim().is_empty() {
            host.id = Uuid::new_v4().to_string();
        }
        if host.created_at.trim().is_empty() {
            host.created_at = now.clone();
        }
        host.updated_at = now;
        if host.port == 0 {
            host.port = 22;
        }
        if host.protocol.trim().is_empty() {
            host.protocol = "ssh".to_string();
        }
        if host.auth_type.trim().is_empty() {
            host.auth_type = "password".to_string();
        }
        if host.proxy_type.trim().is_empty() {
            host.proxy_type = "none".to_string();
        }

        self.with_conn(|conn| {
            upsert_host_row(conn, &host, None, false, true)?;
            Ok(host)
        })
    }

    pub fn host_delete(&self, id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE hosts SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            if changed == 0 {
                return Err(PortusError::NotFound(format!("Host '{id}' not found")));
            }
            Ok(())
        })
    }

    // ========================================================================
    // Host Groups CRUD
    // ========================================================================

    pub fn group_list(&self) -> Result<Vec<HostGroup>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, parent_id, icon, color, created_at, updated_at
                 FROM host_groups WHERE deleted = 0 ORDER BY name ASC",
            )?;
            let rows = stmt.query_map([], row_to_group)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn group_save(&self, mut group: HostGroup) -> Result<HostGroup> {
        let now = Utc::now().to_rfc3339();
        if group.id.trim().is_empty() {
            group.id = Uuid::new_v4().to_string();
        }
        if group.created_at.trim().is_empty() {
            group.created_at = now.clone();
        }
        group.updated_at = now;

        self.with_conn(|conn| {
            upsert_group_row(conn, &group, None, false, true)?;
            Ok(group)
        })
    }

    pub fn group_delete(&self, id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE host_groups SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            if changed == 0 {
                return Err(PortusError::NotFound(format!("Group '{id}' not found")));
            }
            // Clear group reference on member hosts so they remain accessible at root.
            conn.execute(
                "UPDATE hosts SET group_id = NULL, dirty = 1, version = version + 1, updated_at = ?2 WHERE group_id = ?1 AND deleted = 0",
                params![id, now],
            )?;
            Ok(())
        })
    }

    // ========================================================================
    // SSH Keys CRUD
    // ========================================================================

    pub fn key_list(&self) -> Result<Vec<SshKey>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, key_type, public_key, private_key, passphrase, certificate, fingerprint, created_at, updated_at
                 FROM ssh_keys WHERE deleted = 0 ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map([], row_to_key)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn key_get(&self, id: &str) -> Result<SshKey> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, key_type, public_key, private_key, passphrase, certificate, fingerprint, created_at, updated_at
                 FROM ssh_keys WHERE id = ?1 AND deleted = 0",
                params![id],
                row_to_key,
            )
            .optional()?
            .ok_or_else(|| PortusError::NotFound(format!("SSH Key '{id}' not found")))
        })
    }

    pub fn key_save(&self, mut key: SshKey) -> Result<SshKey> {
        let now = Utc::now().to_rfc3339();
        if key.id.trim().is_empty() {
            key.id = Uuid::new_v4().to_string();
        }
        if key.created_at.trim().is_empty() {
            key.created_at = now.clone();
        }
        key.updated_at = now;

        // Automatically inspect imported private key if public_key or fingerprint is missing.
        if (key.public_key.trim().is_empty() || key.fingerprint.trim().is_empty())
            && !key.private_key.trim().is_empty()
        {
            if let Ok((kt, pub_key, fp)) =
                inspect_private_key(&key.private_key, key.passphrase.as_deref())
            {
                if key.key_type.trim().is_empty() {
                    key.key_type = kt;
                }
                if key.public_key.trim().is_empty() {
                    key.public_key = pub_key;
                }
                if key.fingerprint.trim().is_empty() {
                    key.fingerprint = fp;
                }
            }
        }
        if key.key_type.trim().is_empty() {
            key.key_type = "ed25519".to_string();
        }

        self.with_conn(|conn| {
            upsert_key_row(conn, &key, None, false, true)?;
            Ok(key)
        })
    }

    pub fn key_delete(&self, id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE ssh_keys SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            if changed == 0 {
                return Err(PortusError::NotFound(format!("SSH Key '{id}' not found")));
            }
            Ok(())
        })
    }

    // ========================================================================
    // Snippets CRUD
    // ========================================================================

    pub fn snippet_list(&self) -> Result<Vec<Snippet>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, group_name, command, description, variables_json, created_at, updated_at
                 FROM snippets WHERE deleted = 0 ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map([], row_to_snippet)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn snippet_get(&self, id: &str) -> Result<Snippet> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, group_name, command, description, variables_json, created_at, updated_at
                 FROM snippets WHERE id = ?1 AND deleted = 0",
                params![id],
                row_to_snippet,
            )
            .optional()?
            .ok_or_else(|| PortusError::NotFound(format!("Snippet '{id}' not found")))
        })
    }

    pub fn snippet_save(&self, mut snippet: Snippet) -> Result<Snippet> {
        let now = Utc::now().to_rfc3339();
        if snippet.id.trim().is_empty() {
            snippet.id = Uuid::new_v4().to_string();
        }
        if snippet.created_at.trim().is_empty() {
            snippet.created_at = now.clone();
        }
        snippet.updated_at = now;
        if snippet.group_name.trim().is_empty() {
            snippet.group_name = "General".to_string();
        }

        self.with_conn(|conn| {
            upsert_snippet_row(conn, &snippet, None, false, true)?;
            Ok(snippet)
        })
    }

    pub fn snippet_delete(&self, id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE snippets SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            if changed == 0 {
                return Err(PortusError::NotFound(format!("Snippet '{id}' not found")));
            }
            Ok(())
        })
    }

    // ========================================================================
    // Port Forward Rules CRUD
    // ========================================================================

    pub fn tunnel_rule_list(&self) -> Result<Vec<PortForwardRule>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, name, host_id, forward_type, bind_address, bind_port, target_host, target_port, auto_start, created_at, updated_at
                 FROM port_forward_rules WHERE deleted = 0 ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map([], row_to_tunnel_rule)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn tunnel_rule_get(&self, id: &str) -> Result<PortForwardRule> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, host_id, forward_type, bind_address, bind_port, target_host, target_port, auto_start, created_at, updated_at
                 FROM port_forward_rules WHERE id = ?1 AND deleted = 0",
                params![id],
                row_to_tunnel_rule,
            )
            .optional()?
            .ok_or_else(|| PortusError::NotFound(format!("Tunnel rule '{id}' not found")))
        })
    }

    pub fn tunnel_rule_save(&self, mut rule: PortForwardRule) -> Result<PortForwardRule> {
        let now = Utc::now().to_rfc3339();
        if rule.id.trim().is_empty() {
            rule.id = Uuid::new_v4().to_string();
        }
        if rule.created_at.trim().is_empty() {
            rule.created_at = now.clone();
        }
        rule.updated_at = now;
        if rule.bind_address.trim().is_empty() {
            rule.bind_address = "127.0.0.1".to_string();
        }

        self.with_conn(|conn| {
            upsert_tunnel_row(conn, &rule, None, false, true)?;
            Ok(rule)
        })
    }

    pub fn tunnel_rule_delete(&self, id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE port_forward_rules SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            if changed == 0 {
                return Err(PortusError::NotFound(format!(
                    "Tunnel rule '{id}' not found"
                )));
            }
            Ok(())
        })
    }

    // ========================================================================
    // Settings CRUD
    // ========================================================================

    pub fn settings_get(&self) -> Result<AppSettings> {
        self.with_conn(|conn| {
            let payload: Option<String> = conn
                .query_row(
                    "SELECT payload_json FROM app_settings WHERE id = 'default'",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            match payload {
                Some(json) => Ok(serde_json::from_str(&json)?),
                None => Ok(AppSettings::default()),
            }
        })
    }

    pub fn settings_save(&self, settings: AppSettings) -> Result<AppSettings> {
        let now = Utc::now().to_rfc3339();
        let json = serde_json::to_string(&settings)?;
        self.with_conn(|conn| {
            upsert_settings_row(conn, &json, None, &now, false)?;
            Ok(settings)
        })
    }

    pub fn vault_import_atomic(&self, bundle: VaultImportBundle) -> Result<VaultImportReport> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;

            let mut groups_written = 0usize;
            for mut group in bundle.groups {
                if group.name.trim().is_empty() {
                    return Err(PortusError::InvalidInput(
                        "Import group name cannot be empty".to_string(),
                    ));
                }
                if group.id.trim().is_empty() {
                    group.id = Uuid::new_v4().to_string();
                }
                if group.created_at.trim().is_empty() {
                    group.created_at = now.clone();
                }
                group.updated_at = now.clone();
                upsert_group_row(&tx, &group, None, false, true)?;
                groups_written += 1;
            }

            let mut keys_written = 0usize;
            for mut key in bundle.keys {
                if key.name.trim().is_empty() || key.private_key.trim().is_empty() {
                    return Err(PortusError::InvalidInput(
                        "Import SSH key is missing name or private key".to_string(),
                    ));
                }
                if key.id.trim().is_empty() {
                    key.id = Uuid::new_v4().to_string();
                }
                if key.created_at.trim().is_empty() {
                    key.created_at = now.clone();
                }
                key.updated_at = now.clone();
                upsert_key_row(&tx, &key, None, false, true)?;
                keys_written += 1;
            }

            let mut hosts_written = 0usize;
            for mut host in bundle.hosts {
                if host.name.trim().is_empty() || host.hostname.trim().is_empty() {
                    return Err(PortusError::InvalidInput(
                        "Import host is missing name or hostname".to_string(),
                    ));
                }
                if host.port == 0 {
                    return Err(PortusError::InvalidInput(format!(
                        "Import host '{}' has invalid port 0",
                        host.name
                    )));
                }
                if host.id.trim().is_empty() {
                    host.id = Uuid::new_v4().to_string();
                }
                if host.created_at.trim().is_empty() {
                    host.created_at = now.clone();
                }
                if host.protocol.trim().is_empty() {
                    host.protocol = "ssh".to_string();
                }
                if host.auth_type.trim().is_empty() {
                    host.auth_type = "password".to_string();
                }
                if host.proxy_type.trim().is_empty() {
                    host.proxy_type = "none".to_string();
                }
                host.updated_at = now.clone();
                upsert_host_row(&tx, &host, None, false, true)?;
                hosts_written += 1;
            }

            let mut snippets_written = 0usize;
            for mut snippet in bundle.snippets {
                if snippet.name.trim().is_empty() || snippet.command.trim().is_empty() {
                    return Err(PortusError::InvalidInput(
                        "Import snippet is missing name or command".to_string(),
                    ));
                }
                if snippet.id.trim().is_empty() {
                    snippet.id = Uuid::new_v4().to_string();
                }
                if snippet.group_name.trim().is_empty() {
                    snippet.group_name = "General".to_string();
                }
                if snippet.created_at.trim().is_empty() {
                    snippet.created_at = now.clone();
                }
                snippet.updated_at = now.clone();
                upsert_snippet_row(&tx, &snippet, None, false, true)?;
                snippets_written += 1;
            }

            let mut tunnels_written = 0usize;
            for mut rule in bundle.tunnels {
                if rule.name.trim().is_empty() || rule.bind_port == 0 {
                    return Err(PortusError::InvalidInput(
                        "Import port forward rule has invalid name or bind port".to_string(),
                    ));
                }
                if rule.id.trim().is_empty() {
                    rule.id = Uuid::new_v4().to_string();
                }
                if rule.bind_address.trim().is_empty() {
                    rule.bind_address = "127.0.0.1".to_string();
                }
                if rule.created_at.trim().is_empty() {
                    rule.created_at = now.clone();
                }
                rule.updated_at = now.clone();
                upsert_tunnel_row(&tx, &rule, None, false, true)?;
                tunnels_written += 1;
            }

            let settings_applied = if let Some(settings) = bundle.settings {
                let json = serde_json::to_string(&settings)?;
                upsert_settings_row(&tx, &json, None, &now, false)?;
                true
            } else {
                false
            };

            tx.commit()?;

            Ok(VaultImportReport {
                groups_written,
                hosts_written,
                keys_written,
                snippets_written,
                tunnels_written,
                settings_applied,
            })
        })
    }

    // ========================================================================
    // Connection History & SSH Config Import/Export
    // ========================================================================

    pub fn history_record_start(&self, host: &Host, protocol: &str) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO connection_history (id, host_id, host_name, hostname, port, username, protocol, connected_at, duration_secs, status, updated_at, version, deleted, dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, 'connecting', ?8, 1, 0, 1)",
                params![
                    id,
                    host.id,
                    host.name,
                    host.hostname,
                    host.port as i64,
                    host.username,
                    protocol,
                    now
                ],
            )?;
            prune_connection_history(conn, &now, true)?;
            Ok(id)
        })
    }

    pub fn history_update(&self, id: &str, status: &str, duration_secs: Option<i64>) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE connection_history
                 SET status = ?2, duration_secs = COALESCE(?3, duration_secs), updated_at = ?4, version = version + 1, dirty = 1
                 WHERE id = ?1 AND deleted = 0",
                params![id, status, duration_secs, now],
            )?;
            Ok(())
        })
    }

    pub fn history_list(&self, limit: usize) -> Result<Vec<ConnectionHistory>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, host_id, host_name, hostname, port, username, protocol, connected_at, duration_secs, status, updated_at
                 FROM connection_history WHERE deleted = 0 ORDER BY connected_at DESC, rowid DESC LIMIT ?1",
            )?;
            let rows = stmt.query_map(
                params![limit.clamp(1, MAX_CONNECTION_HISTORY_ITEMS) as i64],
                row_to_history,
            )?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
    }

    pub fn history_delete(&self, id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE connection_history SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            Ok(())
        })
    }

    pub fn history_clear(&self) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE connection_history SET deleted = 1, dirty = 1, version = version + 1, updated_at = ?1 WHERE deleted = 0",
                params![now],
            )?;
            Ok(())
        })
    }

    pub fn ssh_config_import(&self, content: &str) -> Result<SshConfigImportResult> {
        let keys = self.key_list()?;
        let existing_hosts = self.host_list()?;
        let result = ssh_config::parse_ssh_config(content, &keys, &existing_hosts);
        for host in &result.hosts {
            self.host_save(host.clone())?;
        }
        Ok(result)
    }

    pub fn ssh_config_export(&self) -> Result<String> {
        let hosts = self.host_list()?;
        let keys = self.key_list()?;
        Ok(ssh_config::export_ssh_config(&hosts, &keys))
    }

    // ========================================================================
    // Known Hosts (TOFU)
    // ========================================================================

    pub fn verify_or_trust_host_key(&self, host_port: &str, fingerprint: &str) -> Result<bool> {
        self.with_conn(|conn| {
            let existing: Option<String> = conn
                .query_row(
                    "SELECT fingerprint FROM known_hosts WHERE host_port = ?1",
                    params![host_port],
                    |r| r.get(0),
                )
                .optional()?;
            match existing {
                Some(stored) => Ok(stored == fingerprint),
                None => {
                    let now = Utc::now().to_rfc3339();
                    conn.execute(
                        "INSERT INTO known_hosts (host_port, fingerprint, first_seen_at) VALUES (?1, ?2, ?3)",
                        params![host_port, fingerprint, now],
                    )?;
                    Ok(true)
                }
            }
        })
    }

    // ========================================================================
    // Sync State, Dirty Queue, and LWW Merge
    // ========================================================================

    pub fn load_sync_credentials(&self) -> Result<StoredSyncCredentials> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT key, value FROM sync_state")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            let mut creds = StoredSyncCredentials::default();
            for row in rows {
                let (k, v) = row?;
                match k.as_str() {
                    "server_url" => creds.server_url = Some(v),
                    "email" => creds.email = Some(v),
                    "user_id" => creds.user_id = Some(v),
                    "device_id" => creds.device_id = Some(v),
                    "device_name" => creds.device_name = Some(v),
                    "access_token" => creds.access_token = Some(v),
                    "refresh_token" => creds.refresh_token = Some(v),
                    "server_cursor" => creds.server_cursor = v.parse().unwrap_or(0),
                    "last_synced_at" => creds.last_synced_at = Some(v),
                    "sync_enc_key_b64" => creds.sync_enc_key_b64 = Some(v),
                    "role" => {
                        let trimmed = v.trim().to_string();
                        if !trimmed.is_empty() {
                            creds.role = Some(trimmed);
                        }
                    }
                    "display_name" => {
                        let trimmed = v.trim().to_string();
                        if !trimmed.is_empty() {
                            creds.display_name = Some(trimmed);
                        }
                    }
                    "must_change_password" => {
                        creds.must_change_password = v.trim().eq_ignore_ascii_case("true");
                    }
                    _ => {}
                }
            }
            Ok(creds)
        })
    }

    pub fn save_sync_kv(&self, key: &str, value: Option<&str>) -> Result<()> {
        self.with_conn(|conn| {
            match value {
                Some(val) => {
                    conn.execute(
                        "INSERT INTO sync_state (key, value) VALUES (?1, ?2)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        params![key, val],
                    )?;
                }
                None => {
                    conn.execute("DELETE FROM sync_state WHERE key = ?1", params![key])?;
                }
            }
            Ok(())
        })
    }

    pub fn clear_sync_credentials(&self) -> Result<()> {
        self.with_conn(|conn| {
            conn.execute("DELETE FROM sync_state", [])?;
            Ok(())
        })
    }

    pub fn get_dirty_items(&self) -> Result<Vec<LocalSyncRecord>> {
        self.with_conn(|conn| collect_sync_records(conn, true))
    }

    pub fn get_all_sync_items(&self) -> Result<Vec<LocalSyncRecord>> {
        self.with_conn(|conn| collect_sync_records(conn, false))
    }

    pub fn mark_synced(
        &self,
        pushed: &[(String, String, i64)],
        accepted_ids: &[String],
    ) -> Result<()> {
        self.with_conn(|conn| {
            for (id, item_type, version) in pushed {
                if !accepted_ids.iter().any(|a| a == id) {
                    continue;
                }
                let table = match item_type.as_str() {
                    "host" => "hosts",
                    "group" => "host_groups",
                    "key" => "ssh_keys",
                    "snippet" => "snippets",
                    "port_forward" => "port_forward_rules",
                    "history" => "connection_history",
                    _ => continue,
                };
                let sql = format!("UPDATE {table} SET dirty = 0 WHERE id = ?1 AND version = ?2");
                conn.execute(&sql, params![id, version])?;
            }
            Ok(())
        })
    }

    pub fn count_dirty_items(&self) -> Result<usize> {
        self.with_conn(|conn| {
            let tables = [
                "hosts",
                "host_groups",
                "ssh_keys",
                "snippets",
                "port_forward_rules",
                "connection_history",
            ];
            let mut total: usize = 0;
            for table in tables {
                let sql = format!("SELECT COUNT(*) FROM {table} WHERE dirty = 1");
                let count: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
                total += count.max(0) as usize;
            }
            Ok(total)
        })
    }

    pub fn apply_remote_item(
        &self,
        item_type: &str,
        id: &str,
        plaintext_json: Option<&str>,
        remote_version: i64,
        deleted: bool,
        remote_updated_at: &str,
    ) -> Result<bool> {
        self.apply_remote_item_with_mode(
            item_type,
            id,
            plaintext_json,
            remote_version,
            deleted,
            remote_updated_at,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn apply_remote_item_with_mode(
        &self,
        item_type: &str,
        id: &str,
        plaintext_json: Option<&str>,
        remote_version: i64,
        deleted: bool,
        remote_updated_at: &str,
        from_push_conflict: bool,
    ) -> Result<bool> {
        // Per-device settings are strictly local and never overwritten by sync.
        if item_type == "setting" {
            return Ok(false);
        }
        self.with_conn(|conn| {
            let table = match item_type {
                "host" => "hosts",
                "group" => "host_groups",
                "key" => "ssh_keys",
                "snippet" => "snippets",
                "port_forward" => "port_forward_rules",
                "history" => "connection_history",
                _ => {
                    // Forward-compatibility: skip unknown future item types without failing sync.
                    return Ok(false);
                }
            };

            let local_meta: Option<(i64, String, bool, bool)> = conn
                .query_row(
                    &format!("SELECT version, updated_at, deleted, dirty FROM {table} WHERE id = ?1"),
                    params![id],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get::<_, i64>(2)? != 0,
                            r.get::<_, i64>(3)? != 0,
                        ))
                    },
                )
                .optional()?;

            if let Some((local_ver, local_updated, local_deleted, local_dirty)) = local_meta {
                if local_dirty {
                    let keep_local = if !from_push_conflict {
                        // Never overwrite unsynced local changes during an incremental pull.
                        true
                    } else {
                        // On push_conflict, preserve newer/concurrent local edits and re-push.
                        local_timestamp_at_least_remote(&local_updated, remote_updated_at)
                    };
                    if keep_local {
                        let bumped_ver = local_ver.max(remote_version) + 1;
                        let sql = format!(
                            "UPDATE {table} SET version = ?2, dirty = 1 WHERE id = ?1"
                        );
                        conn.execute(&sql, params![id, bumped_ver])?;
                        return Ok(false);
                    }
                } else {
                    if !remote_wins(remote_version, remote_updated_at, local_ver, &local_updated) {
                        return Ok(false);
                    }
                    if local_ver == remote_version
                        && local_deleted == deleted
                        && timestamps_equal(remote_updated_at, &local_updated)
                    {
                        return Ok(false);
                    }
                }
            }

            if deleted {
                let sql = format!(
                    "UPDATE {table} SET deleted = 1, dirty = 0, version = ?2, updated_at = ?3 WHERE id = ?1"
                );
                let updated = conn.execute(&sql, params![id, remote_version, remote_updated_at])?;
                if updated == 0 {
                    // Insert tombstone if item never existed locally so LWW stays monotonic.
                    if let Some(json) = plaintext_json {
                        apply_entity_upsert(
                            conn,
                            item_type,
                            json,
                            remote_version,
                            true,
                            remote_updated_at,
                        )?;
                    }
                }
                return Ok(true);
            }

            let json = plaintext_json.ok_or_else(|| {
                PortusError::Sync(format!("Missing plaintext JSON for {item_type}:{id}"))
            })?;
            apply_entity_upsert(
                conn,
                item_type,
                json,
                remote_version,
                false,
                remote_updated_at,
            )?;
            if item_type == "history" {
                prune_connection_history(conn, remote_updated_at, false)?;
            }
            Ok(true)
        })
    }
}

fn collect_sync_records(conn: &Connection, only_dirty: bool) -> Result<Vec<LocalSyncRecord>> {
    let mut records = Vec::new();
    let dirty_clause = if only_dirty { " WHERE dirty = 1" } else { "" };

    // Hosts
    {
        let sql = format!(
            "SELECT id, name, hostname, port, username, group_id, tags_json, pinned,
                    protocol, auth_type, password, key_id, certificate, jump_host_id,
                    proxy_type, proxy_host, proxy_port, proxy_username, proxy_password,
                    agent_forwarding, keepalive_interval_secs, auto_reconnect, notes,
                    created_at, updated_at, icon, version, deleted
             FROM hosts{dirty_clause}"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let host = row_to_host(r)?;
            let version: i64 = r.get(26)?;
            let deleted: bool = r.get::<_, i64>(27)? != 0;
            Ok((host, version, deleted))
        })?;
        for row in rows {
            let (host, version, deleted) = row?;
            records.push(LocalSyncRecord {
                id: host.id.clone(),
                item_type: "host".to_string(),
                plaintext_json: serde_json::to_string(&host)?,
                version,
                deleted,
                updated_at: host.updated_at,
            });
        }
    }

    // Groups
    {
        let sql = format!(
            "SELECT id, name, parent_id, icon, color, created_at, updated_at, version, deleted
             FROM host_groups{dirty_clause}"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let grp = row_to_group(r)?;
            let version: i64 = r.get(7)?;
            let deleted: bool = r.get::<_, i64>(8)? != 0;
            Ok((grp, version, deleted))
        })?;
        for row in rows {
            let (grp, version, deleted) = row?;
            records.push(LocalSyncRecord {
                id: grp.id.clone(),
                item_type: "group".to_string(),
                plaintext_json: serde_json::to_string(&grp)?,
                version,
                deleted,
                updated_at: grp.updated_at,
            });
        }
    }

    // Keys
    {
        let sql = format!(
            "SELECT id, name, key_type, public_key, private_key, passphrase, certificate, fingerprint, created_at, updated_at, version, deleted
             FROM ssh_keys{dirty_clause}"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let key = row_to_key(r)?;
            let version: i64 = r.get(10)?;
            let deleted: bool = r.get::<_, i64>(11)? != 0;
            Ok((key, version, deleted))
        })?;
        for row in rows {
            let (key, version, deleted) = row?;
            records.push(LocalSyncRecord {
                id: key.id.clone(),
                item_type: "key".to_string(),
                plaintext_json: serde_json::to_string(&key)?,
                version,
                deleted,
                updated_at: key.updated_at,
            });
        }
    }

    // Snippets
    {
        let sql = format!(
            "SELECT id, name, group_name, command, description, variables_json, created_at, updated_at, version, deleted
             FROM snippets{dirty_clause}"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let snip = row_to_snippet(r)?;
            let version: i64 = r.get(8)?;
            let deleted: bool = r.get::<_, i64>(9)? != 0;
            Ok((snip, version, deleted))
        })?;
        for row in rows {
            let (snip, version, deleted) = row?;
            records.push(LocalSyncRecord {
                id: snip.id.clone(),
                item_type: "snippet".to_string(),
                plaintext_json: serde_json::to_string(&snip)?,
                version,
                deleted,
                updated_at: snip.updated_at,
            });
        }
    }

    // Port forward rules
    {
        let sql = format!(
            "SELECT id, name, host_id, forward_type, bind_address, bind_port, target_host, target_port, auto_start, created_at, updated_at, version, deleted
             FROM port_forward_rules{dirty_clause}"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let rule = row_to_tunnel_rule(r)?;
            let version: i64 = r.get(11)?;
            let deleted: bool = r.get::<_, i64>(12)? != 0;
            Ok((rule, version, deleted))
        })?;
        for row in rows {
            let (rule, version, deleted) = row?;
            records.push(LocalSyncRecord {
                id: rule.id.clone(),
                item_type: "port_forward".to_string(),
                plaintext_json: serde_json::to_string(&rule)?,
                version,
                deleted,
                updated_at: rule.updated_at,
            });
        }
    }

    // Connection history
    {
        let sql = format!(
            "SELECT id, host_id, host_name, hostname, port, username, protocol, connected_at, duration_secs, status, updated_at, version, deleted
             FROM connection_history{dirty_clause}"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            let entry = row_to_history(r)?;
            let version: i64 = r.get(11)?;
            let deleted: bool = r.get::<_, i64>(12)? != 0;
            Ok((entry, version, deleted))
        })?;
        for row in rows {
            let (mut entry, version, deleted) = row?;
            if entry.updated_at.trim().is_empty() {
                entry.updated_at = entry.connected_at.clone();
            }
            records.push(LocalSyncRecord {
                id: entry.id.clone(),
                item_type: "history".to_string(),
                plaintext_json: serde_json::to_string(&entry)?,
                version,
                deleted,
                updated_at: entry.updated_at,
            });
        }
    }

    Ok(records)
}

fn remote_wins(
    remote_version: i64,
    remote_updated_at: &str,
    local_version: i64,
    local_updated_at: &str,
) -> bool {
    if remote_version != local_version {
        return remote_version > local_version;
    }
    let remote_ts = DateTime::parse_from_rfc3339(remote_updated_at).ok();
    let local_ts = DateTime::parse_from_rfc3339(local_updated_at).ok();
    match (remote_ts, local_ts) {
        (Some(r), Some(l)) => r >= l,
        _ => remote_updated_at >= local_updated_at,
    }
}

fn local_timestamp_at_least_remote(local_updated_at: &str, remote_updated_at: &str) -> bool {
    let local_ts = DateTime::parse_from_rfc3339(local_updated_at).ok();
    let remote_ts = DateTime::parse_from_rfc3339(remote_updated_at).ok();
    match (local_ts, remote_ts) {
        (Some(l), Some(r)) => l >= r,
        _ => local_updated_at >= remote_updated_at,
    }
}

fn timestamps_equal(a: &str, b: &str) -> bool {
    match (
        DateTime::parse_from_rfc3339(a).ok(),
        DateTime::parse_from_rfc3339(b).ok(),
    ) {
        (Some(ra), Some(rb)) => ra == rb,
        _ => a == b,
    }
}

fn apply_entity_upsert(
    conn: &Connection,
    item_type: &str,
    json: &str,
    version: i64,
    deleted: bool,
    updated_at: &str,
) -> Result<()> {
    match item_type {
        "host" => {
            let mut host: Host = serde_json::from_str(json)?;
            host.updated_at = updated_at.to_string();
            upsert_host_row(conn, &host, Some(version), deleted, false)?;
        }
        "group" => {
            let mut grp: HostGroup = serde_json::from_str(json)?;
            grp.updated_at = updated_at.to_string();
            upsert_group_row(conn, &grp, Some(version), deleted, false)?;
        }
        "key" => {
            let mut key: SshKey = serde_json::from_str(json)?;
            key.updated_at = updated_at.to_string();
            upsert_key_row(conn, &key, Some(version), deleted, false)?;
        }
        "snippet" => {
            let mut snip: Snippet = serde_json::from_str(json)?;
            snip.updated_at = updated_at.to_string();
            upsert_snippet_row(conn, &snip, Some(version), deleted, false)?;
        }
        "port_forward" => {
            let mut rule: PortForwardRule = serde_json::from_str(json)?;
            rule.updated_at = updated_at.to_string();
            upsert_tunnel_row(conn, &rule, Some(version), deleted, false)?;
        }
        "history" => {
            let mut entry: ConnectionHistory = serde_json::from_str(json)?;
            entry.updated_at = if !updated_at.trim().is_empty() {
                updated_at.to_string()
            } else if !entry.updated_at.trim().is_empty() {
                entry.updated_at.clone()
            } else {
                entry.connected_at.clone()
            };
            upsert_history_row(conn, &entry, Some(version), deleted, false)?;
        }
        _ => {}
    }
    Ok(())
}

fn prune_connection_history(conn: &Connection, now: &str, mark_dirty: bool) -> Result<usize> {
    let dirty_val: i64 = if mark_dirty { 1 } else { 0 };
    let affected = conn.execute(
        "UPDATE connection_history
         SET deleted = 1, dirty = ?2, version = version + 1, updated_at = ?1
         WHERE deleted = 0
           AND id NOT IN (
               SELECT id FROM connection_history
               WHERE deleted = 0
               ORDER BY connected_at DESC, rowid DESC
               LIMIT ?3
           )",
        params![now, dirty_val, MAX_CONNECTION_HISTORY_ITEMS as i64],
    )?;
    Ok(affected)
}

fn open_sqlcipher_db(db_path: &Path, keys: &DerivedVaultKeys) -> Result<Connection> {
    let conn = Connection::open(db_path)?;
    let pragma = keys.db_key_sqlcipher_pragma();
    conn.execute_batch(&format!(
        "PRAGMA key = \"{}\"; PRAGMA cipher_page_size = 4096; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;",
        *pragma
    ))
    .map_err(|_| PortusError::InvalidMasterPassword)?;

    // Verify DB key is valid by touching sqlite_master.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| {
        r.get::<_, i64>(0)
    })
    .map_err(|_| PortusError::InvalidMasterPassword)?;

    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS hosts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            hostname TEXT NOT NULL,
            port INTEGER NOT NULL,
            username TEXT NOT NULL,
            group_id TEXT,
            tags_json TEXT NOT NULL,
            pinned INTEGER NOT NULL DEFAULT 0,
            protocol TEXT NOT NULL,
            auth_type TEXT NOT NULL,
            password TEXT,
            key_id TEXT,
            certificate TEXT,
            jump_host_id TEXT,
            proxy_type TEXT NOT NULL,
            proxy_host TEXT,
            proxy_port INTEGER,
            proxy_username TEXT,
            proxy_password TEXT,
            agent_forwarding INTEGER NOT NULL DEFAULT 0,
            keepalive_interval_secs INTEGER NOT NULL DEFAULT 30,
            auto_reconnect INTEGER NOT NULL DEFAULT 1,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            icon TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS host_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            parent_id TEXT,
            icon TEXT,
            color TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS ssh_keys (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            key_type TEXT NOT NULL,
            public_key TEXT NOT NULL,
            private_key TEXT NOT NULL,
            passphrase TEXT,
            certificate TEXT,
            fingerprint TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS snippets (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            group_name TEXT NOT NULL,
            command TEXT NOT NULL,
            description TEXT,
            variables_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS port_forward_rules (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            host_id TEXT NOT NULL,
            forward_type TEXT NOT NULL,
            bind_address TEXT NOT NULL,
            bind_port INTEGER NOT NULL,
            target_host TEXT,
            target_port INTEGER,
            auto_start INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            id TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS connection_history (
            id TEXT PRIMARY KEY,
            host_id TEXT,
            host_name TEXT NOT NULL,
            hostname TEXT NOT NULL,
            port INTEGER NOT NULL,
            username TEXT NOT NULL,
            protocol TEXT NOT NULL,
            connected_at TEXT NOT NULL,
            duration_secs INTEGER,
            status TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT '',
            version INTEGER NOT NULL DEFAULT 1,
            deleted INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS known_hosts (
            host_port TEXT PRIMARY KEY,
            fingerprint TEXT NOT NULL,
            first_seen_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        ",
    )?;

    // Idempotent upgrade for legacy vaults whose hosts table lacked the icon column.
    {
        let mut cols = std::collections::HashSet::new();
        let mut stmt = conn.prepare("PRAGMA table_info(hosts)")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
        for col in rows {
            cols.insert(col?);
        }
        if !cols.contains("icon") {
            conn.execute("ALTER TABLE hosts ADD COLUMN icon TEXT", [])?;
        }
    }

    // Idempotent upgrade for legacy vaults whose connection_history lacked sync metadata columns.
    {
        let mut cols = std::collections::HashSet::new();
        let mut stmt = conn.prepare("PRAGMA table_info(connection_history)")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
        for col in rows {
            cols.insert(col?);
        }
        if !cols.contains("updated_at") {
            conn.execute(
                "ALTER TABLE connection_history ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''",
                [],
            )?;
        }
        if !cols.contains("version") {
            conn.execute(
                "ALTER TABLE connection_history ADD COLUMN version INTEGER NOT NULL DEFAULT 1",
                [],
            )?;
        }
        if !cols.contains("deleted") {
            conn.execute(
                "ALTER TABLE connection_history ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        if !cols.contains("dirty") {
            conn.execute(
                "ALTER TABLE connection_history ADD COLUMN dirty INTEGER NOT NULL DEFAULT 1",
                [],
            )?;
        }
        conn.execute(
            "UPDATE connection_history SET updated_at = connected_at WHERE updated_at = ''",
            [],
        )?;
        prune_connection_history(&conn, &Utc::now().to_rfc3339(), true)?;
    }

    Ok(conn)
}

fn row_to_history(r: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionHistory> {
    Ok(ConnectionHistory {
        id: r.get(0)?,
        host_id: r.get(1)?,
        host_name: r.get(2)?,
        hostname: r.get(3)?,
        port: r.get::<_, i64>(4)? as u16,
        username: r.get(5)?,
        protocol: r.get(6)?,
        connected_at: r.get(7)?,
        duration_secs: r.get(8)?,
        status: r.get(9)?,
        updated_at: r.get(10)?,
    })
}

fn row_to_host(r: &rusqlite::Row<'_>) -> rusqlite::Result<Host> {
    let tags_json: String = r.get(6)?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    Ok(Host {
        id: r.get(0)?,
        name: r.get(1)?,
        hostname: r.get(2)?,
        port: r.get::<_, i64>(3)? as u16,
        username: r.get(4)?,
        group_id: r.get(5)?,
        tags,
        pinned: r.get::<_, i64>(7)? != 0,
        protocol: r.get(8)?,
        auth_type: r.get(9)?,
        password: r.get(10)?,
        key_id: r.get(11)?,
        certificate: r.get(12)?,
        jump_host_id: r.get(13)?,
        proxy_type: r.get(14)?,
        proxy_host: r.get(15)?,
        proxy_port: r.get::<_, Option<i64>>(16)?.map(|p| p as u16),
        proxy_username: r.get(17)?,
        proxy_password: r.get(18)?,
        agent_forwarding: r.get::<_, i64>(19)? != 0,
        keepalive_interval_secs: r.get::<_, i64>(20)? as u64,
        auto_reconnect: r.get::<_, i64>(21)? != 0,
        notes: r.get(22)?,
        created_at: r.get(23)?,
        updated_at: r.get(24)?,
        icon: r.get(25)?,
    })
}

fn row_to_group(r: &rusqlite::Row<'_>) -> rusqlite::Result<HostGroup> {
    Ok(HostGroup {
        id: r.get(0)?,
        name: r.get(1)?,
        parent_id: r.get(2)?,
        icon: r.get(3)?,
        color: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

fn row_to_key(r: &rusqlite::Row<'_>) -> rusqlite::Result<SshKey> {
    Ok(SshKey {
        id: r.get(0)?,
        name: r.get(1)?,
        key_type: r.get(2)?,
        public_key: r.get(3)?,
        private_key: r.get(4)?,
        passphrase: r.get(5)?,
        certificate: r.get(6)?,
        fingerprint: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn row_to_snippet(r: &rusqlite::Row<'_>) -> rusqlite::Result<Snippet> {
    let vars_json: String = r.get(5)?;
    let variables: Vec<String> = serde_json::from_str(&vars_json).unwrap_or_default();
    Ok(Snippet {
        id: r.get(0)?,
        name: r.get(1)?,
        group_name: r.get(2)?,
        command: r.get(3)?,
        description: r.get(4)?,
        variables,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
    })
}

fn row_to_tunnel_rule(r: &rusqlite::Row<'_>) -> rusqlite::Result<PortForwardRule> {
    Ok(PortForwardRule {
        id: r.get(0)?,
        name: r.get(1)?,
        host_id: r.get(2)?,
        forward_type: r.get(3)?,
        bind_address: r.get(4)?,
        bind_port: r.get::<_, i64>(5)? as u16,
        target_host: r.get(6)?,
        target_port: r.get::<_, Option<i64>>(7)?.map(|p| p as u16),
        auto_start: r.get::<_, i64>(8)? != 0,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
    })
}

fn upsert_host_row(
    conn: &Connection,
    host: &Host,
    explicit_version: Option<i64>,
    deleted: bool,
    dirty: bool,
) -> Result<()> {
    let tags_json = serde_json::to_string(&host.tags)?;
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM hosts WHERE id = ?1",
            params![host.id],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));

    conn.execute(
        "INSERT INTO hosts (
            id, name, hostname, port, username, group_id, tags_json, pinned,
            protocol, auth_type, password, key_id, certificate, jump_host_id,
            proxy_type, proxy_host, proxy_port, proxy_username, proxy_password,
            agent_forwarding, keepalive_interval_secs, auto_reconnect, notes,
            created_at, updated_at, icon, version, deleted, dirty
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29)
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            hostname = excluded.hostname,
            port = excluded.port,
            username = excluded.username,
            group_id = excluded.group_id,
            tags_json = excluded.tags_json,
            pinned = excluded.pinned,
            protocol = excluded.protocol,
            auth_type = excluded.auth_type,
            password = excluded.password,
            key_id = excluded.key_id,
            certificate = excluded.certificate,
            jump_host_id = excluded.jump_host_id,
            proxy_type = excluded.proxy_type,
            proxy_host = excluded.proxy_host,
            proxy_port = excluded.proxy_port,
            proxy_username = excluded.proxy_username,
            proxy_password = excluded.proxy_password,
            agent_forwarding = excluded.agent_forwarding,
            keepalive_interval_secs = excluded.keepalive_interval_secs,
            auto_reconnect = excluded.auto_reconnect,
            notes = excluded.notes,
            updated_at = excluded.updated_at,
            icon = excluded.icon,
            version = excluded.version,
            deleted = excluded.deleted,
            dirty = excluded.dirty",
        params![
            host.id,
            host.name,
            host.hostname,
            host.port as i64,
            host.username,
            host.group_id,
            tags_json,
            i64::from(host.pinned),
            host.protocol,
            host.auth_type,
            host.password,
            host.key_id,
            host.certificate,
            host.jump_host_id,
            host.proxy_type,
            host.proxy_host,
            host.proxy_port.map(i64::from),
            host.proxy_username,
            host.proxy_password,
            i64::from(host.agent_forwarding),
            host.keepalive_interval_secs as i64,
            i64::from(host.auto_reconnect),
            host.notes,
            host.created_at,
            host.updated_at,
            host.icon,
            version,
            i64::from(deleted),
            i64::from(dirty)
        ],
    )?;
    Ok(())
}

fn upsert_group_row(
    conn: &Connection,
    group: &HostGroup,
    explicit_version: Option<i64>,
    deleted: bool,
    dirty: bool,
) -> Result<()> {
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM host_groups WHERE id = ?1",
            params![group.id],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));

    conn.execute(
        "INSERT INTO host_groups (id, name, parent_id, icon, color, created_at, updated_at, version, deleted, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            parent_id = excluded.parent_id,
            icon = excluded.icon,
            color = excluded.color,
            updated_at = excluded.updated_at,
            version = excluded.version,
            deleted = excluded.deleted,
            dirty = excluded.dirty",
        params![
            group.id,
            group.name,
            group.parent_id,
            group.icon,
            group.color,
            group.created_at,
            group.updated_at,
            version,
            i64::from(deleted),
            i64::from(dirty)
        ],
    )?;
    Ok(())
}

fn upsert_key_row(
    conn: &Connection,
    key: &SshKey,
    explicit_version: Option<i64>,
    deleted: bool,
    dirty: bool,
) -> Result<()> {
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM ssh_keys WHERE id = ?1",
            params![key.id],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));

    conn.execute(
        "INSERT INTO ssh_keys (id, name, key_type, public_key, private_key, passphrase, certificate, fingerprint, created_at, updated_at, version, deleted, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            key_type = excluded.key_type,
            public_key = excluded.public_key,
            private_key = excluded.private_key,
            passphrase = excluded.passphrase,
            certificate = excluded.certificate,
            fingerprint = excluded.fingerprint,
            updated_at = excluded.updated_at,
            version = excluded.version,
            deleted = excluded.deleted,
            dirty = excluded.dirty",
        params![
            key.id,
            key.name,
            key.key_type,
            key.public_key,
            key.private_key,
            key.passphrase,
            key.certificate,
            key.fingerprint,
            key.created_at,
            key.updated_at,
            version,
            i64::from(deleted),
            i64::from(dirty)
        ],
    )?;
    Ok(())
}

fn upsert_snippet_row(
    conn: &Connection,
    snippet: &Snippet,
    explicit_version: Option<i64>,
    deleted: bool,
    dirty: bool,
) -> Result<()> {
    let vars_json = serde_json::to_string(&snippet.variables)?;
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM snippets WHERE id = ?1",
            params![snippet.id],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));

    conn.execute(
        "INSERT INTO snippets (id, name, group_name, command, description, variables_json, created_at, updated_at, version, deleted, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            group_name = excluded.group_name,
            command = excluded.command,
            description = excluded.description,
            variables_json = excluded.variables_json,
            updated_at = excluded.updated_at,
            version = excluded.version,
            deleted = excluded.deleted,
            dirty = excluded.dirty",
        params![
            snippet.id,
            snippet.name,
            snippet.group_name,
            snippet.command,
            snippet.description,
            vars_json,
            snippet.created_at,
            snippet.updated_at,
            version,
            i64::from(deleted),
            i64::from(dirty)
        ],
    )?;
    Ok(())
}

fn upsert_tunnel_row(
    conn: &Connection,
    rule: &PortForwardRule,
    explicit_version: Option<i64>,
    deleted: bool,
    dirty: bool,
) -> Result<()> {
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM port_forward_rules WHERE id = ?1",
            params![rule.id],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));

    conn.execute(
        "INSERT INTO port_forward_rules (id, name, host_id, forward_type, bind_address, bind_port, target_host, target_port, auto_start, created_at, updated_at, version, deleted, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            host_id = excluded.host_id,
            forward_type = excluded.forward_type,
            bind_address = excluded.bind_address,
            bind_port = excluded.bind_port,
            target_host = excluded.target_host,
            target_port = excluded.target_port,
            auto_start = excluded.auto_start,
            updated_at = excluded.updated_at,
            version = excluded.version,
            deleted = excluded.deleted,
            dirty = excluded.dirty",
        params![
            rule.id,
            rule.name,
            rule.host_id,
            rule.forward_type,
            rule.bind_address,
            rule.bind_port as i64,
            rule.target_host,
            rule.target_port.map(i64::from),
            i64::from(rule.auto_start),
            rule.created_at,
            rule.updated_at,
            version,
            i64::from(deleted),
            i64::from(dirty)
        ],
    )?;
    Ok(())
}

fn upsert_settings_row(
    conn: &Connection,
    payload_json: &str,
    explicit_version: Option<i64>,
    updated_at: &str,
    dirty: bool,
) -> Result<()> {
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM app_settings WHERE id = 'default'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));

    conn.execute(
        "INSERT INTO app_settings (id, payload_json, updated_at, version, deleted, dirty)
         VALUES ('default', ?1, ?2, ?3, 0, ?4)
         ON CONFLICT(id) DO UPDATE SET
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at,
            version = excluded.version,
            dirty = excluded.dirty",
        params![payload_json, updated_at, version, i64::from(dirty)],
    )?;
    Ok(())
}

fn upsert_history_row(
    conn: &Connection,
    entry: &ConnectionHistory,
    explicit_version: Option<i64>,
    deleted: bool,
    dirty: bool,
) -> Result<()> {
    let existing_ver: Option<i64> = conn
        .query_row(
            "SELECT version FROM connection_history WHERE id = ?1",
            params![entry.id],
            |r| r.get(0),
        )
        .optional()?;
    let version = explicit_version.unwrap_or_else(|| existing_ver.map(|v| v + 1).unwrap_or(1));
    let updated_at = if entry.updated_at.trim().is_empty() {
        entry.connected_at.as_str()
    } else {
        entry.updated_at.as_str()
    };

    conn.execute(
        "INSERT INTO connection_history (
            id, host_id, host_name, hostname, port, username, protocol,
            connected_at, duration_secs, status, updated_at, version, deleted, dirty
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
            host_id = excluded.host_id,
            host_name = excluded.host_name,
            hostname = excluded.hostname,
            port = excluded.port,
            username = excluded.username,
            protocol = excluded.protocol,
            connected_at = excluded.connected_at,
            duration_secs = excluded.duration_secs,
            status = excluded.status,
            updated_at = excluded.updated_at,
            version = excluded.version,
            deleted = excluded.deleted,
            dirty = excluded.dirty",
        params![
            entry.id,
            entry.host_id,
            entry.host_name,
            entry.hostname,
            entry.port as i64,
            entry.username,
            entry.protocol,
            entry.connected_at,
            entry.duration_secs,
            entry.status,
            updated_at,
            version,
            i64::from(deleted),
            i64::from(dirty)
        ],
    )?;
    Ok(())
}

fn set_restrictive_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("portus_test_{name}_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn sqlcipher_vault_lifecycle_crud_dirty_and_lww_merge() {
        let dir = temp_vault_dir("vault");
        let storage = VaultStorage::new(dir.clone()).unwrap();

        let status = storage.vault_status().unwrap();
        assert!(!status.initialized);
        assert!(!status.unlocked);

        let status = storage.setup_vault("super-secret-pass").unwrap();
        assert!(status.initialized);
        assert!(status.unlocked);

        // Wrong password fails on unlock after lock
        storage.lock_vault().unwrap();
        assert!(!storage.is_unlocked());
        assert!(storage.unlock_vault("wrong-pass").is_err());

        storage.unlock_vault("super-secret-pass").unwrap();
        assert!(storage.is_unlocked());

        // Verify SQLCipher DB file is genuinely encrypted (not plaintext SQLite header)
        let db_bytes = fs::read(dir.join(VAULT_DB_FILE)).unwrap();
        assert!(!db_bytes.starts_with(b"SQLite format 3\0"));

        // Save host, check dirty tracking and version increment
        let host = storage
            .host_save(Host {
                id: String::new(),
                name: "prod-1".to_string(),
                hostname: "10.0.0.10".to_string(),
                port: 22,
                username: "deploy".to_string(),
                group_id: None,
                tags: vec!["prod".to_string()],
                pinned: true,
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: None,
            })
            .unwrap();

        let dirty = storage.get_dirty_items().unwrap();
        assert_eq!(dirty.len(), 1);
        assert_eq!(dirty[0].version, 1);

        // Update host -> version bumps to 2
        let mut updated = host.clone();
        updated.hostname = "10.0.0.11".to_string();
        let saved2 = storage.host_save(updated).unwrap();
        let dirty2 = storage.get_dirty_items().unwrap();
        assert_eq!(dirty2[0].version, 2);

        // Mark synced
        storage
            .mark_synced(
                &[(saved2.id.clone(), "host".to_string(), 2)],
                std::slice::from_ref(&saved2.id),
            )
            .unwrap();
        assert!(storage.get_dirty_items().unwrap().is_empty());

        // LWW remote merge: stale version 1 rejected, newer version 3 applied
        let mut stale = saved2.clone();
        stale.hostname = "192.0.2.1".to_string();
        let applied_stale = storage
            .apply_remote_item(
                "host",
                &stale.id,
                Some(&serde_json::to_string(&stale).unwrap()),
                1,
                false,
                &Utc::now().to_rfc3339(),
            )
            .unwrap();
        assert!(!applied_stale);

        let mut newer = saved2.clone();
        newer.hostname = "10.0.0.99".to_string();
        let applied_new = storage
            .apply_remote_item(
                "host",
                &newer.id,
                Some(&serde_json::to_string(&newer).unwrap()),
                3,
                false,
                &Utc::now().to_rfc3339(),
            )
            .unwrap();
        assert!(applied_new);
        assert_eq!(storage.host_get(&newer.id).unwrap().hostname, "10.0.0.99");
        assert!(storage.get_dirty_items().unwrap().is_empty());

        // Connection history (synced with tombstones)
        let hid = storage.history_record_start(&newer, "ssh").unwrap();
        let hid2 = storage.history_record_start(&newer, "mosh").unwrap();
        storage
            .history_update(&hid, "disconnected", Some(12))
            .unwrap();
        let hist = storage.history_list(10).unwrap();
        assert_eq!(hist.len(), 2);
        assert!(hist
            .iter()
            .any(|h| h.id == hid && h.duration_secs == Some(12) && !h.updated_at.is_empty()));

        let dirty_hist = storage.get_dirty_items().unwrap();
        assert_eq!(dirty_hist.len(), 2);
        assert!(dirty_hist.iter().all(|r| r.item_type == "history"));

        storage
            .mark_synced(
                &dirty_hist
                    .iter()
                    .map(|r| (r.id.clone(), r.item_type.clone(), r.version))
                    .collect::<Vec<_>>(),
                &dirty_hist.iter().map(|r| r.id.clone()).collect::<Vec<_>>(),
            )
            .unwrap();
        assert!(storage.get_dirty_items().unwrap().is_empty());

        storage.history_delete(&hid).unwrap();
        let after_del = storage.history_list(10).unwrap();
        assert_eq!(after_del.len(), 1);
        assert_eq!(after_del[0].id, hid2);
        let tombstone_dirty = storage.get_dirty_items().unwrap();
        assert_eq!(tombstone_dirty.len(), 1);
        assert!(tombstone_dirty[0].deleted && tombstone_dirty[0].id == hid);

        storage.history_clear().unwrap();
        assert!(storage.history_list(10).unwrap().is_empty());
        let clear_dirty = storage.get_dirty_items().unwrap();
        assert!(clear_dirty
            .iter()
            .any(|r| r.id == hid2 && r.deleted && r.item_type == "history"));

        // Per-device settings never mark dirty and ignore remote setting items
        let custom_settings = AppSettings {
            ui_theme: "light".to_string(),
            language: "zh".to_string(),
            ..AppSettings::default()
        };
        storage.settings_save(custom_settings.clone()).unwrap();
        assert!(!storage
            .get_dirty_items()
            .unwrap()
            .iter()
            .any(|r| r.item_type == "setting"));
        let remote_settings = AppSettings {
            ui_theme: "dark".to_string(),
            ..AppSettings::default()
        };
        let remote_applied = storage
            .apply_remote_item(
                "setting",
                "default",
                Some(&serde_json::to_string(&remote_settings).unwrap()),
                99,
                false,
                &Utc::now().to_rfc3339(),
            )
            .unwrap();
        assert!(!remote_applied);
        assert_eq!(storage.settings_get().unwrap().ui_theme, "light");

        // Unknown future item_type is skipped safely
        assert!(!storage
            .apply_remote_item(
                "future_type",
                "x",
                Some("{}"),
                1,
                false,
                &Utc::now().to_rfc3339()
            )
            .unwrap());

        // Remote history entry & tombstone merge
        let remote_hist = ConnectionHistory {
            id: "remote-h1".to_string(),
            host_id: Some(newer.id.clone()),
            host_name: "remote-box".to_string(),
            hostname: "10.0.0.88".to_string(),
            port: 22,
            username: "ops".to_string(),
            protocol: "ssh".to_string(),
            connected_at: Utc::now().to_rfc3339(),
            duration_secs: Some(45),
            status: "disconnected".to_string(),
            updated_at: Utc::now().to_rfc3339(),
        };
        let remote_hist_json = serde_json::to_string(&remote_hist).unwrap();
        assert!(storage
            .apply_remote_item(
                "history",
                &remote_hist.id,
                Some(&remote_hist_json),
                1,
                false,
                &remote_hist.updated_at,
            )
            .unwrap());
        assert_eq!(storage.history_list(10).unwrap().len(), 1);
        assert!(storage
            .apply_remote_item(
                "history",
                &remote_hist.id,
                Some(&remote_hist_json),
                2,
                true,
                &Utc::now().to_rfc3339(),
            )
            .unwrap());
        assert!(storage.history_list(10).unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_connection_history_table_migrates_idempotently() {
        let dir = temp_vault_dir("legacy_hist");
        let db_path = dir.join(VAULT_DB_FILE);
        let salt = generate_random_bytes::<16>();
        let params = KdfParams {
            memory_kib: 8192,
            iterations: 1,
            parallelism: 1,
        };
        let keys = derive_vault_keys("migrate-pw", &salt, &params).unwrap();
        let (canary_ct, canary_nonce) =
            encrypt_b64(&keys.sync_enc_key, CANARY_PLAINTEXT, CANARY_AAD).unwrap();
        let meta = VaultMeta {
            kdf_salt_b64: B64.encode(salt),
            kdf_params: params,
            canary_nonce_b64: canary_nonce,
            canary_ciphertext_b64: canary_ct,
        };
        fs::write(
            dir.join(VAULT_META_FILE),
            serde_json::to_string(&meta).unwrap(),
        )
        .unwrap();

        // Create legacy table without updated_at, version, deleted, dirty
        {
            let conn = Connection::open(&db_path).unwrap();
            let pragma = keys.db_key_sqlcipher_pragma();
            conn.execute_batch(&format!(
                "PRAGMA key = \"{}\"; PRAGMA cipher_page_size = 4096;
                 CREATE TABLE connection_history (
                    id TEXT PRIMARY KEY,
                    host_id TEXT,
                    host_name TEXT NOT NULL,
                    hostname TEXT NOT NULL,
                    port INTEGER NOT NULL,
                    username TEXT NOT NULL,
                    protocol TEXT NOT NULL,
                    connected_at TEXT NOT NULL,
                    duration_secs INTEGER,
                    status TEXT NOT NULL
                 );
                 INSERT INTO connection_history VALUES (
                    'old-1', 'h1', 'legacy', '10.0.0.1', 22, 'root', 'ssh',
                    '2026-01-01T00:00:00Z', 10, 'disconnected'
                 );",
                *pragma
            ))
            .unwrap();
        }

        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.unlock_vault("migrate-pw").unwrap();
        let list = storage.history_list(10).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "old-1");
        assert_eq!(list[0].updated_at, "2026-01-01T00:00:00Z");

        // Re-open to verify idempotency
        storage.lock_vault().unwrap();
        storage.unlock_vault("migrate-pw").unwrap();
        assert_eq!(storage.history_list(10).unwrap().len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn history_prunes_beyond_max_15_and_keeps_newest() {
        let dir = temp_vault_dir("hist_cap_15");
        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.setup_vault("cap-password").unwrap();

        let host = storage
            .host_save(Host {
                id: String::new(),
                name: "cap-host".to_string(),
                hostname: "10.0.0.15".to_string(),
                port: 22,
                username: "ops".to_string(),
                group_id: None,
                tags: vec![],
                pinned: false,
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: Some("raspberrypi".to_string()),
            })
            .unwrap();

        let mut ids = Vec::new();
        for _ in 0..20 {
            ids.push(storage.history_record_start(&host, "ssh").unwrap());
        }

        let listed = storage.history_list(50).unwrap();
        assert_eq!(listed.len(), MAX_CONNECTION_HISTORY_ITEMS);
        let newest_expected: std::collections::HashSet<_> = ids[5..].iter().cloned().collect();
        let actual_ids: std::collections::HashSet<_> =
            listed.iter().map(|h| h.id.clone()).collect();
        assert_eq!(actual_ids, newest_expected);

        // Oldest 5 entries should be tombstoned and marked dirty for sync propagation.
        let dirty = storage.get_dirty_items().unwrap();
        for old_id in &ids[..5] {
            assert!(
                dirty
                    .iter()
                    .any(|r| r.item_type == "history" && &r.id == old_id && r.deleted),
                "Expected pruned history {old_id} to be dirty tombstone"
            );
        }

        // Applying a 16th remote history item prunes down to 15 without marking dirty.
        storage
            .mark_synced(
                &dirty
                    .iter()
                    .map(|r| (r.id.clone(), r.item_type.clone(), r.version))
                    .collect::<Vec<_>>(),
                &dirty.iter().map(|r| r.id.clone()).collect::<Vec<_>>(),
            )
            .unwrap();
        let future_ts = (Utc::now() + chrono::Duration::seconds(60)).to_rfc3339();
        let remote = ConnectionHistory {
            id: "remote-newest".to_string(),
            host_id: Some(host.id.clone()),
            host_name: host.name.clone(),
            hostname: host.hostname.clone(),
            port: 22,
            username: "ops".to_string(),
            protocol: "ssh".to_string(),
            connected_at: future_ts.clone(),
            duration_secs: Some(5),
            status: "connected".to_string(),
            updated_at: future_ts.clone(),
        };
        assert!(storage
            .apply_remote_item(
                "history",
                &remote.id,
                Some(&serde_json::to_string(&remote).unwrap()),
                1,
                false,
                &future_ts,
            )
            .unwrap());
        let after_remote = storage.history_list(50).unwrap();
        assert_eq!(after_remote.len(), MAX_CONNECTION_HISTORY_ITEMS);
        assert_eq!(after_remote[0].id, "remote-newest");
        assert!(storage.get_dirty_items().unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn host_icon_roundtrip_and_legacy_hosts_table_migrates_idempotently() {
        let dir = temp_vault_dir("legacy_host_icon");
        let db_path = dir.join(VAULT_DB_FILE);
        let salt = generate_random_bytes::<16>();
        let params = KdfParams {
            memory_kib: 8192,
            iterations: 1,
            parallelism: 1,
        };
        let keys = derive_vault_keys("icon-pw", &salt, &params).unwrap();
        let (canary_ct, canary_nonce) =
            encrypt_b64(&keys.sync_enc_key, CANARY_PLAINTEXT, CANARY_AAD).unwrap();
        let meta = VaultMeta {
            kdf_salt_b64: B64.encode(salt),
            kdf_params: params,
            canary_nonce_b64: canary_nonce,
            canary_ciphertext_b64: canary_ct,
        };
        fs::write(
            dir.join(VAULT_META_FILE),
            serde_json::to_string(&meta).unwrap(),
        )
        .unwrap();

        // Create legacy hosts table without icon column.
        {
            let conn = Connection::open(&db_path).unwrap();
            let pragma = keys.db_key_sqlcipher_pragma();
            conn.execute_batch(&format!(
                "PRAGMA key = \"{}\"; PRAGMA cipher_page_size = 4096;
                 CREATE TABLE hosts (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    hostname TEXT NOT NULL,
                    port INTEGER NOT NULL,
                    username TEXT NOT NULL,
                    group_id TEXT,
                    tags_json TEXT NOT NULL,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    protocol TEXT NOT NULL,
                    auth_type TEXT NOT NULL,
                    password TEXT,
                    key_id TEXT,
                    certificate TEXT,
                    jump_host_id TEXT,
                    proxy_type TEXT NOT NULL,
                    proxy_host TEXT,
                    proxy_port INTEGER,
                    proxy_username TEXT,
                    proxy_password TEXT,
                    agent_forwarding INTEGER NOT NULL DEFAULT 0,
                    keepalive_interval_secs INTEGER NOT NULL DEFAULT 30,
                    auto_reconnect INTEGER NOT NULL DEFAULT 1,
                    notes TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    version INTEGER NOT NULL DEFAULT 1,
                    deleted INTEGER NOT NULL DEFAULT 0,
                    dirty INTEGER NOT NULL DEFAULT 1
                 );
                 INSERT INTO hosts VALUES (
                    'legacy-h1', 'old-box', '10.0.0.5', 22, 'root', NULL, '[]', 0,
                    'ssh', 'password', NULL, NULL, NULL, NULL, 'none', NULL, NULL, NULL, NULL,
                    0, 30, 1, NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1, 0, 0
                 );",
                *pragma
            ))
            .unwrap();
        }

        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.unlock_vault("icon-pw").unwrap();
        let legacy = storage.host_get("legacy-h1").unwrap();
        assert_eq!(legacy.icon, None);

        let mut updated = legacy;
        updated.icon = Some("archlinux".to_string());
        storage.host_save(updated).unwrap();
        let reloaded = storage.host_get("legacy-h1").unwrap();
        assert_eq!(reloaded.icon.as_deref(), Some("archlinux"));

        // Verify sync JSON carries icon field.
        let dirty = storage.get_dirty_items().unwrap();
        let host_rec = dirty.iter().find(|r| r.id == "legacy-h1").unwrap();
        let synced: Host = serde_json::from_str(&host_rec.plaintext_json).unwrap();
        assert_eq!(synced.icon.as_deref(), Some("archlinux"));

        // Re-open to verify migration idempotency.
        storage.lock_vault().unwrap();
        storage.unlock_vault("icon-pw").unwrap();
        assert_eq!(
            storage.host_get("legacy-h1").unwrap().icon.as_deref(),
            Some("archlinux")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_credentials_metadata_and_master_key_update() {
        let dir = temp_vault_dir("rekey");
        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.setup_vault("initial-password").unwrap();

        storage
            .save_sync_kv("server_url", Some("https://sync.example.com"))
            .unwrap();
        storage
            .save_sync_kv("email", Some("admin@portus.local"))
            .unwrap();
        storage.save_sync_kv("role", Some("admin")).unwrap();
        storage
            .save_sync_kv("display_name", Some("Alice Admin"))
            .unwrap();
        storage
            .save_sync_kv("must_change_password", Some("true"))
            .unwrap();

        let creds = storage.load_sync_credentials().unwrap();
        assert_eq!(creds.role.as_deref(), Some("admin"));
        assert_eq!(creds.display_name.as_deref(), Some("Alice Admin"));
        assert!(creds.must_change_password);

        storage.save_sync_kv("display_name", None).unwrap();
        storage
            .save_sync_kv("must_change_password", Some("false"))
            .unwrap();
        let creds2 = storage.load_sync_credentials().unwrap();
        assert_eq!(creds2.display_name, None);
        assert!(!creds2.must_change_password);

        let host = storage
            .host_save(Host {
                id: String::new(),
                name: "rekey-host".to_string(),
                hostname: "10.1.2.3".to_string(),
                port: 22,
                username: "root".to_string(),
                group_id: None,
                tags: vec![],
                pinned: false,
                protocol: "ssh".to_string(),
                auth_type: "password".to_string(),
                password: Some("secret".to_string()),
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: None,
            })
            .unwrap();
        storage
            .mark_synced(
                &[(host.id.clone(), "host".to_string(), 1)],
                std::slice::from_ref(&host.id),
            )
            .unwrap();
        assert!(storage.get_dirty_items().unwrap().is_empty());
        assert_eq!(storage.get_all_sync_items().unwrap().len(), 1);

        let new_salt = generate_random_bytes::<16>();
        let new_params = KdfParams {
            memory_kib: 8192,
            iterations: 1,
            parallelism: 1,
        };
        let new_keys = derive_vault_keys("rotated-password", &new_salt, &new_params).unwrap();
        storage
            .update_vault_master_key(B64.encode(new_salt), new_params, new_keys)
            .unwrap();

        storage.lock_vault().unwrap();
        assert!(storage.unlock_vault("initial-password").is_err());
        storage.unlock_vault("rotated-password").unwrap();
        assert_eq!(storage.host_get(&host.id).unwrap().hostname, "10.1.2.3");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn client_prefs_auto_unlock_server_url_and_reset_recovery() {
        let dir = temp_vault_dir("prefs");
        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.setup_vault("alpha-password").unwrap();
        storage
            .save_server_url("https://portus.example.com/")
            .unwrap();

        let status = storage.vault_status().unwrap();
        assert_eq!(
            status.saved_server_url.as_deref(),
            Some("https://portus.example.com")
        );
        assert_eq!(status.lock_timeout_minutes, None);

        // Simulated restart with Never lock (default None) auto-unlocks.
        let restarted = VaultStorage::new(dir.clone()).unwrap();
        let auto_status = restarted.try_auto_unlock().unwrap();
        assert!(auto_status.unlocked);
        assert_eq!(
            auto_status.saved_server_url.as_deref(),
            Some("https://portus.example.com")
        );

        // Explicit lock clears cached session key so restart remains locked until password entry.
        restarted.lock_vault().unwrap();
        let after_explicit_lock = VaultStorage::new(dir.clone()).unwrap();
        assert!(!after_explicit_lock.try_auto_unlock().unwrap().unlocked);

        // Lock on exit (Some(0)) does not auto-unlock after restart.
        after_explicit_lock.unlock_vault("alpha-password").unwrap();
        after_explicit_lock
            .set_lock_timeout_minutes(Some(0))
            .unwrap();
        let restarted_on_exit = VaultStorage::new(dir.clone()).unwrap();
        assert!(!restarted_on_exit.try_auto_unlock().unwrap().unlocked);

        // Timed timeout (Some(5)) auto-unlocks while fresh, then locks once stale.
        restarted_on_exit.unlock_vault("alpha-password").unwrap();
        restarted_on_exit.set_lock_timeout_minutes(Some(5)).unwrap();
        let restarted_fresh = VaultStorage::new(dir.clone()).unwrap();
        assert!(restarted_fresh.try_auto_unlock().unwrap().unlocked);

        // Simulate 10 minutes of inactivity.
        {
            let _guard = restarted_fresh.prefs_lock.lock().unwrap();
            let mut prefs = restarted_fresh.read_prefs_unlocked();
            prefs.last_activity_at =
                Some((Utc::now() - chrono::Duration::minutes(10)).to_rfc3339());
            restarted_fresh.write_prefs_unlocked(&prefs).unwrap();
        }
        let restarted_stale = VaultStorage::new(dir.clone()).unwrap();
        assert!(!restarted_stale.try_auto_unlock().unwrap().unlocked);

        // Relogin required clears cached session key while preserving saved_server_url.
        restarted_stale.unlock_vault("alpha-password").unwrap();
        restarted_stale.set_lock_timeout_minutes(None).unwrap();
        restarted_stale
            .set_relogin_required(true, Some("Device was revoked".to_string()))
            .unwrap();
        let after_revoke = VaultStorage::new(dir.clone()).unwrap();
        let revoke_status = after_revoke.try_auto_unlock().unwrap();
        assert!(!revoke_status.unlocked);
        assert!(revoke_status.relogin_required);
        assert_eq!(
            revoke_status.relogin_reason.as_deref(),
            Some("Device was revoked")
        );
        assert_eq!(
            revoke_status.saved_server_url.as_deref(),
            Some("https://portus.example.com")
        );

        // Resetting vault with new server KDF recovers cleanly and keeps saved_server_url.
        let new_salt = generate_random_bytes::<16>();
        let new_params = KdfParams {
            memory_kib: 8192,
            iterations: 1,
            parallelism: 1,
        };
        let new_keys = derive_vault_keys("server-reset-password", &new_salt, &new_params).unwrap();
        let recovered = after_revoke
            .reset_vault_and_setup_with_server_kdf(B64.encode(new_salt), new_params, new_keys)
            .unwrap();
        assert!(recovered.unlocked);
        assert_eq!(
            recovered.saved_server_url.as_deref(),
            Some("https://portus.example.com")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_remote_item_skips_clean_echo_and_applies_updates_and_deletes() {
        let dir = temp_vault_dir("echo_dedup");
        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.setup_vault("test-master-password").unwrap();

        let host = storage
            .host_save(Host {
                id: String::new(),
                name: "edge-1".to_string(),
                hostname: "10.0.0.50".to_string(),
                port: 22,
                username: "ops".to_string(),
                group_id: None,
                tags: vec!["prod".to_string()],
                pinned: false,
                protocol: "ssh".to_string(),
                auth_type: "password".to_string(),
                password: Some("secret".to_string()),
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: None,
            })
            .unwrap();

        storage
            .mark_synced(
                &[(host.id.clone(), "host".to_string(), 1)],
                std::slice::from_ref(&host.id),
            )
            .unwrap();

        let json = serde_json::to_string(&host).unwrap();

        // Identical clean local row echoed back from server pull -> returns false (not double-counted).
        let applied_echo = storage
            .apply_remote_item("host", &host.id, Some(&json), 1, false, &host.updated_at)
            .unwrap();
        assert!(!applied_echo);

        // Same version with newer timestamp -> applies and returns true.
        let newer_ts = (Utc::now() + chrono::Duration::seconds(5)).to_rfc3339();
        let mut updated_host = host.clone();
        updated_host.name = "edge-1-renamed".to_string();
        let updated_json = serde_json::to_string(&updated_host).unwrap();
        let applied_update = storage
            .apply_remote_item("host", &host.id, Some(&updated_json), 1, false, &newer_ts)
            .unwrap();
        assert!(applied_update);
        assert_eq!(storage.host_get(&host.id).unwrap().name, "edge-1-renamed");

        // Remote delete at version 2 -> hides host and returns true.
        let applied_delete = storage
            .apply_remote_item("host", &host.id, Some(&updated_json), 2, true, &newer_ts)
            .unwrap();
        assert!(applied_delete);
        assert!(storage.host_list().unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn offline_pull_preserves_dirty_local_edits_and_auto_check_updates_is_local_only() {
        let dir = temp_vault_dir("offline_conflict_safe");
        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.setup_vault("test-master-password").unwrap();

        assert_eq!(storage.count_dirty_items().unwrap(), 0);

        // Changing auto_check_updates creates zero dirty sync records
        let mut settings = storage.settings_get().unwrap();
        settings.auto_check_updates = false;
        storage.settings_save(settings).unwrap();
        assert_eq!(storage.count_dirty_items().unwrap(), 0);
        assert!(!storage.settings_get().unwrap().auto_check_updates);

        // Remote setting payload must never overwrite local auto_check_updates
        let remote_setting_json = serde_json::json!({
            "theme": "dracula",
            "fontFamily": "monospace",
            "fontSize": 18,
            "copyOnSelect": true,
            "scrollback": 5000,
            "customServerUrl": "",
            "autoCheckUpdates": true,
            "virtualKeyboardKeys": ["Esc"]
        })
        .to_string();
        assert!(!storage
            .apply_remote_item(
                "setting",
                "global",
                Some(&remote_setting_json),
                99,
                false,
                &Utc::now().to_rfc3339(),
            )
            .unwrap());
        assert!(!storage.settings_get().unwrap().auto_check_updates);

        // Create a dirty local host
        let host = storage
            .host_save(Host {
                id: String::new(),
                name: "local-edited".to_string(),
                hostname: "10.0.0.99".to_string(),
                port: 22,
                username: "ops".to_string(),
                group_id: None,
                tags: vec!["offline".to_string()],
                pinned: true,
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: None,
            })
            .unwrap();
        assert_eq!(storage.count_dirty_items().unwrap(), 1);

        // Incoming pull with higher version MUST NOT clobber dirty local record, and bumps local version.
        let mut remote_host = host.clone();
        remote_host.name = "remote-older-overwrite".to_string();
        let remote_json = serde_json::to_string(&remote_host).unwrap();
        let future_ts = (Utc::now() + chrono::Duration::minutes(5)).to_rfc3339();
        let applied = storage
            .apply_remote_item("host", &host.id, Some(&remote_json), 5, false, &future_ts)
            .unwrap();
        assert!(!applied);
        assert_eq!(storage.host_get(&host.id).unwrap().name, "local-edited");
        assert_eq!(storage.count_dirty_items().unwrap(), 1);
        let dirty = storage.get_dirty_items().unwrap();
        assert_eq!(dirty.len(), 1);
        assert_eq!(dirty[0].version, 6);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_vault_import_atomic_commit_and_rollback() {
        let dir = std::env::temp_dir().join(format!("portus-atomic-import-{}", Uuid::new_v4()));
        let storage = VaultStorage::new(dir.clone()).unwrap();
        storage.setup_vault("master-pass-123").unwrap();

        let existing = storage
            .host_save(Host {
                id: "existing-host".to_string(),
                name: "existing".to_string(),
                hostname: "10.0.0.1".to_string(),
                port: 22,
                username: "root".to_string(),
                group_id: None,
                tags: vec![],
                pinned: false,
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: None,
            })
            .unwrap();

        // Failing import: valid group + valid host + invalid host (port 0) must roll back everything.
        let bad_bundle = VaultImportBundle {
            groups: vec![HostGroup {
                id: "grp-bad".to_string(),
                name: "ShouldRollback".to_string(),
                parent_id: None,
                icon: None,
                color: None,
                created_at: String::new(),
                updated_at: String::new(),
            }],
            hosts: vec![
                Host {
                    id: "host-good-before-fail".to_string(),
                    name: "good-first".to_string(),
                    hostname: "10.0.0.2".to_string(),
                    port: 22,
                    username: "ops".to_string(),
                    group_id: Some("grp-bad".to_string()),
                    tags: vec!["rollback".to_string()],
                    pinned: false,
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
                    created_at: String::new(),
                    updated_at: String::new(),
                    icon: None,
                },
                Host {
                    id: "host-bad-port".to_string(),
                    name: "bad-port".to_string(),
                    hostname: "10.0.0.3".to_string(),
                    port: 0,
                    username: "ops".to_string(),
                    group_id: None,
                    tags: vec![],
                    pinned: false,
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
                    created_at: String::new(),
                    updated_at: String::new(),
                    icon: None,
                },
            ],
            ..Default::default()
        };
        assert!(storage.vault_import_atomic(bad_bundle).is_err());
        assert_eq!(storage.group_list().unwrap().len(), 0);
        let hosts_after_fail = storage.host_list().unwrap();
        assert_eq!(hosts_after_fail.len(), 1);
        assert_eq!(hosts_after_fail[0].id, existing.id);

        // Valid import commits atomically and marks records dirty for sync.
        let good_bundle = VaultImportBundle {
            groups: vec![HostGroup {
                id: "grp-ok".to_string(),
                name: "Imported".to_string(),
                parent_id: None,
                icon: None,
                color: None,
                created_at: String::new(),
                updated_at: String::new(),
            }],
            hosts: vec![Host {
                id: "host-ok".to_string(),
                name: "imported-node".to_string(),
                hostname: "10.0.0.10".to_string(),
                port: 2222,
                username: "admin".to_string(),
                group_id: Some("grp-ok".to_string()),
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
                created_at: String::new(),
                updated_at: String::new(),
                icon: None,
            }],
            snippets: vec![Snippet {
                id: "snip-ok".to_string(),
                name: "Uptime".to_string(),
                group_name: "General".to_string(),
                command: "uptime".to_string(),
                description: None,
                variables: vec![],
                created_at: String::new(),
                updated_at: String::new(),
            }],
            ..Default::default()
        };
        let report = storage.vault_import_atomic(good_bundle).unwrap();
        assert_eq!(report.groups_written, 1);
        assert_eq!(report.hosts_written, 1);
        assert_eq!(report.snippets_written, 1);
        assert_eq!(storage.group_list().unwrap().len(), 1);
        assert_eq!(storage.host_list().unwrap().len(), 2);
        assert_eq!(storage.snippet_list().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }
}
