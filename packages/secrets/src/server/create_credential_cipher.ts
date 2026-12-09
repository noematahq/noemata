import { createHash } from 'node:crypto';
import { CredentialCipher } from './credential_cipher.ts';

/** Opens a single-key cipher with the same key identifier on every host. */
export function createCredentialCipher(key: string): CredentialCipher {
  const keyID = createHash('sha256').update(Buffer.from(key, 'hex')).digest('hex').slice(0, 32);
  return new CredentialCipher(keyID, new Map([[keyID, key]]));
}
