import * as clack from '@clack/prompts';
import { readEnvFile, updateEnvFile } from '@noemata/deployment/env/env_file.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { withProjectDB } from '../../project/db/project_db.ts';
import { withProjectDeployment } from '../../project/deployment/with_project_deployment.ts';
import { answerOrExit } from '../../util/answer_or_exit.ts';
import {
  ENCRYPTION_CREDENTIAL_KEY,
  ENCRYPTION_SERVER_KEY,
  isValidEncryptionKey,
  LEGACY_ENCRYPTION_KEY,
} from './encryption_key.ts';

/** The encryption keys that neither `.env` nor the process environment sets. */
export async function missingEncryptionKeys(
  envFile: string,
): Promise<{ server: boolean; credential: boolean }> {
  const env = await readEnvFile(envFile);
  const has = (name: string) => process.env[name] !== undefined || env[name] !== undefined;
  return {
    server: !has(ENCRYPTION_SERVER_KEY) && !has(LEGACY_ENCRYPTION_KEY),
    credential: !has(ENCRYPTION_CREDENTIAL_KEY),
  };
}

/**
 * Whether the project's `fs.remote` deployment already serves a revision.
 * Returns `false` for another file-store mode, and `null` when the deployment
 * cannot be read, such as when ClickHouse is not running yet.
 */
export async function servesExistingDeployment(
  project: Project,
  logger: Logger,
  signal: AbortSignal,
): Promise<boolean | null> {
  if (project.config.fs === undefined || !('remote' in project.config.fs)) {
    return false;
  }
  try {
    return await withProjectDB({ project, logger }, (db) =>
      withProjectDeployment({ db, reads: 'serving', signal }, async (deployment) => {
        return (await deployment.history.headID(signal)) !== null;
      }),
    );
  } catch (error) {
    logger.debug('Could not read whether the deployment exists', { error });
    return null;
  }
}

async function promptKey(message: string): Promise<string | null> {
  const value = answerOrExit(
    await clack.password({
      message,
      validate: (input) =>
        input === undefined || input === '' || isValidEncryptionKey(input)
          ? undefined
          : 'Enter 64 hexadecimal characters, or leave it empty.',
    }),
  );
  return value === undefined || value === '' ? null : value;
}

/**
 * Asks for the encryption keys of an existing deployment that {@link missing}
 * names, and writes the ones entered to {@link envFile}. An empty answer for
 * the server key lets `.env` seeding generate one; an empty answer for the
 * credential key leaves it unset.
 */
export async function promptDeploymentKeys(
  envFile: string,
  missing: { server: boolean; credential: boolean },
): Promise<void> {
  const server = missing.server
    ? await promptKey(
        `This deployment already exists. Enter its server encryption key (${ENCRYPTION_SERVER_KEY}) to share sessions with its other instances, or leave it empty to generate a new one.`,
      )
    : null;
  const credential = missing.credential
    ? await promptKey(
        `Enter the deployment's credential encryption key (${ENCRYPTION_CREDENTIAL_KEY}) to read its shared credentials, or leave it empty to skip.`,
      )
    : null;
  const updates = {
    ...(server === null ? {} : { [ENCRYPTION_SERVER_KEY]: server }),
    ...(credential === null ? {} : { [ENCRYPTION_CREDENTIAL_KEY]: credential }),
  };
  if (Object.keys(updates).length > 0) {
    await updateEnvFile(envFile, updates);
  }
}
