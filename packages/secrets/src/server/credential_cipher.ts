import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { SECRET_REVISION_PATTERN } from '@noemata/frames-schema/secrets/secret_revision.ts';
import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import { CredentialEncryptionError } from './credential_encryption_error.ts';

/** Identity selected from the execution snapshot before reading credential storage. */
export interface CredentialIdentity {
  deployment: string;
  scope: 'local' | 'shared';
  path: string;
  revision: string;
}

interface CredentialEnvelope {
  version: 1;
  key_id: string;
  nonce: string;
  ciphertext: string;
  tag: string;
}

/** Maximum serialized record size accepted by an atomic file area. */
const MAX_ENVELOPE_BYTES = 64 * 1024;
const REVISION_PATTERN = new RegExp(SECRET_REVISION_PATTERN);

/** Encrypts opaque strings with an active key and retained read keys; performs no storage access. */
export class CredentialCipher {
  readonly #keys: Map<string, Buffer>;
  readonly #activeKeyID: string;

  constructor(activeKeyID: string, keys: ReadonlyMap<string, string>) {
    this.#keys = new Map();
    for (const [id, hex] of keys) {
      if (
        !REVISION_PATTERN.test(id) ||
        hex.length !== 64 ||
        !/^[0-9a-fA-F]{64}$/.test(hex) ||
        /^0+$/.test(hex)
      ) {
        throw new CredentialEncryptionError('key');
      }
      this.#keys.set(
        id,
        Buffer.from(
          hkdfSync(
            'sha256',
            Buffer.from(hex, 'hex'),
            Buffer.alloc(0),
            'noemata/credentials/v1',
            32,
          ),
        ),
      );
    }
    if (!this.#keys.has(activeKeyID)) {
      throw new CredentialEncryptionError('active_key');
    }
    this.#activeKeyID = activeKeyID;
  }

  encrypt(identity: CredentialIdentity, value: string): string {
    if (Buffer.byteLength(value) > MAX_ENVELOPE_BYTES) {
      throw new CredentialEncryptionError('size');
    }
    const keyID = this.#activeKeyID;
    const key = this.#keys.get(keyID)!;
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(identityBytes(identity, keyID));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const envelope: CredentialEnvelope = {
      version: 1,
      key_id: keyID,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    };
    const serialized = JSON.stringify(envelope);
    if (Buffer.byteLength(serialized) > MAX_ENVELOPE_BYTES) {
      throw new CredentialEncryptionError('size');
    }
    return serialized;
  }

  /** Returns plaintext only after verifying the envelope against the expected identity. */
  decrypt(identity: CredentialIdentity, serialized: string): string {
    try {
      const envelope = parseEnvelope(serialized);
      const key = this.#keys.get(envelope.key_id);
      if (!key) {
        throw new CredentialEncryptionError();
      }
      const decipher = createDecipheriv('aes-256-gcm', key, decodeBase64(envelope.nonce, 12));
      decipher.setAAD(identityBytes(identity, envelope.key_id));
      decipher.setAuthTag(decodeBase64(envelope.tag, 16));
      return Buffer.concat([
        decipher.update(decodeBase64(envelope.ciphertext)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      // Do not retain causes from parsers or providers that can include input material.
      throw new CredentialEncryptionError();
    }
  }
}

function identityBytes(identity: CredentialIdentity, keyID: string): Buffer {
  if (
    !identity.deployment ||
    !['local', 'shared'].includes(identity.scope) ||
    !REVISION_PATTERN.test(identity.revision)
  ) {
    throw new CredentialEncryptionError('identity');
  }
  return Buffer.from(
    JSON.stringify([
      'noemata/credentials',
      1,
      keyID,
      identity.deployment,
      identity.scope,
      normalizeSecretPath(identity.path),
      identity.revision,
    ]),
  );
}

function parseEnvelope(serialized: string): CredentialEnvelope {
  if (Buffer.byteLength(serialized) > MAX_ENVELOPE_BYTES) {
    throw new CredentialEncryptionError();
  }
  const value: unknown = JSON.parse(serialized);
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.keys(value).sort().join(',') !== 'ciphertext,key_id,nonce,tag,version' ||
    !('version' in value) ||
    value.version !== 1 ||
    !('key_id' in value) ||
    typeof value.key_id !== 'string' ||
    !('nonce' in value) ||
    typeof value.nonce !== 'string' ||
    !('ciphertext' in value) ||
    typeof value.ciphertext !== 'string' ||
    !('tag' in value) ||
    typeof value.tag !== 'string'
  ) {
    throw new CredentialEncryptionError();
  }
  return {
    version: 1,
    key_id: value.key_id,
    nonce: value.nonce,
    ciphertext: value.ciphertext,
    tag: value.tag,
  };
}

function decodeBase64(value: string, length: number | null = null): Buffer {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || (length !== null && bytes.length !== length)) {
    throw new CredentialEncryptionError();
  }
  return bytes;
}
