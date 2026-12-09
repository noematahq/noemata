import path from 'node:path';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import { loadConfig } from '@noemata/app-config/load/load.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { buildManagedServerConfig } from '../../services/noemata/write_config.ts';
import {
  CONFIG_DIR,
  getProjectPaths,
  SERVER_DIR,
  SERVER_OVERRIDES_CONFIG_FILE,
} from '../project_paths.ts';
import { worktreeScopedConfig } from '../worktree_scope.ts';

/**
 * The server config the project's server loads: the managed layer built from
 * `noemata.json`, under the user's `server.overrides.yml` and the environment.
 * Builds the layer as `noemata server` does, so the result does not depend on a
 * `server.yml` that may be missing or describe an earlier config.
 */
export async function loadServerConfig(project: Project, logger: Logger): Promise<AppConfig> {
  const managed = await buildManagedServerConfig(
    getProjectPaths(project),
    worktreeScopedConfig(project),
    project.worktreeName,
  );
  return loadConfig({
    env: process.env,
    sources: [
      managed,
      path.join(project.dir, CONFIG_DIR, SERVER_DIR, SERVER_OVERRIDES_CONFIG_FILE),
    ],
    logger,
  });
}
