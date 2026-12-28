use serde::{Deserialize, Serialize};

// ============================================================================
// Shared Domain Data Models (Contract B - camelCase)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    pub id: String,
    pub name: String,
    pub hostname: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    pub protocol: String,
    pub auth_type: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub certificate: Option<String>,
    #[serde(default)]
    pub jump_host_id: Option<String>,
    pub proxy_type: String,
    #[serde(default)]
    pub proxy_host: Option<String>,
    #[serde(default)]
    pub proxy_port: Option<u16>,
    #[serde(default)]
    pub proxy_username: Option<String>,
    #[serde(default)]
    pub proxy_password: Option<String>,
    #[serde(default)]
    pub agent_forwarding: bool,
    #[serde(default = "default_keepalive")]
    pub keepalive_interval_secs: u64,
    #[serde(default = "default_true")]
    pub auto_reconnect: bool,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

fn default_keepalive() -> u64 {
    30
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub id: String,
    pub name: String,
    pub key_type: String,
    pub public_key: String,
    pub private_key: String,
    #[serde(default)]
    pub passphrase: Option<String>,
    #[serde(default)]
    pub certificate: Option<String>,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub group_name: String,
    pub command: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub variables: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortForwardRule {
    pub id: String,
    pub name: String,
    pub host_id: String,
    pub forward_type: String,
    pub bind_address: String,
    pub bind_port: u16,
    #[serde(default)]
    pub target_host: Option<String>,
    #[serde(default)]
    pub target_port: Option<u16>,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionHistory {
    pub id: String,
    #[serde(default)]
    pub host_id: Option<String>,
    pub host_name: String,
    pub hostname: String,
    pub port: u16,
    pub username: String,
    pub protocol: String,
    pub connected_at: String,
    #[serde(default)]
    pub duration_secs: Option<i64>,
    pub status: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub permissions: String,
    pub mode: u32,
    pub modified_at: String,
}

fn default_language() -> String {
    "en".to_string()
}

fn default_cursor_style() -> String {
    "block".to_string()
}

fn default_ui_theme() -> String {
    "system".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String,
    pub font_family: String,
    pub font_size: u16,
    pub copy_on_select: bool,
    pub scrollback: u32,
    pub custom_server_url: String,
    pub auto_check_updates: bool,
    pub virtual_keyboard_keys: Vec<String>,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_cursor_style")]
    pub cursor_style: String,
    #[serde(default = "default_ui_theme")]
    pub ui_theme: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "tokyo-night".to_string(),
            font_family: "\"JetBrains Mono\", monospace".to_string(),
            font_size: 14,
            copy_on_select: false,
            scrollback: 5000,
            custom_server_url: String::new(),
            auto_check_updates: true,
            virtual_keyboard_keys: vec![
                "Esc".to_string(),
                "Tab".to_string(),
                "Ctrl".to_string(),
                "Alt".to_string(),
                "Up".to_string(),
                "Down".to_string(),
                "Left".to_string(),
                "Right".to_string(),
                "|".to_string(),
                "/".to_string(),
                "~".to_string(),
                "-".to_string(),
                "_".to_string(),
                "Home".to_string(),
                "End".to_string(),
            ],
            language: default_language(),
            cursor_style: default_cursor_style(),
            ui_theme: default_ui_theme(),
        }
    }
}

