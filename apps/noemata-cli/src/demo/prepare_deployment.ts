import type { Project } from '@noemata/project-config/project_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { runClickHouseCompatibilityStep } from '../init/steps/db/clickhouse_compatibility_step.ts';
import {
  assertDeploymentReady,
  reportDeploymentReadiness,
} from '../project/deployment/report_initialization.ts';
import { updateProject } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';

/**
 * Records the running ClickHouse release before preparing the deployment and
 * its telemetry tables. Call after ClickHouse is reachable. Returns the project
 * with its recorded compatibility; exits with code 1 if preparation fails.
 */
export async function prepareDemoDeployment(
  project: Project,
  logger: Logger,
  interactive: boolean,
): Promise<Project> {
  const config = await runClickHouseCompatibilityStep(project.config, {
    envFile: getProjectPaths(project).envFile,
    pendingEnv: null,
    portOffset: getWorktreePortOffset(project.worktreeName),
    interactive,
  });
  const next = config === project.config ? project : { ...project, config };
  if (next !== project) {
    await updateProject(next);
  }
  assertDeploymentReady(
    await reportDeploymentReadiness(next, logger, { consent: 'yes' }),
    'noemata',
    'noemata demo start',
  );
  return next;
}
