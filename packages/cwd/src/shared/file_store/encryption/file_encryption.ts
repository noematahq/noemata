/**
 * Encryption key scope identifier.
 *
 * - `''` — plaintext, no encryption
 * - `'deployment'` — encrypted with the deployment-level key
 * - `'user:<username>'` — encrypted with a per-user derived key
 */
export type KeyID = '' | 'deployment' | `user:${string}`;

/**
 * Symmetric encryption/decryption operations parameterised by key scope.
 *
 * Each `keyID` maps to a deterministically derived key (via HKDF from a
 * deployment master key). When `keyID` is `''`, the crypto layer is never called.
 *
 * Key derivation:
 * - `'deployment'` → `HKDF(masterKey, 'deployment')`
 * - `'user:alice'` → `HKDF(masterKey, 'user:alice')`
 */
export interface FileEncryption {
  /** Encrypt plaintext with the key identified by keyID. Returns `IV || ciphertext || tag`. */
  encrypt(keyID: Exclude<KeyID, ''>, plaintext: Uint8Array): Uint8Array;

  /** Decrypt `IV || ciphertext || tag`. keyID determines which derived key to use. */
  decrypt(keyID: Exclude<KeyID, ''>, encrypted: Uint8Array): Uint8Array;

  resolveKeyID(path: string, username: string | null): KeyID;
}
