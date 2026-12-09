import type { CollectSchemaOwner } from '@noemata/cwd/deployment/settings';
import {
  collectSchemaOwner,
  resolveCollectSchema,
} from '@noemata/project-config/collect/collect_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ServiceKind } from './service_kind.ts';

/** A service that `noemata compose up` starts only when the deployment is ready. */
export type DeploymentDependentService = Exclude<ServiceKind, 'clickhouse'>;

/**
 * Returns `service` when `noemata compose up` must prepare the deployment and
 * confirm readiness before starting the service.
 * Returns `null` for a service that starts without a ready deployment:
 *
 * - The server serves the deployment's revision, so it always waits.
 * - When the deployment owns the collector's tables (`collect.schema`), its
 *   first publication creates them. The collector's exporter reads the columns
 *   of those tables once, when the collector starts, so the collector waits. A
 *   collector that is already running is not started again and does not wait.
 * - When the collector owns the tables, the exporter creates them and the
 *   first publication reads them, so the collector does not wait.
 */
export function deploymentDependentService(
  service: ServiceKind,
  options: { schemaOwner: CollectSchemaOwner; alreadyRunning: boolean },
): DeploymentDependentService | null {
  switch (service) {
    case 'clickhouse':
      return null;
    case 'collector':
      return options.schemaOwner === 'noemata' && !options.alreadyRunning ? service : null;
    case 'noemata':
      return service;
  }
}

/**
 * Returns warnings when the deployment owns the collector's tables but cannot
 * create them or configure an external collector. `services` lists the
 * services that `noemata compose up` starts.
 */
export function collectorTableWarnings(
  config: Pick<ProjectConfig, 'collect' | 'db' | 'fs'>,
  services: readonly ServiceKind[],
): string[] {
  if (collectSchemaOwner(resolveCollectSchema(config.collect)) !== 'noemata') {
    return [];
  }
  const warnings: string[] = [];
  if (services.includes('collector') && config.db !== undefined && config.fs === undefined) {
    warnings.push(
      "The deployment owns the collector's tables (`collect.schema`), but this project has no `fs` setting and publishes no revision. " +
        'Nothing creates the tables the collector writes. ' +
        'Set `fs`, or set `collect.schema` to `{ "collector": {} }` to let the collector create the tables.',
    );
  }
  const collector = config.collect?.collector;
  if (collector !== undefined && 'external' in collector) {
    warnings.push(
      "The deployment owns the collector's tables (`collect.schema` defaults to `noemata`), and this project uses an external collector whose config Noemata does not write. " +
        "Set `create_schema: false` in that collector's ClickHouse exporter, and start or restart the collector after the first publication.",
    );
  }
  return warnings;
}
