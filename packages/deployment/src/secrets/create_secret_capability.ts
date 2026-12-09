import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { SecretResolver } from '@noemata/secrets/shared/secret_resolver.ts';
import { EnvironmentSecretResolver } from '@noemata/secrets/server/environment_secret_resolver.ts';
import type { CredentialStore } from '@noemata/secrets/server/credential_store.ts';
import type { SecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import { SecretResolutionError } from '@noemata/secrets/shared/secret_resolution_error.ts';

/**
 * Resolves environment declarations from `environment` when available and
 * managed declarations from the store for the path's scope.
 */
export function createSecretCapability(
  environment: SecretEnvironment | null,
  shared: Pick<CredentialStore, 'read'> | null,
  local: Pick<CredentialStore, 'read'> | null,
): SecretResolver | null {
  const env = environment === null ? null : new EnvironmentSecretResolver(environment);
  if (env === null && shared === null && local === null) {
    return null;
  }
  return {
    async resolve(path, definition, signal) {
      signal.throwIfAborted();
      if ('env' in definition.source && env !== null) {
        return env.resolve(path, definition, signal);
      }
      if ('managed' in definition.source) {
        const store = isLocalPath(path) ? local : shared;
        if (store !== null) {
          return store.read({ path, revision: definition.source.managed.revision }, signal);
        }
      }
      throw new SecretResolutionError('unsupported_source');
    },
  };
}
