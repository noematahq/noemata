import {
  INSTANCE_IDENTITY_PASSWORD_ENV,
  INSTANCE_IDENTITY_USERNAME_ENV,
} from '@noemata/app-config/load/instance_identity_env.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { readEnvFile, updateEnvFile } from '@noemata/deployment/env/env_file.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../../project/current_user.ts';
import { requiresNamedClickHouseAccount } from '../../project/db/requires_named_account.ts';

/** ClickHouse's built-in user with an empty password. */
export const DEFAULT_CLICKHOUSE_ACCOUNT = { username: 'default', password: '' };

/**
 * Returns `.env` entries that set both project accounts to `account`.
 */
export function accountEnv(account: {
  username: string;
  password: string;
}): Record<string, string> {
  return {
    [NOEMATA_USERNAME]: account.username,
    [NOEMATA_PASSWORD]: account.password,
    [INSTANCE_IDENTITY_USERNAME_ENV]: account.username,
    [INSTANCE_IDENTITY_PASSWORD_ENV]: account.password,
  };
}

/**
 * Adds missing ClickHouse account variables to `.env` for a project with a database:
 *
 * - The current user defaults to ClickHouse's `default` user with an empty
 *   password. Projects that require a named account leave the current-user
 *   variables unset; `noemata config` prompts for them.
 * - An entirely absent instance identity copies the current user only when neither user field comes from the process environment. Partial instance identities remain unchanged.
 *
 * Existing values from `.env` and the environment are kept.
 */
export async function ensureAccountCredentials(
  envFile: string,
  config: Pick<ProjectConfig, 'db' | 'fs'>,
): Promise<void> {
  if (!config.db) {
    return;
  }
  const supplied = definedEnv();
  const env = { ...(await readEnvFile(envFile)), ...supplied };
  const user =
    env[NOEMATA_USERNAME] !== undefined
      ? { username: env[NOEMATA_USERNAME], password: env[NOEMATA_PASSWORD] ?? '' }
      : requiresNamedClickHouseAccount(config)
        ? null
        : DEFAULT_CLICKHOUSE_ACCOUNT;
  if (user === null) {
    return;
  }
  const updates = Object.fromEntries(
    (
      [
        [NOEMATA_USERNAME, user.username],
        [NOEMATA_PASSWORD, user.password],
      ] as const
    ).filter(([key]) => env[key] === undefined),
  );
  const serviceAbsent =
    env[INSTANCE_IDENTITY_USERNAME_ENV] === undefined &&
    env[INSTANCE_IDENTITY_PASSWORD_ENV] === undefined;
  const userFromProcess =
    supplied[NOEMATA_USERNAME] !== undefined || supplied[NOEMATA_PASSWORD] !== undefined;
  if (serviceAbsent && !userFromProcess) {
    updates[INSTANCE_IDENTITY_USERNAME_ENV] = user.username;
    updates[INSTANCE_IDENTITY_PASSWORD_ENV] = user.password;
  }
  if (Object.keys(updates).length > 0) {
    await updateEnvFile(envFile, updates);
  }
}

function definedEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}
