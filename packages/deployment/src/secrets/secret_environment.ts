import fsp from 'node:fs/promises';
import {
  environmentSecretsEnabled,
  type SecretsConfig,
} from '@noemata/app-config/config/app/secrets_config.ts';
import {
  fixedSecretEnvironment,
  isPermittedSecretName,
  permittedSecretValues,
  SecretEnvironmentShadowedError,
  type SecretEnvironment,
} from '@noemata/secrets/server/secret_environment.ts';
import { SecretResolutionError } from '@noemata/secrets/shared/secret_resolution_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { readEnvFile, updateEnvFile } from '../env/env_file.ts';

/**
 * Opens the values that environment secrets read on this host, or returns
 * `null` when `secrets` does not allow environment secrets. The process's
 * variables take precedence over `envFile`. `envFile` is read again when it
 * changes, so a value written to it, also through the returned environment's
 * `file`, applies without a restart. Logs a warning
 * for each variable set to different values in both sources.
 */
export async function openSecretEnvironment(options: {
  secrets: SecretsConfig;
  /** The process's own variables, without values loaded from `envFile`. */
  process: Readonly<Record<string, string | undefined>>;
  /** The env file to read, or `null` for a host without one. */
  envFile: string | null;
  logger: Logger;
}): Promise<SecretEnvironment | null> {
  if (!environmentSecretsEnabled(options.secrets)) {
    return null;
  }
  const { envFile } = options;
  if (envFile === null) {
    return fixedSecretEnvironment(options.process);
  }
  const values = new EnvFileValues(envFile, permittedSecretValues(options.process));
  for (const name of await values.conflicts()) {
    options.logger.warn(
      `${name} is set in the process environment and in ${envFile}; the process value is used.`,
    );
  }
  return {
    current: async (signal) => {
      signal.throwIfAborted();
      return values.read();
    },
    file: {
      write: async (name, value, signal) => {
        signal.throwIfAborted();
        if (!isPermittedSecretName(name)) {
          throw new SecretResolutionError('forbidden_env');
        }
        if (values.processSets(name)) {
          throw new SecretEnvironmentShadowedError(name);
        }
        await updateEnvFile(envFile, { [name]: value });
      },
    },
  };
}

/**
 * The permitted variables of an env file with the process's values over them.
 * The file is read again when it changes.
 */
class EnvFileValues {
  readonly #path: string;
  readonly #process: ReadonlyMap<string, string>;
  /** Identifies the file content that `#merged` reflects; `null` before the first read. */
  #stamp: string | null = null;
  #file: ReadonlyMap<string, string> = new Map();
  #merged: ReadonlyMap<string, string> = new Map();

  constructor(path: string, process: ReadonlyMap<string, string>) {
    this.#path = path;
    this.#process = process;
  }

  async read(): Promise<ReadonlyMap<string, string>> {
    const stamp = await this.#statStamp();
    if (stamp !== this.#stamp) {
      this.#file = permittedSecretValues(stamp === ABSENT ? {} : await readEnvFile(this.#path));
      this.#merged = new Map([...this.#file, ...this.#process]);
      this.#stamp = stamp;
    }
    return this.#merged;
  }

  /** Whether the process sets `name`, whose value then takes precedence over the file. */
  processSets(name: string): boolean {
    return this.#process.has(name);
  }

  /** The variables that both the process and the file set, to different values. */
  async conflicts(): Promise<string[]> {
    await this.read();
    return [...this.#file].flatMap(([name, value]) =>
      this.#process.has(name) && this.#process.get(name) !== value ? [name] : [],
    );
  }

  /** Identifies the file's content by inode, size, and modification time. */
  async #statStamp(): Promise<string> {
    try {
      const { ino, size, mtimeMs } = await fsp.stat(this.#path);
      return `${ino}:${size}:${mtimeMs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return ABSENT;
      }
      throw error;
    }
  }
}

/** The stamp of an env file that does not exist. */
const ABSENT = 'absent';
