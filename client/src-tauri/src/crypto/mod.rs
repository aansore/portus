use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hkdf::Hkdf;
use rand::{rngs::OsRng, RngCore};
use russh_keys::{
    decode_secret_key,
    ssh_key::{LineEnding, PrivateKey},
    Algorithm as SshAlgorithm, HashAlg,
};
use sha2::Sha256;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::{
    error::{PortusError, Result},
    models::KdfParams,
};

const HKDF_INFO_AUTH_VERIFIER: &[u8] = b"portus-v1-auth-verifier";
const HKDF_INFO_DB_KEY: &[u8] = b"portus-v1-sqlcipher-db-key";
const HKDF_INFO_SYNC_ENC_KEY: &[u8] = b"portus-v1-e2ee-sync-key";

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct DerivedVaultKeys {
    pub master_key: [u8; 32],
    pub auth_verifier: [u8; 32],
    pub db_key: [u8; 32],
    pub sync_enc_key: [u8; 32],
}

impl DerivedVaultKeys {
    pub fn auth_verifier_b64(&self) -> Zeroizing<String> {
        Zeroizing::new(B64.encode(self.auth_verifier))
    }

    pub fn db_key_sqlcipher_pragma(&self) -> Zeroizing<String> {
        Zeroizing::new(format!("x'{}'", hex::encode(self.db_key)))
    }
}

pub fn generate_random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    OsRng.fill_bytes(&mut buf);
    buf
}

pub fn derive_master_key(
    master_password: &str,
    salt: &[u8],
    params: &KdfParams,
) -> Result<Zeroizing<[u8; 32]>> {
    if master_password.is_empty() {
        return Err(PortusError::InvalidInput(
            "Master password cannot be empty".to_string(),
        ));
    }
    if salt.len() < 8 {
        return Err(PortusError::Crypto(
            "Argon2id salt must be at least 8 bytes".to_string(),
        ));
    }

    let argon_params = Params::new(
        params.memory_kib,
        params.iterations,
        params.parallelism,
        Some(32),
    )
    .map_err(|e| PortusError::Crypto(format!("Invalid Argon2id parameters: {e}")))?;

    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, argon_params);
    let mut master_key = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(master_password.as_bytes(), salt, &mut *master_key)
        .map_err(|e| PortusError::Crypto(format!("Argon2id derivation failed: {e}")))?;
    Ok(master_key)
}

pub fn derive_subkeys(master_key: &[u8; 32]) -> Result<DerivedVaultKeys> {
    let hk = Hkdf::<Sha256>::new(None, master_key);

    let mut auth_verifier = [0u8; 32];
    hk.expand(HKDF_INFO_AUTH_VERIFIER, &mut auth_verifier)
        .map_err(|e| PortusError::Crypto(format!("HKDF auth_verifier error: {e}")))?;

    let mut db_key = [0u8; 32];
    hk.expand(HKDF_INFO_DB_KEY, &mut db_key)
        .map_err(|e| PortusError::Crypto(format!("HKDF db_key error: {e}")))?;

    let mut sync_enc_key = [0u8; 32];
    hk.expand(HKDF_INFO_SYNC_ENC_KEY, &mut sync_enc_key)
        .map_err(|e| PortusError::Crypto(format!("HKDF sync_enc_key error: {e}")))?;

    Ok(DerivedVaultKeys {
        master_key: *master_key,
        auth_verifier,
        db_key,
        sync_enc_key,
    })
}

pub fn derive_vault_keys(
    master_password: &str,
    salt: &[u8],
    params: &KdfParams,
) -> Result<DerivedVaultKeys> {
    let master_key = derive_master_key(master_password, salt, params)?;
    derive_subkeys(&master_key)
}

