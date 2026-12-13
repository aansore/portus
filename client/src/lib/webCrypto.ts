import { argon2id, argon2idAsync } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { gcm } from "@noble/ciphers/aes.js";
import type { KdfParams } from "../types";

export const HKDF_INFO_AUTH_VERIFIER = "portus-v1-auth-verifier";
export const HKDF_INFO_E2EE_SYNC_KEY = "portus-v1-e2ee-sync-key";

export const DEFAULT_KDF_PARAMS: KdfParams = {
  memory_kib: 65536,
  iterations: 3,
  parallelism: 1,
};

export interface DerivedVaultKeys {
  masterKey: Uint8Array;
  authVerifier: Uint8Array;
  syncEncKey: Uint8Array;
  authVerifierB64: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8ToBytes(text: string): Uint8Array {
  return textEncoder.encode(text);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  throw new Error("Secure random number generator (crypto.getRandomValues) is unavailable.");
}

export function randomUuid(): string {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant RFC 4122
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20
  )}-${hex.slice(20)}`;
}

function validateKdfInputs(
  masterPassword: string,
  saltBytes: Uint8Array,
  params: KdfParams
): void {
  if (!masterPassword) {
    throw new Error("Master password cannot be empty.");
  }
  if (saltBytes.length < 8) {
    throw new Error("Argon2id salt must be at least 8 bytes.");
  }
  if (!params || params.memory_kib < 8 || params.iterations < 1 || params.parallelism < 1) {
    throw new Error("Invalid Argon2id KDF parameters.");
  }
}

function expandSubkeys(masterKey: Uint8Array): DerivedVaultKeys {
  const authVerifier = hkdf(
    sha256,
    masterKey,
    undefined,
    utf8ToBytes(HKDF_INFO_AUTH_VERIFIER),
    32
  );
  const syncEncKey = hkdf(
    sha256,
    masterKey,
    undefined,
    utf8ToBytes(HKDF_INFO_E2EE_SYNC_KEY),
    32
  );
  return {
    masterKey,
    authVerifier,
    syncEncKey,
    authVerifierB64: bytesToBase64(authVerifier),
  };
}

/**
 * Synchronous pure-TS Argon2id + HKDF-SHA256 key derivation.
 * Works over both HTTPS and plain LAN HTTP without crypto.subtle.
 */
export function deriveVaultKeys(
  masterPassword: string,
  saltBytes: Uint8Array,
  params: KdfParams
): DerivedVaultKeys {
  validateKdfInputs(masterPassword, saltBytes, params);
  const masterKey = argon2id(utf8ToBytes(masterPassword), saltBytes, {
    m: params.memory_kib,
    t: params.iterations,
    p: params.parallelism,
    dkLen: 32,
  });
  return expandSubkeys(masterKey);
}

/**
 * Non-blocking async variant yielding periodically so browser UI stays responsive.
 * Produces identical output to deriveVaultKeys.
 */
export async function deriveVaultKeysAsync(
  masterPassword: string,
  saltBytes: Uint8Array,
  params: KdfParams
): Promise<DerivedVaultKeys> {
  validateKdfInputs(masterPassword, saltBytes, params);
  const masterKey = await argon2idAsync(utf8ToBytes(masterPassword), saltBytes, {
    m: params.memory_kib,
    t: params.iterations,
    p: params.parallelism,
    dkLen: 32,
    asyncTick: 10,
  });
  return expandSubkeys(masterKey);
}

/**
 * Encrypts plaintext bytes with AES-256-GCM using a 12-byte random nonce from
 * crypto.getRandomValues and optional AAD (e.g. "{item_type}:{id}").
 */
export function encryptB64(
  key: Uint8Array,
  plaintextBytes: Uint8Array,
  aadBytes: Uint8Array = new Uint8Array(0)
): { ciphertext: string; nonce: string } {
  if (key.length !== 32) {
    throw new Error("AES-256-GCM key must be 32 bytes.");
  }
  const nonce = randomBytes(12);
  const cipher = gcm(key, nonce, aadBytes);
  const ciphertextBytes = cipher.encrypt(plaintextBytes);
  return {
    ciphertext: bytesToBase64(ciphertextBytes),
    nonce: bytesToBase64(nonce),
  };
}

/**
 * Decrypts AES-256-GCM base64 ciphertext with base64 12-byte nonce and optional AAD.
 */
export function decryptB64(
  key: Uint8Array,
  nonceB64: string,
  ciphertextB64: string,
  aadBytes: Uint8Array = new Uint8Array(0)
): Uint8Array {
  if (key.length !== 32) {
    throw new Error("AES-256-GCM key must be 32 bytes.");
  }
  const nonce = base64ToBytes(nonceB64);
  if (nonce.length !== 12) {
    throw new Error("Invalid AES-256-GCM nonce length (expected 12 bytes).");
  }
  const ciphertext = base64ToBytes(ciphertextB64);
  const cipher = gcm(key, nonce, aadBytes);
  return cipher.decrypt(ciphertext);
}

/**
 * Generates fresh 16-byte salt and derives auth_verifier client-side so plaintext
 * passwords do not need to be sent when creating users or resetting passwords.
 */
export async function deriveNewUserKdfCredentials(
  password: string,
  params: KdfParams = DEFAULT_KDF_PARAMS
): Promise<{
  kdf_salt: string;
  kdf_params: KdfParams;
  auth_verifier: string;
  syncEncKey: Uint8Array;
}> {
  const saltBytes = randomBytes(16);
  const keys = await deriveVaultKeysAsync(password, saltBytes, params);
  return {
    kdf_salt: bytesToBase64(saltBytes),
    kdf_params: { ...params },
    auth_verifier: keys.authVerifierB64,
    syncEncKey: keys.syncEncKey,
  };
}
