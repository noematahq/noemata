import type { CredentialIdentity } from './credential_cipher.ts';
import { CredentialEncryptionError } from './credential_encryption_error.ts';

/** Private coordinator namespace; neither scope is mounted in an ordinary working directory. */
export function credentialStoragePrefix(
  deployment: string,
  scope: CredentialIdentity['scope'],
): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(deployment)) {
    throw new CredentialEncryptionError('identity');
  }
  return `${scope === 'shared' ? '.shared' : '.data'}/credentials/${deployment}/`;
}
