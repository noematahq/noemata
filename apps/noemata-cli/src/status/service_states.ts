import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../project/project_paths.ts';
import { readStatus, type ServiceStatus } from '../services/process/pid_helpers.ts';
import {
  SERVICE_KINDS,
  getManagedServices,
  pidFile,
  supervisorPidFile,
  type ServiceKind,
} from '../services/service_kind.ts';

/** A process recorded in a PID file. */
export interface RecordedProcess {
  pid: number;
  started_at: string;
}

/** The state of one service, read from its worker and supervisor PID files. */
export type ServiceState =
  /** `running`: the worker process is alive. `stale`: the worker PID file names a process that is no longer alive. */
  | {
      service: ServiceKind;
      state: 'running' | 'stale';
      worker: RecordedProcess;
      supervisor: RecordedProcess | null;
    }
  /** The supervisor is alive and has not started a worker yet. */
  | { service: ServiceKind; state: 'starting'; supervisor: RecordedProcess }
  /** Noemata manages the service, and no process is recorded. */
  | { service: ServiceKind; state: 'stopped' }
  /** The service is external or not configured, and no process is recorded. */
  | { service: ServiceKind; state: 'unmanaged' };

/** The state of every service kind, in {@link SERVICE_KINDS} order. */
export async function readServiceStates(
  project: Project,
  paths: ProjectPaths,
): Promise<ServiceState[]> {
  const managed = new Set(getManagedServices(project));
  return Promise.all(
    SERVICE_KINDS.map(async (service) => {
      const [worker, supervisor] = await Promise.all([
        readStatus(pidFile(paths, service)),
        readStatus(supervisorPidFile(paths, service)),
      ]);
      return toServiceState(service, managed.has(service), worker, supervisor);
    }),
  );
}

/** Derive a {@link ServiceState} from the worker and supervisor PID file statuses. */
export function toServiceState(
  service: ServiceKind,
  managed: boolean,
  worker: ServiceStatus,
  supervisor: ServiceStatus,
): ServiceState {
  const liveSupervisor = supervisor.running && supervisor.data ? recorded(supervisor.data) : null;
  if (worker.data) {
    return {
      service,
      state: worker.running ? 'running' : 'stale',
      worker: recorded(worker.data),
      supervisor: liveSupervisor,
    };
  }
  if (liveSupervisor) {
    return { service, state: 'starting', supervisor: liveSupervisor };
  }
  return managed ? { service, state: 'stopped' } : { service, state: 'unmanaged' };
}

function recorded(data: { pid: number; startedAt: string }): RecordedProcess {
  return { pid: data.pid, started_at: data.startedAt };
}
