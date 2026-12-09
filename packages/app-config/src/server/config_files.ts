import path from 'node:path';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import type { ConfigSource } from './load/load_config_sources.ts';

const WORKSPACE_CONFIG_FILE = 'config/noemata.yml';
const WORKSPACE_CONFIG_FILE_DEV = 'config/noemata.dev.yml';

/**
 * Environment variable naming the Noemata project directory. When set,
 * {@link getNoemataConfigSources} includes that project's server config files.
 */
export const NOEMATA_PROJECT_DIR_ENV = 'NOEMATA_PROJECT_DIR';

/**
 * Environment variable holding the project's managed server config layer as
 * JSON. When set, {@link getNoemataConfigSources} uses it in place of
 * `config/server/server.yml`. `noemata server` sets it.
 */
export const NOEMATA_SERVER_CONFIG_ENV = 'NOEMATA_SERVER_CONFIG';

// Project-relative server config paths. Canonical definitions live in the CLI's
// `project_paths.ts` (`config/server/server{,.overrides}.yml`); duplicated here
// because configuration loading sits below `apps/noemata-cli` in the dep graph.
const PROJECT_CONFIG_FILE = 'config/server/server.yml';
const PROJECT_OVERRIDES_CONFIG_FILE = 'config/server/server.overrides.yml';

/** Return workspace-global config file paths under `rootDir`, in load order. */
export function getWorkspaceConfigFiles(rootDir: string): string[] {
  return [path.join(rootDir, WORKSPACE_CONFIG_FILE), path.join(rootDir, WORKSPACE_CONFIG_FILE_DEV)];
}

/** The project-owned server config layer, in load order (managed, then user overrides). */
function getProjectConfigSources(projectDir: string): ConfigSource[] {
  const managed = process.env[NOEMATA_SERVER_CONFIG_ENV];
  return [
    managed === undefined
      ? path.resolve(projectDir, PROJECT_CONFIG_FILE)
      : (JSON.parse(managed) as Record<string, unknown>),
    path.resolve(projectDir, PROJECT_OVERRIDES_CONFIG_FILE),
  ];
}

/**
 * Return the project directory from `NOEMATA_PROJECT_DIR`, or the current
 * directory when the variable is unset.
 */
export function resolveServerProjectDir(): string {
  return path.resolve(process.env[NOEMATA_PROJECT_DIR_ENV] ?? process.cwd());
}

/** Return the workspace config paths, followed by the project's server config layers when configured. */
export function getNoemataConfigSources(): ConfigSource[] {
  const sources: ConfigSource[] = getWorkspaceConfigFiles(ROOT_DIR);

  const projectDir = process.env[NOEMATA_PROJECT_DIR_ENV];
  if (projectDir) {
    sources.push(...getProjectConfigSources(projectDir));
  }

  return sources;
}
