import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { FrameWorkspace } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { openCheckoutWorkspace } from '../project/checkout_frame_store.ts';
import { projectResourceChecks, projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { getProjectsConfig } from '../project/project_files.ts';
import { findExistingProject } from '../project/resolve_project.ts';
import { checkoutCatalogPlanner } from '../publish/checkout_catalog_planner.ts';
import { createProjectCredentialClient } from './project_credential_client.ts';

/** The directory used to locate a project. `projectDir` takes precedence over `cwd`. */
export interface ProjectLocation {
  cwd: string;
  projectDir: string | null;
}

/** Finds the project at `projectDir`, or at or above `cwd`. Throws {@link CommandFailedError} if no project is found. */
export async function findProject(options: ProjectLocation): Promise<Project> {
  const startDir = options.projectDir ?? options.cwd;
  const project = await findExistingProject(
    startDir,
    await getProjectsConfig(startDir),
    options.projectDir !== null,
  );
  if (project === null) {
    throw new CommandFailedError(
      options.projectDir === null
        ? 'No Noemata project found here. Run `noemata init` to create one.'
        : `No Noemata project found at ${options.projectDir}.`,
    );
  }
  return project;
}

/**
 * Opens the project's checkout workspace, including its frame store and
 * working directory. Throws {@link CommandFailedError} if no project is found.
 */
export async function openProjectWorkspace(
  options: ProjectLocation,
  run: { logger: Logger; resources: AsyncDisposableStack; signal: AbortSignal },
): Promise<FrameWorkspace> {
  const project = await findProject(options);
  return openCheckoutWorkspace(
    { dir: project.dir, signal: run.signal },
    {
      dialect: projectSQLDriver(project).viewDialect,
      resources: projectResourceChecks(project),
      credentials: createProjectCredentialClient(project, run.logger, run.resources),
      planner: checkoutCatalogPlanner(project, run.logger),
    },
  );
}
