import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import {
  credentialScopeOf,
  type CredentialAccess,
  type CredentialCapabilities,
  type CredentialClient,
  type CredentialDeclaration,
} from '../shared/credential_client.ts';
import { CredentialWriteUnavailableError } from './credential_store_errors.ts';
import type { CredentialStore } from './credential_store.ts';
import type { SecretEnvironment } from './secret_environment.ts';

/**
 * Calls `use` with a credential store that can write values, and returns its
 * result. Opening the store may need the credential key or create a local key
 * file, so the store opens only for a write.
 */
export type CredentialStoreAccess = <T>(
  use: (store: CredentialStore) => Promise<T>,
  signal: AbortSignal,
) => Promise<T>;

export interface CredentialClientSources {
  /** The credential records by scope, or `null` for a scope this host has no store for. */
  records: {
    local: Pick<CredentialStore, 'statuses'> | null;
    shared: Pick<CredentialStore, 'statuses'> | null;
  };
  /** The stores that write values by scope, or `null` for a scope this host cannot write. */
  stores: { local: CredentialStoreAccess | null; shared: CredentialStoreAccess | null };
  /** The values environment sources read, or `null` when the host does not allow environment secrets. */
  environment: SecretEnvironment | null;
}

/**
 * Checks managed declarations against their scope's records, with one read per
 * scope, and environment declarations against the current values of
 * `environment`. Writes managed values to the selected scope's store and
 * environment values to the environment file.
 */
export function createCredentialClient(sources: CredentialClientSources): CredentialClient {
  const storeFor = ({ path }: CredentialDeclaration) => {
    const scope = credentialScopeOf(path);
    const store = sources.stores[scope];
    if (store === null) {
      throw new CredentialWriteUnavailableError({ managed: scope });
    }
    return store;
  };
  const envFile = () => {
    const file = sources.environment?.file ?? null;
    if (file === null) {
      throw new CredentialWriteUnavailableError({ env: {} });
    }
    return file;
  };
  return {
    async statuses(declarations, signal) {
      const environment =
        sources.environment !== null && declarations.some(({ source }) => 'env' in source)
          ? await sources.environment.current(signal)
          : null;
      const result = declarations.map(({ source }): CredentialAvailability => {
        if ('env' in source && environment !== null) {
          return environment.get(source.env.name) ? 'available' : 'missing';
        }
        return 'unavailable';
      });
      await Promise.all(
        (['local', 'shared'] as const).map(async (scope) => {
          const store = sources.records[scope];
          const managed = declarations.flatMap(({ path, source }, index) =>
            'managed' in source && credentialScopeOf(path) === scope
              ? [{ index, path, revision: source.managed.revision }]
              : [],
          );
          if (store === null || managed.length === 0) {
            return;
          }
          const statuses = await store.statuses(
            managed.map(({ path, revision }) => ({ path, revision })),
            signal,
          );
          managed.forEach(({ index }, position) => {
            const status = statuses[position]!;
            result[index] =
              'stored' in status ? 'available' : 'deleted' in status ? 'deleted' : 'missing';
          });
        }),
      );
      return result;
    },
    async capabilities(signal) {
      signal.throwIfAborted();
      return credentialCapabilities({
        records: { local: sources.records.local !== null, shared: sources.records.shared !== null },
        stores: { local: sources.stores.local !== null, shared: sources.stores.shared !== null },
        environment: sources.environment,
      });
    },
    async set(declaration, value, signal) {
      const { path, source } = declaration;
      if ('env' in source) {
        return envFile().write(source.env.name, value, signal);
      }
      await storeFor(declaration)(
        (store) => store.create({ path, revision: source.managed.revision }, value, signal),
        signal,
      );
    },
    async delete(declaration, signal) {
      const { path, source } = declaration;
      if ('env' in source) {
        return envFile().write(source.env.name, undefined, signal);
      }
      const reference = { path, revision: source.managed.revision };
      await storeFor(declaration)(async (store) => {
        const status = await store.status(reference, signal);
        if ('stored' in status) {
          await store.delete(reference, status.stored.hash, signal);
        }
      }, signal);
    },
  };
}

/**
 * The access a host has to each kind of credential: `write` for a scope with a
 * store and for an environment with a file, `status` for a scope with records
 * and for an environment without a file, and `none` otherwise.
 */
export function credentialCapabilities(host: {
  records: { local: boolean; shared: boolean };
  stores: { local: boolean; shared: boolean };
  environment: SecretEnvironment | null;
}): CredentialCapabilities {
  const access = (scope: 'local' | 'shared'): CredentialAccess =>
    host.stores[scope] ? 'write' : host.records[scope] ? 'status' : 'none';
  const { environment } = host;
  return {
    managed: { local: access('local'), shared: access('shared') },
    env: environment === null ? 'none' : environment.file === null ? 'status' : 'write',
  };
}
