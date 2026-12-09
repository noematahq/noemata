import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { AtomicCredentialStore } from '@noemata/secrets/server/atomic_credential_store.ts';
import { createCredentialCipher } from '@noemata/secrets/server/create_credential_cipher.ts';
import { SharedCredentialSetupError } from './shared_credential_setup_error.ts';

/** Requires the shared coordinator selected by the deployment; performs no schema initialization. */
export function createSharedCredentialStore(
  deployment: string,
  key: string | null,
  coordinator: Coordinator | null,
): AtomicCredentialStore | null {
  if (key === null) {
    return null;
  }
  if (coordinator === null) {
    throw new SharedCredentialSetupError();
  }
  return new AtomicCredentialStore(deployment, 'shared', coordinator, createCredentialCipher(key));
}
