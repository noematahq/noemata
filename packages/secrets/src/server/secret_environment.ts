import { SECRET_ENV_NAME_PATTERN } from '@noemata/frames-schema/secrets/secret_env_name.ts';

const permittedName = new RegExp(SECRET_ENV_NAME_PATTERN);

/** Provides the current environment secret values for one host. */
export interface SecretEnvironment {
  /** Returns the current value of each permitted `NOEMATA_SECRET_*` variable. */
  current(signal: AbortSignal): Promise<ReadonlyMap<string, string>>;
  /** The host's env file, or `null` when the host has none to write. */
  readonly file: SecretEnvironmentFile | null;
}

/** The env file that supplies environment secret values. */
export interface SecretEnvironmentFile {
  /**
   * Sets the permitted variable `name` to `value`, or removes it for
   * `undefined`. Throws {@link SecretEnvironmentShadowedError} when the
   * process sets `name`, because the process value takes precedence.
   */
  write(name: string, value: string | undefined, signal: AbortSignal): Promise<void>;
}

/** Thrown when an env file write would be shadowed by the process environment. */
export class SecretEnvironmentShadowedError extends Error {
  readonly variable: string;

  constructor(variable: string) {
    super(
      `${variable} is set in the process environment, which takes precedence over the env file. Change it there and restart.`,
    );
    this.name = 'SecretEnvironmentShadowedError';
    this.variable = variable;
  }

  static is(error: unknown): error is SecretEnvironmentShadowedError {
    return error instanceof SecretEnvironmentShadowedError;
  }
}

/** Whether `name` is a variable that environment secrets may read. */
export function isPermittedSecretName(name: string): boolean {
  return permittedName.test(name);
}

/** Returns permitted variables from `environment` that have a value. */
export function permittedSecretValues(
  environment: Readonly<Record<string, string | undefined>>,
): Map<string, string> {
  return new Map(
    Object.entries(environment).flatMap(([name, value]) =>
      isPermittedSecretName(name) && value !== undefined ? [[name, value]] : [],
    ),
  );
}

/** Creates a secret environment with fixed values. */
export function fixedSecretEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): SecretEnvironment {
  const values = permittedSecretValues(environment);
  return {
    current: async (signal) => {
      signal.throwIfAborted();
      return values;
    },
    file: null,
  };
}
