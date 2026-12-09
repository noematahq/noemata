export const INSTANCE_IDENTITY_USERNAME_ENV = 'NOEMATA_INSTANCE_IDENTITY_USERNAME';
export const INSTANCE_IDENTITY_PASSWORD_ENV = 'NOEMATA_INSTANCE_IDENTITY_PASSWORD';

/** One of the two instance-identity variables is set without the other. */
class IncompleteInstanceIdentityEnvError extends Error {
  constructor(missing: string) {
    super(
      `${missing} is not set. Set ${INSTANCE_IDENTITY_USERNAME_ENV} and ${INSTANCE_IDENTITY_PASSWORD_ENV} together.`,
    );
    this.name = 'IncompleteInstanceIdentityEnvError';
  }

  static is(error: unknown): error is IncompleteInstanceIdentityEnvError {
    return error instanceof IncompleteInstanceIdentityEnvError;
  }
}

/** Returns the `db.clickhouse.instance_identity` config layer from environment variables. */
export function parseInstanceIdentityEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
  const username = env[INSTANCE_IDENTITY_USERNAME_ENV];
  const password = env[INSTANCE_IDENTITY_PASSWORD_ENV];
  if (username === undefined && password === undefined) {
    return {};
  }
  if (username === undefined) {
    throw new IncompleteInstanceIdentityEnvError(INSTANCE_IDENTITY_USERNAME_ENV);
  }
  if (password === undefined) {
    throw new IncompleteInstanceIdentityEnvError(INSTANCE_IDENTITY_PASSWORD_ENV);
  }
  return { db: { clickhouse: { instance_identity: { basic: { username, password } } } } };
}
