import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { isManagedClickHouse } from './derive_clickhouse_db.ts';

/**
 * Whether the project needs a ClickHouse username of its own: an external
 * ClickHouse with `fs.remote`, where drafts and publications in the shared
 * file store are recorded under the username.
 */
export function requiresNamedClickHouseAccount(config: Pick<ProjectConfig, 'db' | 'fs'>): boolean {
  return (
    config.db !== undefined &&
    !isManagedClickHouse(config.db) &&
    config.fs !== undefined &&
    'remote' in config.fs
  );
}
