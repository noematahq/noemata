import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import {
  deletePidFile,
  isAlive,
  readStatus,
  stopByGroup,
  stopByPid,
  type PidData,
  type ServiceStatus,
} from './pid_helpers.ts';
import { firstToStop, inStopStages } from './shutdown_timing.ts';

const SUPERVISOR_SUFFIX = '.supervisor.pid';

interface FileStatus {
  file: string;
  status: ServiceStatus;
}

/** Read the {@link ServiceStatus} for each PID file, in parallel. */
async function readFileStatuses(files: string[]): Promise<FileStatus[]> {
  return Promise.all(files.map(async (file) => ({ file, status: await readStatus(file) })));
}

/** Report the outcome of a stop attempt, consistently for `down` and `kill`. */
export function logStopResult(label: string, graceful: boolean): void {
  if (graceful) {
    clack.log.success(`${label}: stopped.`);
  } else {
    clack.log.warn(`${label}: did not exit gracefully; SIGKILLed.`);
  }
}

export interface RunningService {
  /** Service name from the PID filename, e.g. `clickhouse`. */
  name: string;
  pidFile: string;
  pid: number;
  startedAt?: string;
}

interface PidFiles {
  /** `<service>.supervisor.pid` — the lifecycle owners to signal. */
  supervisors: string[];
  /** `<service>.pid` — the workers (port holders), for diagnostics. */
  workers: string[];
}

/**
 * Split the `.data/run/` directory into supervisor and worker PID
 * files. Returns empty lists when the directory doesn't exist yet.
 */
async function listPidFiles(runDir: string): Promise<PidFiles> {
  let entries: string[];
  try {
    entries = await fsp.readdir(runDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { supervisors: [], workers: [] };
    }
    throw err;
  }

  const supervisors: string[] = [];
  const workers: string[] = [];
  for (const entry of entries) {
    if (entry.endsWith(SUPERVISOR_SUFFIX)) {
      supervisors.push(path.join(runDir, entry));
    } else if (entry.endsWith('.pid')) {
      workers.push(path.join(runDir, entry));
    }
  }
  return { supervisors, workers };
}

/**
 * Enumerate every running *worker* (the processes that actually hold
 * the ports) in the project's `.data/run/` directory. This
 * intentionally ignores `getManagedServices(project)` — services
 * started under a previous config still need to be discoverable so the
 * user can stop them after editing `noemata.json`.
 */
export async function listRunningServices(project: Project): Promise<RunningService[]> {
  const paths = getProjectPaths(project);
  const { workers } = await listPidFiles(paths.runDir);
  const statuses = await readFileStatuses(workers);

  return statuses
    .filter((s) => s.status.running && s.status.data)
    .map(({ file, status }) => ({
      name: path.basename(file, '.pid'),
      pidFile: file,
      pid: status.data!.pid,
      startedAt: status.data!.startedAt,
    }));
}

/**
 * Stop every service for the project. Supervisors are signalled first:
 * SIGTERM-ing a supervisor makes it tear its worker down gracefully and
 * remove both PID files, so killing the worker directly (which would
 * only trigger a respawn) is never needed. Detached supervisors that
 * ignore SIGTERM are escalated to a process-group SIGKILL. Any worker
 * left without a live supervisor (a true orphan) is then stopped on its
 * own. Logs per-service progress via clack.
 */
export async function stopAllForProject(project: Project): Promise<void> {
  const paths = getProjectPaths(project);
  const { supervisors, workers } = await listPidFiles(paths.runDir);

  if (supervisors.length === 0 && workers.length === 0) {
    clack.log.info('No services running.');
    return;
  }

  await stopSupervisors(supervisors);
  await stopOrphanWorkers(workers);
}

/**
 * SIGTERM each live supervisor (deduplicated by PID, since the attached
 * `up` process backs every service it owns), escalating detached ones
 * to a group SIGKILL. Supervisors stop stage by stage: the server's before
 * those of the ClickHouse and collector its drain uses; an attached `up`
 * stops in the stage of its first service and orders its own services.
 * Removes all supervisor PID files afterwards —
 * gracefully-exited supervisors already deleted their own; this clears
 * the force-killed and stale ones.
 */
async function stopSupervisors(files: string[]): Promise<void> {
  const records = await readFileStatuses(files);

  const byPid = new Map<number, { detached: boolean; names: string[]; stopTimeoutMs: number }>();
  for (const { file, status } of records) {
    if (!status.running || !status.data) {
      continue;
    }
    const data: PidData = status.data;
    // An attached `up` writes one supervisor file per service, all with its own budget.
    const entry = byPid.get(data.pid) ?? {
      detached: data.detached === true,
      names: [],
      stopTimeoutMs: data.stopTimeoutMs,
    };
    entry.names.push(path.basename(file, SUPERVISOR_SUFFIX));
    byPid.set(data.pid, entry);
  }

  for (const stage of inStopStages([...byPid], ([, { names }]) => firstToStop(names))) {
    await Promise.all(
      stage.map(async ([pid, { detached, names, stopTimeoutMs }]) => {
        const label = names.sort().join(', ');
        clack.log.info(`Stopping ${label} (supervisor pid ${pid})…`);
        const { graceful } = await stopByPid(pid, {
          groupKill: detached,
          gracefulMs: stopTimeoutMs,
        });
        logStopResult(label, graceful);
      }),
    );
  }

  await Promise.all(files.map((file) => deletePidFile(file).catch(() => {})));
}

/**
 * Handle worker PID files left behind once supervisors are gone: a
 * still-alive worker is an orphan whose supervisor died without cleaning
 * up. Workers spawned as their own process-group leader (`groupLeader`,
 * the attached-mode path) are group-killed so their grandchildren (e.g.
 * `pnpm dev` → vite) die with them; the rest are stopped by PID, since
 * they share a group with whatever spawned them. Dead-but-present files
 * are stale and simply removed.
 */
async function stopOrphanWorkers(files: string[]): Promise<void> {
  const records = await readFileStatuses(files);

  await Promise.all(
    records.map(async ({ file, status }) => {
      const name = path.basename(file, '.pid');
      const data = status.data;
      if (!data) {
        return;
      }
      const groupLeader = data.groupLeader === true;
      // A group-leader worker can outlive its recorded leader PID: the
      // leader (e.g. `pnpm`) may exit while its grandchildren (vite) keep
      // running in the group. Judge liveness by the group in that case, so
      // the stragglers still get reaped rather than written off as stale.
      const alive = status.running || (groupLeader && isAlive(-data.pid));
      if (!alive) {
        await deletePidFile(file).catch(() => {});
        return;
      }
      clack.log.info(`Stopping orphan ${name} (pid ${data.pid})…`);
      // A group-leader worker is reaped as a group so its grandchildren go
      // too; others share a parent's group and are stopped by PID. Either way
      // it gets a worker's budget — its supervisor is already gone, so there is
      // no owner chain under it to wait on.
      const stopOptions = { gracefulMs: data.stopTimeoutMs };
      const { graceful } = groupLeader
        ? await stopByGroup(data.pid, stopOptions)
        : await stopByPid(data.pid, stopOptions);
      await deletePidFile(file).catch(() => {});
      logStopResult(name, graceful);
    }),
  );
}
