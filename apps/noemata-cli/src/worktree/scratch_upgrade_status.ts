import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { UnsupportedSchemaVersionError } from '@noemata/cwd/deployment/errors';
import type { Project } from '@noemata/project-config/project_config.ts';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { scratchDeploymentName, worktreeScopedConfig } from '../project/worktree_scope.ts';
import { readServiceStates } from '../status/service_states.ts';

/**
 * Whether `pnpm dev-ws` upgrades the deployment of `projects/dev-ws` before it
 * starts the stack:
 * - `outdated`: the head revision uses a schema version below the newest this
 *   build serves, and the deployment is the checkout's scratch deployment with
 *   no running server and workflows disabled.
 * - `refused`: the head is outdated, and `reason` says why the deployment is
 *   not upgraded unattended.
 * - `current`: the deployment needs no upgrade. It has no head yet, or a head
 *   at the newest served schema version or above it, which `compose up`
 *   reports.
 */
export type ScratchUpgradeStatus =
  | { outdated: { deployment: string; schema_version: number; served: number } }
  | { refused: { deployment: string; schema_version: number; reason: string } }
  | { current: {} };

/** Reads the head revision of `project`'s deployment without writing. */
export async function readScratchUpgradeStatus(
  project: Project,
  logger: Logger,
  signal: AbortSignal,
): Promise<ScratchUpgradeStatus> {
  const head = await withProjectDB({ project, logger }, (db) =>
    withProjectDeployment({ db, reads: 'publishing', signal }, async ({ history }) => {
      let id: string | null;
      try {
        id = await history.headID(signal);
      } catch (error) {
        if (UnsupportedSchemaVersionError.is(error) || CoordinationNotInitializedError.is(error)) {
          return null;
        }
        throw error;
      }
      return id === null ? null : history.revision(id, signal);
    }),
  );
  if (head === null || head.schema_version >= SERVED_SCHEMA_VERSIONS.newest) {
    return { current: {} };
  }
  const { deployment_name: deployment, schema_version } = head;
  const refused = (reason: string): ScratchUpgradeStatus => ({
    refused: { deployment, schema_version, reason },
  });
  if (scratchDeploymentName(project) === null) {
    return refused(
      `${deployment} is not this checkout's scratch deployment, because the project configures a deployment name.`,
    );
  }
  if (worktreeScopedConfig(project).workflows?.enabled !== false) {
    return refused('The project enables workflows, so the upgrade needs a confirmed drain.');
  }
  const services = await readServiceStates(project, getProjectPaths(project));
  const running = services.some(
    ({ service, state }) => service === 'noemata' && (state === 'running' || state === 'starting'),
  );
  if (running) {
    return refused(
      'The Noemata server of this project is running. Stop it with `noemata compose stop`.',
    );
  }
  return { outdated: { deployment, schema_version, served: SERVED_SCHEMA_VERSIONS.newest } };
}
