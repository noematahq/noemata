import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { ensureEnvFilePermissions } from '@noemata/deployment/env/env_file.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { ensureAccountCredentials } from './account_credentials.ts';
import {
  missingEncryptionKeys,
  promptDeploymentKeys,
  servesExistingDeployment,
} from './deployment_keys.ts';
import {
  ENCRYPTION_CREDENTIAL_KEY,
  ENCRYPTION_SERVER_KEY,
  ensureEncryptionKey,
} from './encryption_key.ts';

export interface PrepareProjectEnvOptions {
  /** Whether a terminal can answer the encryption-key prompts. */
  interactive: boolean;
  logger: Logger;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
}

/**
 * Adds the secrets the server needs to the project's `.env`: the ClickHouse
 * account variables and the server encryption key. Keeps every value that
 * `.env` or the process environment already sets, and restricts the file's
 * permissions.
 *
 * When `.env` has no server key and the project's `fs.remote` deployment
 * already serves a revision, asks for the deployment's server and credential
 * keys in a terminal. Without a terminal it generates the server key and warns
 * about each key it could not ask for.
 */
export async function prepareProjectEnv(
  project: Project,
  options: PrepareProjectEnvOptions,
): Promise<void> {
  const paths = getProjectPaths(project);
  // First, so the deployment check below can connect with these accounts.
  await ensureAccountCredentials(paths.envFile, project.config);
  const missing = await missingEncryptionKeys(paths.envFile);
  if (missing.server) {
    const existing = await servesExistingDeployment(project, options.logger, options.signal);
    if (existing === true && options.interactive) {
      await promptDeploymentKeys(paths.envFile, missing);
    } else if (existing === true) {
      clack.log.warn(
        `This deployment already exists. Generated a new ${ENCRYPTION_SERVER_KEY}; set it to the deployment's key to share sessions with its other instances.` +
          (missing.credential
            ? ` Set ${ENCRYPTION_CREDENTIAL_KEY} to read the deployment's shared credentials.`
            : ''),
      );
    }
  }
  await ensureEncryptionKey(paths.envFile);
  // Seeding writes only missing keys, so a complete `.env` is never rewritten
  // and keeps the mode it was created with.
  await ensureEnvFilePermissions(paths.envFile);
}
