import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getProjectPaths, type ProjectPaths } from '../project/project_paths.ts';
import { resolveServerBinding } from '../services/noemata/server_binding.ts';
import { getLocalServerUrl } from '../services/noemata/server_url.ts';
import { isDevLaunchAvailable } from '../services/noemata/start.ts';
import { readProjectEnv } from '../services/project_env.ts';
import { readServiceStates, type ServiceState } from './service_states.ts';

/** One project in the output of `noemata compose status --json`. */
export interface ProjectStatus {
  name: string;
  /** Absolute project directory. */
  dir: string;
  /** URL of the running Noemata UI, or `null` when the server is not running. */
  server_url: string | null;
  /** Directory holding the managed services' PID files. */
  run_dir: string;
  /** Directory holding the managed services' log files. */
  log_dir: string;
  services: ServiceState[];
}

/** Read the status of {@link project}. */
export async function readProjectStatus(project: Project, logger: Logger): Promise<ProjectStatus> {
  const paths = getProjectPaths(project);
  const services = await readServiceStates(project, paths);
  const serverRunning = services.some(
    (service) => service.service === 'noemata' && service.state === 'running',
  );
  return {
    name: project.name,
    dir: project.dir,
    server_url: serverRunning ? await readServerUrl(project, paths, logger) : null,
    run_dir: paths.runDir,
    log_dir: paths.logDir,
    services,
  };
}

/**
 * The URL of the managed UI, resolved for the launch mode that `compose up`
 * picks without `--dev` or `--prod`. A published install has only the
 * production mode.
 */
async function readServerUrl(
  project: Project,
  paths: ProjectPaths,
  logger: Logger,
): Promise<string | null> {
  const binding = await resolveServerBinding({
    project,
    paths,
    dev: isDevLaunchAvailable(),
    env: await readProjectEnv(paths),
    logger,
  });
  return binding === null ? null : getLocalServerUrl(binding);
}
