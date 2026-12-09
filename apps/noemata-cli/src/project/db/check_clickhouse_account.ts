import { DBAuthValidationError } from '@noemata/client/auth/errors.ts';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { describeError } from '@noemata/std/error.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import { deriveClickHouseConnection } from './derive_clickhouse_db.ts';
import { deriveClickHouseHosts } from './derive_clickhouse_hosts.ts';
import { ProjectDBUnavailableError } from './project_db_errors.ts';
import { FileStoreAuthError } from './project_file_store_errors.ts';

/**
 * The outcome of {@link checkClickHouseAccount}: credentials accepted,
 * rejected, or not checked because ClickHouse was unavailable.
 */
export type ClickHouseAccountCheck =
  { accepted: {} } | { rejected: { message: string } } | { unreachable: { reason: string } };

/**
 * Validates `auth` against the project's ClickHouse. Returns `unreachable` for
 * network failures and server errors. The probe and driver timeouts bound the
 * wizard's requests. `portOffset` is the worktree port offset of the project.
 */
export async function checkClickHouseAccount(
  db: ProjectClickHouseConfig,
  portOffset: number,
  auth: BasicAuth,
  signal: AbortSignal,
): Promise<ClickHouseAccountCheck> {
  signal.throwIfAborted();
  const clickhouse = deriveClickHouseConnection(db, portOffset);
  const channel = await ClickHouseChannel.open({ ...clickhouse, coordination: 'none' }, signal);
  try {
    await channel.as({ auth, database: defaultDatabaseOf({ clickhouse }) }).auth.validate(signal);
    return { accepted: {} };
  } catch (error) {
    signal.throwIfAborted();
    if (!DBAuthValidationError.is(error)) {
      throw error;
    }
    // ClickHouse appends advice on further lines of an authentication error.
    const reason = describeError(error.cause).split('\n')[0]!.trim();
    switch (error.code) {
      case 'invalid_credentials':
      case 'unauthorized':
      case 'forbidden':
        return { rejected: { message: reason } };
      default:
        return { unreachable: { reason } };
    }
  } finally {
    await channel.close();
  }
}

/**
 * Throws when the project's ClickHouse does not accept `auth`:
 * `FileStoreAuthError` for rejected credentials, and
 * `ProjectDBUnavailableError` when ClickHouse gave no answer about them.
 */
export async function assertClickHouseAccountAccepted(
  db: ProjectClickHouseConfig,
  portOffset: number,
  auth: BasicAuth,
  signal: AbortSignal,
): Promise<void> {
  const check = await checkClickHouseAccount(db, portOffset, auth, signal);
  if ('rejected' in check) {
    throw new FileStoreAuthError('invalid_credentials', auth.username);
  }
  if ('unreachable' in check) {
    throw new ProjectDBUnavailableError(
      `Cannot check the credentials for "${auth.username}" against ClickHouse at ${deriveClickHouseHosts(db, portOffset)}: ${check.unreachable.reason}`,
    );
  }
}
