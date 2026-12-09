import { worktreeDatabaseName } from '@noemata/workspace/worktree.ts';
import { DEFAULT_DEPLOYMENT_NAME } from '@noemata/app-config/config/app/deployment_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';

/**
 * Returns the deployment name of a project in worktree `worktreeName`, which
 * selects its ClickHouse database. `deployment.worktree` names the database
 * after the worktree.
 */
export function deriveDeploymentName(
  config: Pick<ProjectConfig, 'deployment'>,
  worktreeName: string | null,
): string {
  return config.deployment && 'worktree' in config.deployment
    ? (worktreeDatabaseName(worktreeName) ?? DEFAULT_DEPLOYMENT_NAME)
    : (config.deployment?.name ?? DEFAULT_DEPLOYMENT_NAME);
}
