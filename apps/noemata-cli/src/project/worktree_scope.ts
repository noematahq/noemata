import path from 'node:path';
import { worktreeDatabaseName } from '@noemata/workspace/worktree.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { applyProjectLocalConfig } from '@noemata/project-config/local/apply_project_local_config.ts';
import { isDevLaunchAvailable } from '../services/noemata/start.ts';
import { NOEMATA_PROJECT_LOCAL_CONFIG } from './project_files.ts';

// TODO: Worktree scoping is development-only tooling for parallel checkouts
// of the monorepo, yet it ships in the CLI bundle together with
// `@noemata/workspace/worktree.ts` and the `worktree` command group. Move
// it out of the shipped bundle, for example into the dev CLI or a
// development-only entry point, so an installed `noemata` carries no git
// worktree logic.

/**
 * Project assigned a separate deployment name in each checkout.
 */
export const WORKTREE_SCOPED_PROJECT = path.join('projects', 'dev-ws');

/**
 * The main-tree deployment name for `projects/dev-ws`. `worktree:clean --prune`
 * skips names without the `noemata_wt_` prefix, including this database.
 */
const MAIN_TREE_SCOPE = 'noemata_dev_ws';

/**
 * Returns the deployment name for `projects/dev-ws` in the checkout of
 * `project`. Linked worktrees use the worktree name; the main tree uses
 * {@link MAIN_TREE_SCOPE}. Returns `null` for other projects or outside a
 * source checkout.
 */
function worktreeScope(project: Project): string | null {
  if (!isDevLaunchAvailable() || !path.resolve(project.dir).endsWith(WORKTREE_SCOPED_PROJECT)) {
    return null;
  }
  return worktreeDatabaseName(project.worktreeName) ?? MAIN_TREE_SCOPE;
}

/**
 * Returns the config this checkout runs with, including settings from
 * `noemata.local.json` and the worktree deployment name applied.
 */
export function worktreeScopedConfig(project: Project): ProjectConfig {
  return scopeProjectConfig(localConfig(project), worktreeScope(project));
}

/**
 * Returns the deployment name of the checkout's scratch deployment of
 * `projects/dev-ws`, or `null` when `project` opens another deployment: another
 * project, a checkout outside the source tree, or a configured
 * `deployment.name` or `deployment.worktree`.
 */
export function scratchDeploymentName(project: Project): string | null {
  const scope = worktreeScope(project);
  const config = localConfig(project);
  return scope !== null && scopeProjectConfig(config, scope) !== config ? scope : null;
}

function localConfig(project: Project): ProjectConfig {
  return applyProjectLocalConfig(
    project.config,
    project.local,
    path.join(project.dir, NOEMATA_PROJECT_LOCAL_CONFIG),
  );
}

/**
 * Returns `config` with `deployment.name` set to `scope` when no explicit name
 * is configured. The CLI uses the scoped config to generate `server.yml`, open
 * the deployment, and render frames. The generated server config uses the
 * same name. This function never changes `noemata.json`. A `null` scope returns
 * `config` unchanged.
 */
export function scopeProjectConfig(config: ProjectConfig, scope: string | null): ProjectConfig {
  if (
    scope === null ||
    (config.deployment && ('worktree' in config.deployment || config.deployment.name !== undefined))
  ) {
    return config;
  }
  return { ...config, deployment: { name: scope } };
}
