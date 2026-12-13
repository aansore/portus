use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PortusError {
    #[error("Vault is locked. Please unlock with your master password.")]
    VaultLocked,

    #[error("Vault is not initialized yet.")]
    VaultNotInitialized,

    #[error("Vault is already initialized.")]
    VaultAlreadyInitialized,

    #[error("Invalid master password.")]
    InvalidMasterPassword,

    #[error("Biometric unlock is unavailable: {0}")]
    BiometryUnavailable(String),

    #[error("Resource not found: {0}")]
    NotFound(String),

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Cryptographic error: {0}")]
    Crypto(String),

    #[error("Storage error: {0}")]
    Storage(String),

    #[error("SSH error: {0}")]
    Ssh(String),

    #[error("SFTP error: {0}")]
    Sftp(String),

    #[error("Tunnel error: {0}")]
    Tunnel(String),

    #[error("Local PTY error: {0}")]
    Pty(String),

    #[error("Mosh error: {0}")]
    Mosh(String),

    #[error("Sync error: {0}")]
    Sync(String),

    #[error("Updater error: {0}")]
    Updater(String),

    #[error("Unsupported operation: {0}")]
    Unsupported(String),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serialization error: {0}")]
    Serde(#[from] serde_json::Error),

    #[error("HTTP request error: {0}")]
    Reqwest(#[from] reqwest::Error),

    #[error("Database error: {0}")]
    Rusqlite(#[from] rusqlite::Error),
}

impl Serialize for PortusError {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, PortusError>;
