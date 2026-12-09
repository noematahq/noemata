import type { DBConnectionConfig } from '@noemata/app-config/config/db/db_config.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { deriveDeploymentName } from '../deployment/deployment_name.ts';
import { deriveClickHouseConnection } from './derive_clickhouse_db.ts';
import { NoFileStoreError } from './project_file_store_errors.ts';
import { ProjectDBUnavailableError } from './project_db_errors.ts';

export interface FileStoreTarget {
  /** The address and shared settings the channel opens against. */
  clickhouse: DBConnectionConfig['clickhouse'];
  /** The deployment database that holds the file-store tables. */
  deployment: string;
}

/**
 * Returns the ClickHouse connection settings and deployment database for remote
 * file storage of a project in worktree `worktreeName`.
 *
 * Throws {@link NoFileStoreError} when the project has no remote file store.
 */
export function resolveFileStoreTarget(
  config: ProjectConfig,
  worktreeName: string | null,
): FileStoreTarget {
  const { db, fs } = config;

  if (!fs) {
    throw new NoFileStoreError('unset');
  }
  const mode = fromExternalVariant(fs);
  if (mode.type === 'local') {
    throw new NoFileStoreError(mode.type);
  }
  if (!db) {
    throw new ProjectDBUnavailableError('No ClickHouse backend is configured for this project.');
  }
  return {
    clickhouse: deriveClickHouseConnection(db, getWorktreePortOffset(worktreeName)),
    deployment: deriveDeploymentName(config, worktreeName),
  };
}