pub fn encrypt_aes_gcm(
    key: &[u8; 32],
    plaintext: &[u8],
    aad: &[u8],
) -> Result<(Vec<u8>, [u8; 12])> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| PortusError::Crypto(format!("AES-256-GCM init error: {e}")))?;
    let nonce_bytes = generate_random_bytes::<12>();
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|e| PortusError::Crypto(format!("AES-256-GCM encrypt error: {e}")))?;
    Ok((ciphertext, nonce_bytes))
}

pub fn decrypt_aes_gcm(
    key: &[u8; 32],
    nonce_bytes: &[u8],
    ciphertext: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>> {
    if nonce_bytes.len() != 12 {
        return Err(PortusError::Crypto(
            "Invalid AES-256-GCM nonce length (expected 12 bytes)".to_string(),
        ));
    }
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| PortusError::Crypto(format!("AES-256-GCM init error: {e}")))?;
    let nonce = Nonce::from_slice(nonce_bytes);
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| PortusError::Crypto("AES-256-GCM authentication or decryption failed".into()))
}

pub fn encrypt_b64(key: &[u8; 32], plaintext: &[u8], aad: &[u8]) -> Result<(String, String)> {
    let (ciphertext, nonce) = encrypt_aes_gcm(key, plaintext, aad)?;
    Ok((B64.encode(ciphertext), B64.encode(nonce)))
}

pub fn decrypt_b64(
    key: &[u8; 32],
    nonce_b64: &str,
    ciphertext_b64: &str,
    aad: &[u8],
) -> Result<Vec<u8>> {
    let nonce = B64
        .decode(nonce_b64)
        .map_err(|e| PortusError::Crypto(format!("Invalid base64 nonce: {e}")))?;
    let ciphertext = B64
        .decode(ciphertext_b64)
        .map_err(|e| PortusError::Crypto(format!("Invalid base64 ciphertext: {e}")))?;
    decrypt_aes_gcm(key, &nonce, &ciphertext, aad)
}

#[derive(Debug, Clone)]
pub struct GeneratedSshKey {
    pub public_key: String,
    pub private_key: String,
    pub fingerprint: String,
}

pub fn generate_ed25519_keypair(
    passphrase: Option<&str>,
    comment: Option<&str>,
) -> Result<GeneratedSshKey> {
    let mut rng = OsRng;
    let mut key = PrivateKey::random(&mut rng, SshAlgorithm::Ed25519)
        .map_err(|e| PortusError::Crypto(format!("Ed25519 keygen error: {e}")))?;
    let label = comment
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("portus");
    key.set_comment(label);

    let public_key = key
        .public_key()
        .to_openssh()
        .map_err(|e| PortusError::Crypto(format!("OpenSSH public key encode error: {e}")))?;
    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();

    let final_key = match passphrase.filter(|p| !p.is_empty()) {
        Some(pass) => key
            .encrypt(&mut rng, pass)
            .map_err(|e| PortusError::Crypto(format!("Private key encryption error: {e}")))?,
        None => key,
    };

    let private_key = final_key
        .to_openssh(LineEnding::LF)
        .map_err(|e| PortusError::Crypto(format!("OpenSSH private key encode error: {e}")))?
        .to_string();

    Ok(GeneratedSshKey {
        public_key,
        private_key,
        fingerprint,
    })
}

