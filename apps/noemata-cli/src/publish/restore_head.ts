import { DeploymentHeadExistsError } from '@noemata/cwd/deployment/errors';
import {
  planStoredRevisionResources,
  storedRevisionInstallation,
} from '@noemata/clickhouse/shared/db/resources/publication_resources.ts';
import { coordinatorInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import { NO_ADOPTIONS } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { resourceReport } from '../resource/report_resources.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import { installationHolder, withProjectResources } from '../resource/with_project_resources.ts';

/** Installs a stored revision's resources and restores its head without publishing draft files. */
export async function restoreDeploymentHead(options: {
  project: Project;
  logger: Logger;
  revisionID: string;
  dryRun: boolean;
  /** Print every installation step instead of resource counts. */
  verbose: boolean;
  signal: AbortSignal;
}): Promise<DeploymentRevision> {
  const { project, logger, revisionID, dryRun, signal } = options;
  const report = resourceReport({ detail: options.verbose ? 'steps' : 'count', spinner: false });
  return withProjectDB({ project, logger }, (db) =>
    withProjectDeployment({ db, reads: 'serving', signal }, async (deployment) => {
      const { history } = deployment;
      const revision = await history.revision(revisionID, signal);
      let head: string | null;
      try {
        head = await history.headID(signal);
      } catch (error) {
        if (!CoordinationNotInitializedError.is(error)) {
          throw error;
        }
        head = null;
      }
      if (head !== null && head !== revisionID) {
        throw new DeploymentHeadExistsError(head);
      }
      if (!dryRun) {
        await deployment.ensureCoordination(signal);
      }
      return withProjectResources(
        { db, areaLayers: deployment.areaLayers, onProgress: report.progress, signal },
        async (installer) => {
          if (dryRun) {
            const plan = await planStoredRevisionResources(
              installer,
              history,
              revisionID,
              projectCredentialClient(db),
              signal,
            );
            report.plan(plan, await installer.retiring(plan, signal));
            installer.assertInstallable(plan, NO_ADOPTIONS);
            await installer.assertGrants(plan, signal);
            return revision;
          }
          const installation = await storedRevisionInstallation(
            {
              installer,
              lock: coordinatorInstallLock({
                coordinator: deployment.coordinator,
                deployment: installer.deployment,
                holder: installationHolder(deployment.username),
              }),
              onPlan: report.plan,
              credentials: projectCredentialClient(db),
              adoption: NO_ADOPTIONS,
            },
            history,
            revisionID,
            signal,
          );
          try {
            const restored = await history.restoreHead(revisionID, signal, installation.activate);
            await installation.settle(signal);
            return restored;
          } finally {
            await installation.release();
          }
        },
      );
    }),
  );
}
