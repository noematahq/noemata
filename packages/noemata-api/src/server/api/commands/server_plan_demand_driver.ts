import type { PlanDemandDriver } from '@noemata/frames/shared/db/resources/plan_demand_analysis.ts';
import { resolveClickHouseClusterName } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { APIContext } from '../context/api_context.ts';

/**
 * Creates the server deployment's ClickHouse SQL driver. The driver compiles
 * statements without connecting to ClickHouse. `_cluster_name` resolves to
 * the cluster in a view's deployment settings, or to the server's
 * `db.clickhouse.cluster` when the view has no settings.
 */
export async function serverPlanDemandDriver(
  config: APIContext['config'],
): Promise<PlanDemandDriver> {
  const [{ clickhouseSQLDriver }, { clickHouseClusterName }] = await Promise.all([
    import('@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts'),
    import('@noemata/clickhouse/shared/db/clickhouse_cluster_name.ts'),
  ]);
  const configured = resolveClickHouseClusterName(fromExternalVariant(config.db).value.cluster);
  return {
    ...clickhouseSQLDriver,
    deployment: config.deployment.name,
    clusterName: (settings) => clickHouseClusterName(settings, configured),
  };
}
