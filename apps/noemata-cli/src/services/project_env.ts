import {
  INSTANCE_IDENTITY_PASSWORD_ENV,
  INSTANCE_IDENTITY_USERNAME_ENV,
} from '@noemata/app-config/load/instance_identity_env.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { isPermittedSecretName } from '@noemata/secrets/server/secret_environment.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../project/current_user.ts';
import { isManagedClickHouse } from '../project/db/derive_clickhouse_db.ts';
import type { ProjectPaths } from '../project/project_paths.ts';
import { MissingEnvError } from './service_start.ts';

/**
 * Whether a service that `noemata compose up` starts reads the instance identity from
 * the environment by name: a managed ClickHouse, whose `default` user takes
 * its password from `NOEMATA_INSTANCE_IDENTITY_PASSWORD`, or a managed
 * collector, whose ClickHouse exporter reads both variables.
 */
function managedServiceReadsInstanceIdentity(config: ProjectConfig): boolean {
  if (!config.db) {
    return false;
  }
  const collector = config.collect?.collector
    ? fromExternalVariant(config.collect.collector)
    : undefined;
  return (
    isManagedClickHouse(config.db) || (collector !== undefined && collector.type !== 'external')
  );
}

/**
 * The environment `noemata compose up` gives the project's services: the
 * process environment over the values of `<project>/.env`, without
 * `NOEMATA_SECRET_*` variables from the file. Leaves {@link process.env} unchanged.
 */
export async function readProjectEnv(paths: ProjectPaths): Promise<NodeJS.ProcessEnv> {
  const fromFile = await readEnvFile(paths.envFile);
  const kept = Object.entries(fromFile).filter(([key]) => !isPermittedSecretName(key));
  return { ...Object.fromEntries(kept), ...process.env };
}

/**
 * Loads `<project>/.env` into {@link process.env} and returns its values.
 * Existing environment variables take precedence over values from the file.
 * `NOEMATA_SECRET_*` variables stay out of the process environment; secret
 * environments read them from the file.
 */
export async function loadProjectEnv(paths: ProjectPaths): Promise<Record<string, string>> {
  const fromFile = await readEnvFile(paths.envFile);
  for (const [key, value] of Object.entries(fromFile)) {
    if (process.env[key] === undefined && !isPermittedSecretName(key)) {
      process.env[key] = value;
    }
  }
  return fromFile;
}

/**
 * Throws {@link MissingEnvError} when a project with a database lacks the
 * current user's variables, or lacks the instance identity's variables while a
 * managed ClickHouse or collector reads them. A password may be empty. Call
 * after {@link loadProjectEnv} to include values from `.env`.
 */
export function validateProjectEnv(project: Project): void {
  if (!project.config.db) {
    return;
  }
  const missing = [
    ...(process.env[NOEMATA_USERNAME] ? [] : [NOEMATA_USERNAME]),
    ...(process.env[NOEMATA_PASSWORD] === undefined ? [NOEMATA_PASSWORD] : []),
    ...(managedServiceReadsInstanceIdentity(project.config)
      ? [
          ...(process.env[INSTANCE_IDENTITY_USERNAME_ENV] ? [] : [INSTANCE_IDENTITY_USERNAME_ENV]),
          ...(process.env[INSTANCE_IDENTITY_PASSWORD_ENV] === undefined
            ? [INSTANCE_IDENTITY_PASSWORD_ENV]
            : []),
        ]
      : []),
  ];

  if (missing.length > 0) {
    throw new MissingEnvError(
      missing,
      'Run `noemata config` to set the ClickHouse account in the project `.env`.',
    );
  }
}
