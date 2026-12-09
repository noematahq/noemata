import path from 'node:path';
import { getMainRepoRoot } from '@noemata/workspace/worktree.ts';
import { NOEMATA_PROJECT_DIR_ENV } from '@noemata/app-config/config_files.ts';
import type { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { withProjectDB } from '../project/db/project_db.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { FileStoreAuthError } from '../project/db/project_file_store_errors.ts';
import { getProject } from '../project/project_files.ts';
import { readProjectArg } from '../project/read_project_arg.ts';
import { WORKTREE_SCOPED_PROJECT } from '../project/worktree_scope.ts';
import { isMissingEnvError } from '../services/service_start.ts';

/**
 * Sets `NOEMATA_PROJECT_DIR` before `runWithAppConfig` loads config. Uses
 * `--project` when provided, otherwise `projects/dev-ws`. Relative paths use
 * the repository root. An existing environment value takes precedence.
 */
export function ensureWorktreeProjectDir(argv: string[]): void {
  if (process.env[NOEMATA_PROJECT_DIR_ENV]) {
    return;
  }
  const root = getMainRepoRoot() ?? process.cwd();
  process.env[NOEMATA_PROJECT_DIR_ENV] = path.resolve(
    root,
    readProjectArg(argv) ?? WORKTREE_SCOPED_PROJECT,
  );
}

/** ClickHouse connection and database used by worktree commands. */
export interface WorktreeConnection {
  connection: ClickHouseConnection;
  database: string;
}

/**
 * Opens the selected project's ClickHouse connection for worktree commands.
 * Passes `null` to `fn` after a warning when the database is unavailable or
 * its credentials are missing or rejected.
 */
export async function withWorktreeConnection<T>(
  logger: Logger,
  fn: (opened: WorktreeConnection | null) => Promise<T>,
): Promise<T> {
  const projectDir = process.env[NOEMATA_PROJECT_DIR_ENV];
  const project = projectDir ? await getProject(projectDir) : null;
  if (!project?.config.db) {
    logger.warn('No database configured. Leaving the worktree databases in place.');
    return fn(null);
  }
  return withProjectDB({ project, logger }, async (db) => {
    let opened: WorktreeConnection | null;
    try {
      const { connection, database } = await db.connect({
        requestTimeout: null,
        coordination: async () => 'none',
      });
      opened = { connection, database };
    } catch (error) {
      if (
        !isMissingEnvError(error) &&
        !FileStoreAuthError.is(error) &&
        !ProjectDBUnavailableError.is(error)
      ) {
        throw error;
      }
      logger.warn(`${error.message} Leaving the worktree databases in place.`);
      opened = null;
    }
    return fn(opened);
  });
}
