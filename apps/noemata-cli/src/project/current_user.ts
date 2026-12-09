import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { MissingEnvError } from '../services/service_start.ts';

export const NOEMATA_USERNAME = 'NOEMATA_USERNAME';
export const NOEMATA_PASSWORD = 'NOEMATA_PASSWORD';

/**
 * Returns the current user's ClickHouse account from `NOEMATA_USERNAME` and
 * `NOEMATA_PASSWORD`. Revisions are recorded under this username. `ProjectDB`
 * selects the account used for a command's statements.
 *
 * Throws {@link MissingEnvError} when either variable is unset. Call after
 * `loadProjectEnv` reads the project's `.env`.
 */
export function resolveCurrentUser(): BasicAuth {
  const username = process.env[NOEMATA_USERNAME];
  const password = process.env[NOEMATA_PASSWORD];
  if (!username || password === undefined) {
    throw new MissingEnvError(
      [
        ...(username ? [] : [NOEMATA_USERNAME]),
        ...(password === undefined ? [NOEMATA_PASSWORD] : []),
      ],
      'Set these variables in the project `.env` to choose the ClickHouse account for CLI commands.',
    );
  }
  return { username, password };
}
