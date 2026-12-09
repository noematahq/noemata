import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { SecretResolver } from '../shared/secret_resolver.ts';
import { SecretResolutionError } from '../shared/secret_resolution_error.ts';
import { isPermittedSecretName, type SecretEnvironment } from './secret_environment.ts';

/** Resolves environment declarations from the current values of `environment`. */
export class EnvironmentSecretResolver implements SecretResolver {
  readonly #environment: SecretEnvironment;

  constructor(environment: SecretEnvironment) {
    this.#environment = environment;
  }

  async resolve(_path: string, definition: SecretDefinition, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    if (!('env' in definition.source)) {
      throw new SecretResolutionError('unsupported_source');
    }
    const { name } = definition.source.env;
    if (!isPermittedSecretName(name)) {
      throw new SecretResolutionError('forbidden_env');
    }
    const value = (await this.#environment.current(signal)).get(name);
    if (value === undefined || value === '') {
      throw new SecretResolutionError('missing_env');
    }
    return value;
  }
}