pub fn inspect_private_key(
    private_key_pem: &str,
    passphrase: Option<&str>,
) -> Result<(String, String, String)> {
    let decoded = decode_secret_key(private_key_pem, passphrase.filter(|s| !s.is_empty()))
        .map_err(|e| PortusError::Crypto(format!("Unable to decode SSH private key: {e}")))?;
    let key_type = match decoded.algorithm() {
        SshAlgorithm::Ed25519 => "ed25519",
        SshAlgorithm::Rsa { .. } => "rsa",
        SshAlgorithm::Ecdsa { .. } => "ecdsa",
        _ => "ed25519",
    }
    .to_string();
    let public_key = decoded
        .public_key()
        .to_openssh()
        .map_err(|e| PortusError::Crypto(format!("Unable to encode public key: {e}")))?;
    let fingerprint = decoded.fingerprint(HashAlg::Sha256).to_string();
    Ok((key_type, public_key, fingerprint))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argon2id_and_hkdf_separation() {
        let params = KdfParams {
            memory_kib: 8192,
            iterations: 1,
            parallelism: 1,
        };
        let salt1 = b"0123456789abcdef";
        let salt2 = b"fedcba9876543210";

        let k1 = derive_vault_keys("correct horse battery staple", salt1, &params).unwrap();
        let k1_again = derive_vault_keys("correct horse battery staple", salt1, &params).unwrap();
        let k2 = derive_vault_keys("correct horse battery staple", salt2, &params).unwrap();

        assert_eq!(k1.master_key, k1_again.master_key);
        assert_eq!(k1.auth_verifier, k1_again.auth_verifier);
        assert_eq!(k1.db_key, k1_again.db_key);
        assert_eq!(k1.sync_enc_key, k1_again.sync_enc_key);

        assert_ne!(k1.master_key, k2.master_key);
        assert_ne!(k1.auth_verifier, k1.db_key);
        assert_ne!(k1.db_key, k1.sync_enc_key);
        assert_ne!(k1.auth_verifier, k1.sync_enc_key);
    }

    #[test]
    fn shared_kdf_known_answer_vector() {
        let params = KdfParams {
            memory_kib: 8192,
            iterations: 1,
            parallelism: 1,
        };
        let keys =
            derive_vault_keys("portus-test-master-password", b"0123456789abcdef", &params).unwrap();
        let verifier_b64 = keys.auth_verifier_b64();
        assert_eq!(
            &*verifier_b64,
            "b8SmBukDBxB5plrD4a4R2whrXJeV26PnFQw/ikHP9rg="
        );
    }

    #[test]
    fn aes_gcm_roundtrip_and_aad_enforcement() {
        let key = generate_random_bytes::<32>();
        let aad = b"host:host-123";
        let msg = br#"{"hostname":"10.0.0.1","port":22}"#;

        let (ct, nonce) = encrypt_aes_gcm(&key, msg, aad).unwrap();
        let pt = decrypt_aes_gcm(&key, &nonce, &ct, aad).unwrap();
        assert_eq!(pt, msg);

        assert!(decrypt_aes_gcm(&key, &nonce, &ct, b"host:other").is_err());

        let wrong_key = generate_random_bytes::<32>();
        assert!(decrypt_aes_gcm(&wrong_key, &nonce, &ct, aad).is_err());

        let mut tampered = ct.clone();
        tampered[0] ^= 0xFF;
        assert!(decrypt_aes_gcm(&key, &nonce, &tampered, aad).is_err());
    }

    #[test]
    fn ed25519_keygen_plain_and_passphrase() {
        let plain = generate_ed25519_keypair(None, Some("ops@portus")).unwrap();
        assert!(plain.public_key.starts_with("ssh-ed25519 "));
        assert!(plain.public_key.ends_with("ops@portus"));
        assert!(plain.fingerprint.starts_with("SHA256:"));
        assert!(plain.private_key.contains("BEGIN OPENSSH PRIVATE KEY"));
        let (kt, pk, fp) = inspect_private_key(&plain.private_key, None).unwrap();
        assert_eq!(kt, "ed25519");
        assert_eq!(pk, plain.public_key);
        assert_eq!(fp, plain.fingerprint);

        let enc = generate_ed25519_keypair(Some("s3cr3t!"), Some("ci@portus")).unwrap();
        assert!(inspect_private_key(&enc.private_key, None).is_err());
        let (kt2, pk2, fp2) = inspect_private_key(&enc.private_key, Some("s3cr3t!")).unwrap();
        assert_eq!(kt2, "ed25519");
        assert_eq!(pk2, enc.public_key);
        assert_eq!(fp2, enc.fingerprint);
    }
}
