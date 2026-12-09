import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import {
  resourceChecksOf,
  type ResourceChecks,
} from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { Project, ProjectDBConfig } from '@noemata/project-config/project_config.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { deriveDeploymentName } from '../deployment/deployment_name.ts';

/** The database `noemata init` configures when a project sets none. */
export const DEFAULT_DB: ProjectDBConfig = { clickhouse: { binary: {} } };

/** The SQL driver of the project's `db`, or of {@link DEFAULT_DB} when it sets none. */
export function projectSQLDriver(project: Project): typeof clickhouseSQLDriver {
  const { type } = fromExternalVariant(project.config.db ?? DEFAULT_DB);
  switch (type) {
    case 'clickhouse':
      return clickhouseSQLDriver;
  }
}

/** Resource checks backed by the project's SQL driver. */
export function projectResourceChecks(project: Project): ResourceChecks {
  return resourceChecksOf(
    projectSQLDriver(project),
    deriveDeploymentName(project.config, project.worktreeName),
  );
}
