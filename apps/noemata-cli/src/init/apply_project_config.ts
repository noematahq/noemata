import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { InstallChecks } from '../integrations/install_checks.ts';
import { installIntegrations } from '../integrations/install_integrations.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { writeProjectFiles } from '../project/write_project_files.ts';
import { prepareProjectEnv } from './env/prepare_project_env.ts';
import type { InstallOptions } from './install_options.ts';
import { provisionManagedBinaries } from './provision_binaries.ts';

export interface ApplyProjectConfigOptions extends InstallOptions {
  /** Checks applied to the frame files the integration install writes. */
  checks: InstallChecks;
  /** Whether a terminal can answer prompts, such as for an existing deployment's encryption keys. */
  interactive: boolean;
  logger: Logger;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
}

/**
 * Bring a configured project's files in line with its `noemata.json`, in the
 * order each step needs: the `.env` secrets, the service configs, the enabled
 * integrations' content, and the managed service binaries. `init` and `config`
 * run it after writing the config.
 */
export async function applyProjectConfig(
  project: Project,
  options: ApplyProjectConfigOptions,
): Promise<void> {
  const paths = getProjectPaths(project);
  await prepareProjectEnv(project, options);
  await writeProjectFiles(project);
  await installIntegrations(project, { ...options, only: null });
  // Provision the managed binaries so the first `noemata compose up` starts
  // without a download. `up` runs the same idempotent checks.
  await provisionManagedBinaries(project, paths);
}
