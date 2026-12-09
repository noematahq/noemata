import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import {
  pruneResources,
  type PrunePlan,
} from '@noemata/clickhouse/shared/db/resources/prune_resources.ts';
import { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { coordinatorInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import { summarizeStep } from '@noemata/clickhouse/shared/db/resources/resource_steps.ts';
import { serverClock } from '@noemata/clickhouse/shared/db/resources/run_resource_steps.ts';
import { CommandRegistry } from '@noemata/commands/command_registry.ts';
import type { CommandIO } from '@noemata/commands/command_io.ts';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { FileLayer } from '@noemata/cwd/file_layer';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import {
  RESOURCE_PRUNE_SPEC,
  type ResourcePruneResult,
} from '@noemata/frames-schema/commands/resource_prune_spec.ts';
import type { CommandRunner } from '@noemata/frames/shared/commands/command_runner.ts';
import { createRegistryCommandRunner } from '@noemata/frames/shared/commands/registry_command_runner.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { Logger } from '@noemata/telemetry/logger';

/** What a workflow's commands change: the deployment the scheduler serves, as the instance identity. */
export interface WorkflowCommandHost {
  /** The instance identity's connection, which runs the resource statements. */
  connection: ClickHouseConnection;
  /** Holds the deployment's installation lock. */
  coordinator: Coordinator;
  history: DeploymentHistory;
  /** Layers that read and write the resource ledger. */
  areaLayers: readonly FileLayer[];
  deployment: string;
  /** The default database, which qualifies bare table names in the ledger. */
  database: string;
  credentials: CredentialClient;
  logger: Logger;
}

/**
 * Returns the command service of workflow runs on a scheduler that runs the
 * deployment's shared workflows. It runs `resource/prune` against the
 * served head as the instance identity, which needs the grants of each drop.
 */
export function createWorkflowCommandRunner(host: WorkflowCommandHost): CommandRunner {
  const registry = new CommandRegistry<{}, WorkflowCommandHost>().registerCommand(
    RESOURCE_PRUNE_SPEC,
    async () => ({
      json: async ({ args, io, host, signal }) =>
        pruneResult(
          await pruneResources({
            installer: installerFor(host, io, signal),
            lock: coordinatorInstallLock({
              coordinator: host.coordinator,
              deployment: host.deployment,
              // The coordinator renews a lease by holder, so each prune run needs a unique holder.
              holder: `the workflow scheduler on ${hostname()} (pid ${process.pid}, run ${randomUUID()})`,
            }),
            history: host.history,
            credentials: host.credentials,
            dryRun: args.dry_run ?? false,
            onPlan: () => {},
            signal,
          }),
          args.dry_run ?? false,
        ),
    }),
  );
  return createRegistryCommandRunner(registry, () => host);
}

/** An installer over the instance identity's connection that logs each step to the run's events. */
function installerFor(
  host: WorkflowCommandHost,
  io: CommandIO,
  signal: AbortSignal,
): ClickHouseResourceInstaller {
  const sql = host.connection.resources;
  return new ClickHouseResourceInstaller({
    sql,
    ledger: fileResourceLedger({ layers: host.areaLayers, database: host.database, signal }),
    deployment: host.deployment,
    database: host.database,
    logger: host.logger,
    clock: serverClock(sql),
    onProgress: (progress) => {
      if ('step' in progress) {
        io.log('info', `${progress.step.table}: ${progress.step.description}`);
      }
    },
  });
}

/** The JSON result of a prune: what it retired, and the drop steps it ran or would run. */
function pruneResult(plan: PrunePlan, dryRun: boolean): ResourcePruneResult {
  return {
    revision: plan.revision,
    retired: plan.retiring.map((object) =>
      'rollup' in object
        ? { kind: 'rollup', table: object.rollup.table, name: object.rollup.name }
        : {
            kind: object.accelerator.kind,
            table: object.accelerator.table,
            name: object.accelerator.name,
          },
    ),
    steps: plan.drops.flatMap(({ table, steps }) =>
      steps.map((step) => ({
        table,
        resource: step.resource,
        description: summarizeStep(step).description,
      })),
    ),
    dry_run: dryRun,
  };
}
