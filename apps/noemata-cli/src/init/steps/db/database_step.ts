import type { ProjectConfig, ProjectDBConfig } from '@noemata/project-config/project_config.ts';
import { runClickHouseStep } from './clickhouse_step.ts';

/**
 * Step 1: Database.
 *
 * ClickHouse is the only supported database, so there is nothing to select and
 * the step goes straight to the ClickHouse step. Add a `clack.select` over the
 * supported databases here when a second backend lands.
 */
export async function runDatabaseStep(
  existing?: ProjectConfig,
): Promise<ProjectConfig & { db: ProjectDBConfig }> {
  return { ...existing, db: await runClickHouseStep(existing?.db) };
}
