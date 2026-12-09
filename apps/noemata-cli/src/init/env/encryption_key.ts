import crypto from 'node:crypto';
import { readEnvFile, updateEnvFile } from '@noemata/deployment/env/env_file.ts';
import { EncryptionKeyError } from './encryption_key_error.ts';

export const ENCRYPTION_SERVER_KEY = 'NOEMATA_ENCRYPTION_SERVER_KEY';
/** The key name that builds before the server and credential keys were split wrote. */
export const LEGACY_ENCRYPTION_KEY = 'NOEMATA_ENCRYPTION_KEY';
export const ENCRYPTION_CREDENTIAL_KEY = 'NOEMATA_ENCRYPTION_CREDENTIAL_KEY';

/** Whether {@link value} is a nonzero 256-bit key written as 64 hexadecimal characters. */
export function isValidEncryptionKey(value: string): boolean {
  return /^[a-fA-F0-9]{64}$/.test(value) && !/^0+$/.test(value);
}

/** Validates configured keys and seeds a missing server key, preserving legacy key bytes. */
export async function ensureEncryptionKey(envFile: string): Promise<void> {
  const env = await readEnvFile(envFile);
  const validate = (name: string, value: string) => {
    if (!isValidEncryptionKey(value)) {
      throw new EncryptionKeyError(name);
    }
  };
  const credentialKey = process.env[ENCRYPTION_CREDENTIAL_KEY] ?? env[ENCRYPTION_CREDENTIAL_KEY];
  if (credentialKey !== undefined) {
    validate(ENCRYPTION_CREDENTIAL_KEY, credentialKey);
  }
  const supplied = process.env[ENCRYPTION_SERVER_KEY];
  if (supplied !== undefined) {
    validate(ENCRYPTION_SERVER_KEY, supplied);
    return;
  }
  const configured = env[ENCRYPTION_SERVER_KEY] ?? env[LEGACY_ENCRYPTION_KEY];
  if (configured !== undefined) {
    validate(ENCRYPTION_SERVER_KEY, configured);
  }
  if (env[ENCRYPTION_SERVER_KEY] !== undefined && !(LEGACY_ENCRYPTION_KEY in env)) {
    return;
  }
  await updateEnvFile(envFile, {
    [ENCRYPTION_SERVER_KEY]: configured ?? crypto.randomBytes(32).toString('hex'),
    [LEGACY_ENCRYPTION_KEY]: undefined,
  });
}
