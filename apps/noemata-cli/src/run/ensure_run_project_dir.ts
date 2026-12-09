import path from 'node:path';
import { NOEMATA_PROJECT_DIR_ENV } from '@noemata/app-config/config_files.ts';
import { getProjectsConfig } from '../project/project_files.ts';
import { readProjectArg } from '../project/read_project_arg.ts';
import { findExistingProject } from '../project/resolve_project.ts';

/**
 * Point `NOEMATA_PROJECT_DIR` at the project `noemata run` targets, so
 * `getNoemataConfigSources()` layers that project's `config/server/server.yml`
 * over the global config. That file carries `telemetry.collector.hosts`, which
 * is what makes the run's spans and log records reach the collector — without
 * it the CLI configures no exporter and the run id is stamped on telemetry that
 * never leaves the process.
 *
 * A no-op if the variable is already set, so a caller can pin it.
 *
 * Must run before the `run` harness, which reads the variable when it loads
 * telemetry config — hence the up-front argv scan rather than a parsed option,
 * mirroring `ensureWorktreeProjectDir`.
 */
export async function ensureRunProjectDir(argv: string[]): Promise<void> {
  if (process.env[NOEMATA_PROJECT_DIR_ENV]) {
    return;
  }
  const explicit = readProjectArg(argv);
  const startDir = explicit ? path.resolve(process.cwd(), explicit) : process.cwd();

  // Resolves through the same rule the command itself uses, so the telemetry
  // config always belongs to the project being rendered. Failing to find one is
  // not this function's problem to report — the command surfaces it properly.
  const project = await findExistingProject(
    startDir,
    await getProjectsConfig(startDir),
    explicit !== null,
  ).catch(() => null);
  if (project) {
    process.env[NOEMATA_PROJECT_DIR_ENV] = project.dir;
  }
}
