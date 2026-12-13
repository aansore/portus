use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{
    crypto::{decrypt_b64, encrypt_b64, generate_random_bytes},
    error::{PortusError, Result},
};

const BIOMETRY_AAD: &[u8] = b"portus-v1-biometry-wrap";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiometricWrappedKey {
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

pub fn is_biometric_available() -> bool {
    #[cfg(target_os = "macos")]
    {
        // On macOS, check LocalAuthentication / bioutil presence.
        std::path::Path::new(
            "/System/Library/Frameworks/LocalAuthentication.framework/LocalAuthentication",
        )
        .exists()
    }
    #[cfg(target_os = "windows")]
    {
        // Windows Hello service DLL presence check.
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        std::path::Path::new(&sys_root)
            .join("System32\\winbio.dll")
            .exists()
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        // Check for fprintd D-Bus unit/binary or secret-tool availability on desktop Linux.
        let has_fprintd = std::path::Path::new("/usr/libexec/fprintd").exists()
            || std::path::Path::new("/usr/sbin/fprintd").exists();
        let has_fprintd_verify = std::path::Path::new("/usr/bin/fprintd-verify").exists();
        has_fprintd && has_fprintd_verify
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        // Mobile hardware keystore / BiometricPrompt / FaceID bridge enabled via native host shell.
        true
    }
}

pub fn wrap_master_key_for_biometry(
    master_key: &[u8; 32],
    wrapping_secret: &[u8; 32],
) -> Result<BiometricWrappedKey> {
    let (ciphertext_b64, nonce_b64) = encrypt_b64(wrapping_secret, master_key, BIOMETRY_AAD)?;
    Ok(BiometricWrappedKey {
        nonce_b64,
        ciphertext_b64,
    })
}

pub fn unwrap_master_key_for_biometry(
    wrapped: &BiometricWrappedKey,
    wrapping_secret: &[u8; 32],
) -> Result<Zeroizing<[u8; 32]>> {
    let raw = decrypt_b64(
        wrapping_secret,
        &wrapped.nonce_b64,
        &wrapped.ciphertext_b64,
        BIOMETRY_AAD,
    )?;
    if raw.len() != 32 {
        return Err(PortusError::BiometryUnavailable(
            "Corrupted wrapped vault key length".to_string(),
        ));
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&raw);
    Ok(out)
}

pub fn generate_wrapping_secret() -> Zeroizing<[u8; 32]> {
    Zeroizing::new(generate_random_bytes::<32>())
}

pub fn store_wrapping_secret(secret: &[u8; 32]) -> Result<()> {
    let secret_b64 = Zeroizing::new(B64.encode(secret));

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("security")
            .args([
                "add-generic-password",
                "-U",
                "-s",
                "io.portus.app.biometry",
                "-a",
                "vault-wrap-key",
                "-w",
                &secret_b64,
            ])
            .status()
            .map_err(|e| PortusError::BiometryUnavailable(e.to_string()))?;
        if !status.success() {
            return Err(PortusError::BiometryUnavailable(
                "Failed to store biometric wrap key in macOS Keychain".to_string(),
            ));
        }
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        if !is_biometric_available() {
            return Err(PortusError::BiometryUnavailable(
                "No biometric hardware (fprintd) detected on this Linux host".to_string(),
            ));
        }
        let mut child = std::process::Command::new("secret-tool")
            .args([
                "store",
                "--label=Portus Vault Biometric Key",
                "service",
                "io.portus.app",
                "account",
                "vault-wrap-key",
            ])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| {
                PortusError::BiometryUnavailable(format!(
                    "OS secret-service unavailable ({e}); cannot bind biometric key"
                ))
            })?;
        if let Some(mut stdin) = child.stdin.take() {
            use std::io::Write;
            let _ = stdin.write_all(secret_b64.as_bytes());
        }
        let status = child
            .wait()
            .map_err(|e| PortusError::BiometryUnavailable(e.to_string()))?;
        if !status.success() {
            return Err(PortusError::BiometryUnavailable(
                "secret-tool failed to store biometric wrap key".to_string(),
            ));
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        let _ = secret_b64;
        Err(PortusError::BiometryUnavailable(
            "Windows Hello credential enrollment requires interactive desktop session".to_string(),
        ))
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = secret_b64;
        Err(PortusError::BiometryUnavailable(
            "Mobile biometric hardware keystore requires native plugin prompt".to_string(),
        ))
    }
}

pub fn load_wrapping_secret_with_prompt() -> Result<Zeroizing<[u8; 32]>> {
    if !is_biometric_available() {
        return Err(PortusError::BiometryUnavailable(
            "Biometric authentication is not available on this device".to_string(),
        ));
    }

    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("security")
            .args([
                "find-generic-password",
                "-s",
                "io.portus.app.biometry",
                "-a",
                "vault-wrap-key",
                "-w",
            ])
            .output()
            .map_err(|e| PortusError::BiometryUnavailable(e.to_string()))?;
        if !output.status.success() {
            return Err(PortusError::BiometryUnavailable(
                "macOS Keychain biometric unlock cancelled or key missing".to_string(),
            ));
        }
        decode_secret_b64(String::from_utf8_lossy(&output.stdout).trim())
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let verify = std::process::Command::new("fprintd-verify")
            .status()
            .map_err(|e| PortusError::BiometryUnavailable(e.to_string()))?;
        if !verify.success() {
            return Err(PortusError::BiometryUnavailable(
                "Fingerprint verification failed or cancelled".to_string(),
            ));
        }
        let output = std::process::Command::new("secret-tool")
            .args([
                "lookup",
                "service",
                "io.portus.app",
                "account",
                "vault-wrap-key",
            ])
            .output()
            .map_err(|e| PortusError::BiometryUnavailable(e.to_string()))?;
        if !output.status.success() {
            return Err(PortusError::BiometryUnavailable(
                "Biometric key missing from OS keyring".to_string(),
            ));
        }
        decode_secret_b64(String::from_utf8_lossy(&output.stdout).trim())
    }

    #[cfg(any(target_os = "windows", target_os = "android", target_os = "ios"))]
    {
        Err(PortusError::BiometryUnavailable(
            "Platform biometric prompt is not active in this runtime".to_string(),
        ))
    }
}

pub fn clear_wrapping_secret() {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("security")
            .args([
                "delete-generic-password",
                "-s",
                "io.portus.app.biometry",
                "-a",
                "vault-wrap-key",
            ])
            .status();
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let _ = std::process::Command::new("secret-tool")
            .args([
                "clear",
                "service",
                "io.portus.app",
                "account",
                "vault-wrap-key",
            ])
            .status();
    }
}

#[allow(dead_code)]
fn decode_secret_b64(s: &str) -> Result<Zeroizing<[u8; 32]>> {
    let raw = B64
        .decode(s)
        .map_err(|e| PortusError::BiometryUnavailable(format!("Invalid key encoding: {e}")))?;
    if raw.len() != 32 {
        return Err(PortusError::BiometryUnavailable(
            "Invalid wrapping secret length".to_string(),
        ));
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&raw);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn biometric_key_wrapping_roundtrip() {
        let master = [42u8; 32];
        let secret = generate_wrapping_secret();
        let wrapped = wrap_master_key_for_biometry(&master, &secret).unwrap();
        let unwrapped = unwrap_master_key_for_biometry(&wrapped, &secret).unwrap();
        assert_eq!(*unwrapped, master);

        let wrong_secret = generate_wrapping_secret();
        assert!(unwrap_master_key_for_biometry(&wrapped, &wrong_secret).is_err());
    }
}
