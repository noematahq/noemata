import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';

/** A declaration path and an immutable credential revision. */
export interface CredentialReference {
  path: string;
  revision: string;
}

/** A secret declaration's workspace path and the source that it selects. */
export interface CredentialDeclaration {
  path: string;
  source: SecretDefinition['source'];
}

import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';

/**
 * What a {@link CredentialClient} can do with one kind of credential:
 * `write` sets and deletes values and checks them, `status` only checks them,
 * and `none` does neither.
 */
export type CredentialAccess = 'write' | 'status' | 'none';

/** The access a client has to managed credentials in each scope and to environment credentials. */
export interface CredentialCapabilities {
  managed: { local: CredentialAccess; shared: CredentialAccess };
  env: CredentialAccess;
}

/**
 * Checks, sets, and deletes the credentials that secret declarations select.
 * No method returns a credential value.
 */
export interface CredentialClient {
  /**
   * Returns the availability of each declaration, in the order of
   * `declarations`. Throws when a credential store cannot be read.
   */
  statuses(
    declarations: readonly CredentialDeclaration[],
    signal: AbortSignal,
  ): Promise<CredentialAvailability[]>;
  capabilities(signal: AbortSignal): Promise<CredentialCapabilities>;
  /**
   * Stores `value` for the source that `declaration` selects: at the managed
   * revision, which must not have a record yet, or in the environment
   * variable through the host's env file.
   */
  set(declaration: CredentialDeclaration, value: string, signal: AbortSignal): Promise<void>;
  /**
   * Deletes the value of the selected source: tombstones the managed revision,
   * or removes the variable from the host's env file. Does nothing when the
   * value is already missing or deleted.
   */
  delete(declaration: CredentialDeclaration, signal: AbortSignal): Promise<void>;
}

/** The scope of the credential store that holds a declaration's managed values. */
export function credentialScopeOf(path: string): 'local' | 'shared' {
  return isLocalPath(path) ? 'local' : 'shared';
}

/** A client that opens the client it forwards to on its first call. */
export function lazyCredentialClient(open: () => Promise<CredentialClient>): CredentialClient {
  let opened: Promise<CredentialClient> | null = null;
  const client = () => (opened ??= open());
  return {
    statuses: async (declarations, signal) => (await client()).statuses(declarations, signal),
    capabilities: async (signal) => (await client()).capabilities(signal),
    set: async (declaration, value, signal) => (await client()).set(declaration, value, signal),
    delete: async (declaration, signal) => (await client()).delete(declaration, signal),
  };
}
