import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { getProjectPaths, type ProjectPaths } from '../../project/project_paths.ts';
import { ENCRYPTION_SERVER_KEY, LEGACY_ENCRYPTION_KEY } from './encryption_key.ts';

/**
 * Whether `prepareProjectEnv` has run for this checkout: a server encryption
 * key is set in the process environment or in `.env`, and `.env` holds no
 * legacy key that `prepareProjectEnv` would rename.
 *
 * This module doesn't import `prepare_project_env.ts`, because its deployment
 * check loads the ClickHouse client and DB engine into `noemata server`, which
 * runs the server bundle with its own copy of them.
 */
export async function isProjectEnvPrepared(paths: ProjectPaths): Promise<boolean> {
  if (process.env[ENCRYPTION_SERVER_KEY] !== undefined) {
    return true;
  }
  const env = await readEnvFile(paths.envFile);
  return env[ENCRYPTION_SERVER_KEY] !== undefined && !(LEGACY_ENCRYPTION_KEY in env);
}

/**
 * Exits with an error naming `noemata init` when {@link isProjectEnvPrepared}
 * is false for {@link project}.
 *
 * @throws {GracefulExitError} when the project's `.env` is not prepared.
 */
export async function assertProjectEnvPrepared(project: Project): Promise<void> {
  const paths = getProjectPaths(project);
  if (await isProjectEnvPrepared(paths)) {
    return;
  }
  clack.log.error(
    `${paths.envFile} has no ${ENCRYPTION_SERVER_KEY}. Run \`noemata init --project ${project.dir}\`, or set the key in the environment.`,
  );
  throw new GracefulExitError(1);
}
