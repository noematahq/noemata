import { DEFAULT_DEPLOYMENT_NAME } from '@noemata/app-config/config/app/deployment_config.ts';
import { DEFAULT_CLICKHOUSE_CLUSTER } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import type { PlanDemandDriver } from '@noemata/frames/shared/db/resources/plan_demand_analysis.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { NARROWS_EVERY_COLUMN } from '@noemata/frames/shared/testing/compile_view.ts';
import { clickhouseSQLDriver } from '../db/clickhouse_sql_driver.ts';
import { clickHouseClusterName } from '../db/clickhouse_cluster_name.ts';

/**
 * ClickHouse SQL services for compilation and plan-demand analysis using the
 * default deployment.
 */
export const CLICKHOUSE_COMPILER_DRIVER: PlanDemandDriver = {
  ...clickhouseSQLDriver,
  deployment: DEFAULT_DEPLOYMENT_NAME,
  clusterName: (settings) => clickHouseClusterName(settings, DEFAULT_CLICKHOUSE_CLUSTER),
};

/** The ClickHouse compiler of a test whose tables have no installed resources. */
export const CLICKHOUSE_COMPILER = new ViewCompiler(
  CLICKHOUSE_COMPILER_DRIVER,
  NARROWS_EVERY_COLUMN,
);
