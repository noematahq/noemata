import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../project/project_paths.ts';
import { buildClickHouseStart } from './clickhouse/start.ts';
import { buildCollectorStart } from './collector/start.ts';
import { buildNoemataStart } from './noemata/start.ts';
import { managedWorkerEnv } from './process/managed_env.ts';
import { workerStopTimeoutMs } from './process/shutdown_timing.ts';
import type { ServiceKind } from './service_kind.ts';
import type { ServiceStart } from './service_start.ts';

/**
 * Options for building a service's start descriptor. The `dev` switch selects
 * the Noemata UI's source-vs-prebuilt launch mode (ignored by the other
 * services); managed binaries auto-install when missing, so there is no
 * install-prompt option to thread.
 */
export interface BuildServiceOptions {
  dev: boolean;
}

export async function buildServiceStart(
  kind: ServiceKind,
  project: Project,
  paths: ProjectPaths,
  opts: BuildServiceOptions,
): Promise<ServiceStart> {
  const start = await dispatchServiceStart(kind, project, paths, opts);
  // Stamp the managed-worker marker on every built service's env in one
  // place, so no spawn site can forget it: it's what `noemata compose kill` uses
  // to rediscover an orphaned worker tree (and is inherited by the
  // grandchildren a worker spawns).
  const stopTimeoutMs = workerStopTimeoutMs(kind, project.config);
  return { ...start, env: { ...start.env, ...managedWorkerEnv(project.dir, kind, stopTimeoutMs) } };
}

function dispatchServiceStart(
  kind: ServiceKind,
  project: Project,
  paths: ProjectPaths,
  opts: BuildServiceOptions,
): ServiceStart | Promise<ServiceStart> {
  switch (kind) {
    case 'clickhouse':
      return buildClickHouseStart(project, paths);
    case 'collector':
      return buildCollectorStart(project, paths);
    case 'noemata':
      // `up` keeps the server's output: attached re-emits it, supervised tees it
      // to a log file.
      return buildNoemataStart(project, paths, { dev: opts.dev, logs: 'read' });
  }
}
