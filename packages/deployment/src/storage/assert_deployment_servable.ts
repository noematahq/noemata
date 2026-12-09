import type { DBChannels } from '@noemata/client/types.ts';
import type { FileStoreSchemaStatus } from '@noemata/clickhouse/fs/file_store_schema_upgrade.ts';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import {
  deploymentSettingsDifferences,
  readDeploymentSettings,
  type DeploymentDBSettings,
} from '@noemata/cwd/deployment/settings';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { describeSettingsMismatch } from '../settings/describe_settings_mismatch.ts';
import { projectDBSettings } from '../settings/project_db_settings.ts';
import type { ServableDeployment } from './open_deployment.ts';
import { openStandingDeployment } from './open_standing_deployment.ts';
import { FileStoreSchemaNotCurrentError } from './storage_errors.ts';

/**
 * One thing a deployment lacks before a server serves it, which
 * deployment storage preparation resolves:
 * - `schema`: the file store's schema is `missing` or `stale`.
 * - `coordination`: the coordination table does not exist. `error` is the
 *   error of the head read.
 * - `revision`: the deployment has no head.
 */
export type DeploymentInitializationStep =
  | { schema: Extract<FileStoreSchemaStatus, { missing: {} } | { stale: unknown }> }
  | { coordination: { error: CoordinationNotInitializedError } }
  | { revision: {} };

/**
 * Whether a server would serve the deployment: `ready` with the ID of the
 * revision the head names, or `pending` with the steps of an initialization.
 */
export type DeploymentReadiness =
  { ready: { head: string } } | { pending: { steps: DeploymentInitializationStep[] } };

/**
 * Reads the file-store schema marker and deployment head without writing.
 * Throws `FileStoreSchemaNotCurrentError` when a newer Noemata version applied
 * the schema. Throws `UnsupportedSchemaVersionError` when the head names
 * a revision at a schema version this build does not serve. Throws
 * `DeploymentNameMismatchError` when the head records another deployment
 * name. Initialization does not resolve these states.
 */
export async function readDeploymentReadiness(
  deployment: Pick<ServableDeployment, 'schemaStatus' | 'history'>,
  signal: AbortSignal,
): Promise<DeploymentReadiness> {
  const [status, head] = await Promise.all([
    deployment.schemaStatus === null ? null : deployment.schemaStatus(signal),
    readHead(deployment.history, signal),
  ]);
  const steps: DeploymentInitializationStep[] = [];
  if (status !== null && !('current' in status)) {
    if ('outdated' in status) {
      throw new FileStoreSchemaNotCurrentError(status);
    }
    steps.push({ schema: status });
  }
  if (typeof head !== 'string') {
    steps.push(head);
  }
  return typeof head === 'string' && steps.length === 0
    ? { ready: { head } }
    : { pending: { steps } };
}

/** Returns the head's revision ID, or the initialization step that creates a head. */
async function readHead(
  history: DeploymentHistory,
  signal: AbortSignal,
): Promise<string | DeploymentInitializationStep> {
  try {
    return (await history.headID(signal)) ?? { revision: {} };
  } catch (error) {
    if (CoordinationNotInitializedError.is(error)) {
      return { coordination: { error } };
    }
    throw error;
  }
}

/**
 * Stops startup when the deployment is not ready for this binary. The error
 * identifies the required operator action, such as running an initialization
 * command or deploying a compatible version. The server exits during boot
 * instead of returning `503` and retrying.
 */
export async function assertDeploymentServable(
  deployment: Pick<ServableDeployment, 'schemaStatus' | 'history'>,
  signal: AbortSignal,
): Promise<void> {
  const readiness = await readDeploymentReadiness(deployment, signal);
  if ('ready' in readiness) {
    return;
  }
  const [step] = readiness.pending.steps;
  if ('schema' in step!) {
    throw new FileStoreSchemaNotCurrentError(step.schema);
  }
  if ('coordination' in step) {
    throw step.coordination.error;
  }
  throw new DeploymentNotInitializedError();
}

/**
 * Logs a warning when the head revision's database settings differ from
 * `expected` or the revision has no settings file. The server config has no
 * integration or collect settings to compare. When `diskDrafts` is true, pages
 * and API requests read project drafts; scheduled workflows read revision
 * settings.
 */
export async function warnOnSettingsMismatch(
  history: DeploymentHistory,
  expected: DeploymentDBSettings,
  diskDrafts: boolean,
  logger: Logger,
  signal: AbortSignal,
): Promise<void> {
  const snapshot = await history.snapshot(signal);
  // `assertDeploymentServable` has checked that the deployment has a head.
  const revision = snapshot.revision!.id;
  const recorded = await readDeploymentSettings(history, snapshot.content, signal);
  if (recorded === null) {
    logger.warn(describeSettingsMismatch(revision, null, diskDrafts));
    return;
  }
  const differences = deploymentSettingsDifferences({ db: recorded.db }, { db: expected });
  if (differences.length > 0) {
    logger.warn(describeSettingsMismatch(revision, differences, diskDrafts));
  }
}

/**
 * Checks the deployment at boot as the database instance identity, which is
 * the account that reads the file store for scheduling. A disk deployment is
 * opened without a file store. Logs a warning when the head revision's
 * database settings differ from the settings projected from `config`.
 */
export async function checkDeploymentAtStartup(options: {
  config: SingleTenantAppConfig;
  /** The project directory the server runs for. */
  projectDir: string;
  channels: DBChannels;
  logger: Logger;
  signal: AbortSignal;
}): Promise<void> {
  const { config, projectDir, channels, logger, signal } = options;
  const deployment = await openStandingDeployment({ config, projectDir, channels, signal });
  await assertDeploymentServable(deployment, signal);
  await warnOnSettingsMismatch(
    deployment.history,
    projectDBSettings(config.db.clickhouse.cluster),
    draftsOnDisk(config.fs),
    logger,
    signal,
  );
}
