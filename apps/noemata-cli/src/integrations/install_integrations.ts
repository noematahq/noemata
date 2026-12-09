import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { applyIntegrationEdits } from '../init/apply_integrations.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { writeProjectSettingsFile } from '../project/deployment/project_deployment_settings.ts';
import { type InstallOptions } from '../init/install_options.ts';
import { syncPackFiles } from '../init/sync_pack_files.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { validateAffectedFrames } from '../validate/validate_affected.ts';
import { renderCheckDiagnostics } from '../validate/format_diagnostics.ts';
import type { InstallChecks } from './install_checks.ts';

export interface InstallIntegrationsOptions extends InstallOptions {
  /**
   * The ids of the integrations to install, or `null` for every enabled one.
   * A subset installs only those integrations' frame packs, skills, and file
   * edits, and removes no orphaned packs.
   */
  only: ReadonlySet<string> | null;
  /** Checks applied to the frame files this install wrote and their dependents. */
  checks: InstallChecks;
  logger: Logger;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
}

/**
 * Install the content of the project's enabled integrations: their frame
 * packs, their skills, and their edits to files such as
 * `~/.claude/settings.json`. It writes the project's `.settings.json` with
 * the revision settings of enabled integrations. It then validates the frames
 * this install changed, unless
 * {@link InstallIntegrationsOptions.checks} is `none`.
 *
 * @throws {GracefulExitError} when a check fails. The written files stay on disk.
 */
export async function installIntegrations(
  project: Project,
  options: InstallIntegrationsOptions,
): Promise<void> {
  const { framePaths } = await applyIntegrationEdits(project, {
    only: options.only,
    skills: options.skills,
    externalEdits: options.externalEdits,
  });
  await syncPackFiles(project.dir);
  const { enabled } = await resolveProjectIntegrations(project);
  await writeProjectSettingsFile(project, enabled);
  if (options.checks === 'none' || framePaths.length === 0) {
    return;
  }
  await checkInstalledFrames(project, framePaths, options);
}

/**
 * Validate the frames in the dependency closure of {@link framePaths}. A broken
 * hand-authored frame outside that closure does not fail the install.
 */
async function checkInstalledFrames(
  project: Project,
  framePaths: string[],
  options: InstallIntegrationsOptions,
): Promise<void> {
  // Closes the database connections that credential status checks open.
  await using resources = new AsyncDisposableStack();
  const selection = {
    project,
    fileInputs: framePaths,
    cwd: project.dir,
    credentials: createProjectCredentialClient(project, options.logger, resources),
    signal: options.signal,
  };
  const outcome = await validateAffectedFrames(selection);

  // No frame depends on the written files, such as a pack that only ships docs.
  if ('noMatch' in outcome || 'noFrames' in outcome) {
    return;
  }

  if ('aborted' in outcome) {
    clack.log.error(outcome.aborted.reason);
    throw new GracefulExitError(1);
  }

  const { errors, errorCount, warnings } = renderCheckDiagnostics(outcome.completed, {
    projectDir: project.dir,
    cwd: process.cwd(),
  });
  for (const line of warnings) {
    clack.log.warn(line);
  }
  if (errors.length === 0) {
    clack.log.success('Installed frames are valid.');
    return;
  }

  for (const line of errors) {
    clack.log.error(line);
  }
  clack.log.error(
    `${errorCount} issue${errorCount === 1 ? '' : 's'} in the frames this install wrote. ` +
      'The files are on disk. Run the command again once the cause is fixed, or pass --no-validate to skip this check.',
  );
  throw new GracefulExitError(1);
}