// ============================================================================
// Contract B Command Return DTOs (camelCase)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub initialized: bool,
    pub unlocked: bool,
    #[serde(default)]
    pub saved_server_url: Option<String>,
    #[serde(default)]
    pub lock_timeout_minutes: Option<i64>,
    #[serde(default)]
    pub relogin_required: bool,
    #[serde(default)]
    pub relogin_reason: Option<String>,
    #[serde(default)]
    pub session_expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigImportResult {
    pub imported_count: usize,
    pub hosts: Vec<Host>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyDeployResult {
    pub success: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetExecHostResult {
    pub host_id: String,
    pub host_name: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionInfo {
    pub session_id: String,
    pub protocol: String,
    pub host_name: Option<String>,
    pub mosh_port: Option<u16>,
    pub mosh_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpOpenResult {
    pub sftp_id: String,
    pub home_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpListResult {
    pub path: String,
    pub entries: Vec<SftpEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStats {
    pub rule_id: String,
    pub active: bool,
    pub active_connections: u64,
    pub bytes_tx: u64,
    pub bytes_rx: u64,
    pub started_at: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub configured: bool,
    pub logged_in: bool,
    pub server_url: Option<String>,
    pub email: Option<String>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub last_synced_at: Option<String>,
    pub server_cursor: i64,
    pub syncing: bool,
    pub ws_connected: bool,
    pub last_error: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub must_change_password: bool,
    #[serde(default)]
    pub offline: bool,
    #[serde(default)]
    pub offline_reason: Option<String>,
    #[serde(default)]
    pub pending_changes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerHealth {
    pub status: String,
    pub db: String,
    pub server_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub pushed: usize,
    pub pulled: usize,
    pub conflicts_resolved: usize,
    pub server_cursor: i64,
    pub synced_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncDevice {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub os_version: String,
    pub app_version: String,
    pub last_seen_at: String,
    pub created_at: String,
    pub revoked: bool,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub supported: bool,
    pub available: bool,
    pub current_version: Option<String>,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: String,
    pub arch: String,
    pub is_mobile: bool,
    pub is_desktop: bool,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultImportBundle {
    #[serde(default)]
    pub groups: Vec<HostGroup>,
    #[serde(default)]
    pub hosts: Vec<Host>,
    #[serde(default)]
    pub keys: Vec<SshKey>,
    #[serde(default)]
    pub snippets: Vec<Snippet>,
    #[serde(default)]
    pub tunnels: Vec<PortForwardRule>,
    #[serde(default)]
    pub settings: Option<AppSettings>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultImportReport {
    pub groups_written: usize,
    pub hosts_written: usize,
    pub keys_written: usize,
    pub snippets_written: usize,
    pub tunnels_written: usize,
    pub settings_applied: bool,
}

// ============================================================================
// Contract B Events (camelCase)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalDataEvent {
    pub session_id: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStatusEvent {
    pub session_id: String,
    pub status: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpProgressEvent {
    pub transfer_id: String,
    pub direction: String,
    pub local_path: String,
    pub remote_path: String,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgressEvent {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub status: String,
    pub error: Option<String>,
}

// ============================================================================
// Contract A Server Wire Models (snake_case)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ServerHealthResponse {
    pub status: String,
    pub db: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct KdfParams {
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

impl Default for KdfParams {
    fn default() -> Self {
        Self {
            memory_kib: 65536,
            iterations: 3,
            parallelism: 1,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct RegisterRequest {
    pub email: String,
    pub auth_verifier: String,
    pub kdf_salt: String,
    pub kdf_params: KdfParams,
    pub device_name: String,
    pub platform: String,
    pub os_version: String,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct KdfParamsRequest {
    pub email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct KdfParamsResponse {
    pub kdf_salt: String,
    pub kdf_params: KdfParams,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct LoginRequest {
    pub email: String,
    pub auth_verifier: String,
    pub device_name: String,
    pub platform: String,
    pub os_version: String,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AuthResponse {
    pub user_id: String,
    pub device_id: String,
    pub kdf_salt: String,
    pub kdf_params: KdfParams,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub must_change_password: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct RefreshRequest {
    pub refresh_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct RefreshResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ServerDeviceInfo {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub os_version: String,
    pub app_version: String,
    pub last_seen_at: String,
    pub created_at: String,
    pub revoked: bool,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DevicesResponse {
    #[serde(default)]
    pub devices: Vec<ServerDeviceInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncPushItem {
    pub id: String,
    pub item_type: String,
    pub ciphertext: String,
    pub nonce: String,
    pub version: i64,
    pub deleted: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncPushRequest {
    pub items: Vec<SyncPushItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncItemWithCursor {
    pub id: String,
    pub item_type: String,
    pub ciphertext: String,
    pub nonce: String,
    pub version: i64,
    pub deleted: bool,
    pub updated_at: String,
    pub server_cursor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncPushResponse {
    #[serde(default)]
    pub accepted: Vec<String>,
    #[serde(default)]
    pub conflicts: Vec<SyncItemWithCursor>,
    pub server_cursor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncPullResponse {
    #[serde(default)]
    pub items: Vec<SyncItemWithCursor>,
    pub server_cursor: i64,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct WsSyncAvailableMessage {
    #[serde(rename = "type")]
    pub msg_type: String,
    pub server_cursor: i64,
    pub from_device_id: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_settings_legacy_json_defaults_language_to_en() {
        let legacy = r#"{
            "theme": "tokyo-night",
            "fontFamily": "\"JetBrains Mono\", monospace",
            "fontSize": 14,
            "copyOnSelect": false,
            "scrollback": 5000,
            "customServerUrl": "",
            "customUpdaterUrl": "",
            "autoCheckUpdates": true,
            "virtualKeyboardKeys": ["Esc", "Tab"]
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("parse legacy AppSettings");
        assert_eq!(parsed.language, "en");
        assert_eq!(parsed.cursor_style, "block");
        assert_eq!(parsed.ui_theme, "system");
        assert!(parsed.auto_check_updates);
        let serialized = serde_json::to_string(&parsed).expect("serialize AppSettings");
        assert!(!serialized.contains("customUpdaterUrl"));
    }
}
