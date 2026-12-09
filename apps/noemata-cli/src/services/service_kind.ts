import path from 'node:path';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../project/project_paths.ts';

export const SERVICE_KINDS = ['clickhouse', 'collector', 'noemata'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/** How a service is named to the user — the bare kind is a config key, not a name. */
export const SERVICE_LABELS: Record<ServiceKind, string> = {
  clickhouse: 'ClickHouse',
  collector: 'OTel collector',
  noemata: 'Noemata server',
};

/**
 * Which services should `noemata compose up` manage for this project?
 *
 * Services in `external` mode are skipped — we don't supervise something we
 * didn't start. Services missing from the project config are also skipped.
 */
export function getManagedServices(project: Project): ServiceKind[] {
  const out: ServiceKind[] = [];

  if (project.config.db) {
    const variant = fromExternalVariant(project.config.db.clickhouse);
    if (variant.type !== 'external') {
      out.push('clickhouse');
    }
  }

  if (project.config.collect?.collector) {
    const variant = fromExternalVariant(project.config.collect.collector);
    if (variant.type !== 'external') {
      out.push('collector');
    }
  }

  if (project.config.app) {
    const variant = fromExternalVariant(project.config.app);
    if (variant.type !== 'external') {
      out.push('noemata');
    }
  }

  return out;
}

export function pidFile(paths: ProjectPaths, kind: ServiceKind): string {
  return path.join(paths.runDir, `${kind}.pid`);
}

/**
 * PID file for the *supervisor* that owns {@link kind} — the detached
 * respawn loop in `--detach` mode, or the attached `up` process
 * otherwise. This is the process `noemata compose stop` must signal: killing the
 * worker alone only triggers a respawn. The worker's own {@link pidFile}
 * stays for diagnostics (it records who currently holds the port).
 */
export function supervisorPidFile(paths: ProjectPaths, kind: ServiceKind): string {
  return path.join(paths.runDir, `${kind}.supervisor.pid`);
}

export function logFile(paths: ProjectPaths, kind: ServiceKind): string {
  return path.join(paths.logDir, `${kind}.log`);
}
