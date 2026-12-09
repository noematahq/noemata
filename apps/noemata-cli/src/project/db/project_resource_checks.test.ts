import { describe, expect, it } from 'vitest';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { projectResourceChecks, projectSQLDriver } from './project_resource_checks.ts';

const WITHOUT_DB: Project = { dir: '/p', name: 'p', config: {}, local: {}, worktreeName: null };
const WITH_CLICKHOUSE: Project = {
  ...WITHOUT_DB,
  config: {
    db: {
      clickhouse: { binary: { version: '26.8', http_port: 8123 } },
    },
  },
};

describe('projectSQLDriver', () => {
  it("uses the driver of the project's database, and of the default database without one", () => {
    expect({
      withClickHouse: projectSQLDriver(WITH_CLICKHOUSE) === clickhouseSQLDriver,
      withoutDB: projectSQLDriver(WITHOUT_DB) === clickhouseSQLDriver,
      checks: projectResourceChecks(WITHOUT_DB).dialect === clickhouseSQLDriver.viewDialect,
    }).toEqual({ withClickHouse: true, withoutDB: true, checks: true });
  });
});
