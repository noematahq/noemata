import { readFileSync, unlinkSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ProjectPaths } from '../project/project_paths.ts';
import { readStatus, writePidFile, type PidData } from '../services/process/pid_helpers.ts';

/**
 * PID files for the `noemata` service. Built here rather than via
 * `service_kind.ts`'s helpers, which reach `fs_config.ts` and so would pull
 * `@noemata/tinyschema` and `@cfworker/json-schema` into a process that lives
 * for the whole deployment, to join two path segments.
 */
function serverPidFiles(paths: ProjectPaths): { supervisor: string; worker: string } {
  return {
    supervisor: path.join(paths.runDir, 'noemata.supervisor.pid'),
    worker: path.join(paths.runDir, 'noemata.pid'),
  };
}

/** Thrown when another live process already owns this project's server. */
export class ServerAlreadyRunningError extends Error {
  readonly pid: number;

  constructor(pid: number) {
    super(
      `The Noemata server is already running for this project (pid ${pid}). ` +
        'Stop it with `noemata compose stop` first, or run this in a project that is not already serving.',
    );
    this.name = 'ServerAlreadyRunningError';
    this.pid = pid;
  }

  static is(error: unknown): error is ServerAlreadyRunningError {
    return error instanceof ServerAlreadyRunningError;
  }
}

/**
 * Claim the `noemata` service's PID files for this process, so `noemata compose stop` /
 * `status` / `kill` discover an in-process server exactly as they do a
 * supervised one.
 *
 * Both files name the same PID: with no supervisor there is no distinction
 * between the lifecycle owner and the worker holding the port. `detached: false`
 * marks it as sharing its parent's process group (a terminal, systemd, or PID 1
 * in a container), so `down` signals the PID rather than group-killing it —
 * group-killing here would take the user's own shell down with it.
 *
 * Refuses to take the files off a live owner. `up` gets that protection from
 * `preflightServicePorts`, which `server` deliberately skips; without the check
 * here, starting `server` against a project `up` is already serving would
 * overwrite both files, fail to bind, and then delete them on the way out —
 * leaving the original server running and invisible to every CLI command.
 *
 * Cleanup runs on `exit` rather than through an `exit-hook` hook on purpose. The
 * published CLI and server are separate bundles with separate `exit-hook`
 * copies; registering a hook here would install a second set of SIGINT/SIGTERM
 * listeners, and whichever copy finished first would `process.exit` out from
 * under the other — cutting off the server's own graceful close and telemetry
 * flush. A plain `exit` listener only observes, so the server's shutdown stays
 * in sole charge of when the process ends, and we clean up on the way out.
 *
 * That does mean cleanup rides on the server having installed those handlers: a
 * SIGKILL, or a crash before the bundle loads, leaves the files behind. Which is
 * survivable rather than a hole — every reader (`status`, `down`, `kill`) checks
 * whether the recorded PID is still alive, and treats a dead one as stale.
 *
 * @throws {ServerAlreadyRunningError} when a live process already holds them.
 */
export async function registerServerPidFiles(
  paths: ProjectPaths,
  stopTimeoutMs: number,
): Promise<void> {
  const { supervisor, worker } = serverPidFiles(paths);

  const existing = await readStatus(supervisor);
  if (existing.running && existing.data && existing.data.pid !== process.pid) {
    throw new ServerAlreadyRunningError(existing.data.pid);
  }

  const startedAt = new Date().toISOString();
  const data: PidData = { service: 'noemata', pid: process.pid, startedAt, stopTimeoutMs };

  await fsp.mkdir(paths.runDir, { recursive: true });
  await Promise.all([
    writePidFile(supervisor, { ...data, detached: false }),
    writePidFile(worker, data),
  ]);

  process.on('exit', () => {
    for (const file of [supervisor, worker]) {
      // Compare-and-delete: a `noemata server` that lost a race, or a restart
      // that reclaimed the files while we were shutting down, must not have its
      // records removed by our exit.
      try {
        if ((JSON.parse(readFileSync(file, 'utf-8')) as PidData).pid === process.pid) {
          unlinkSync(file);
        }
      } catch {
        // Already gone (a concurrent `noemata compose stop`), unreadable, or the run
        // directory was removed under us. Nothing left to clean up, and an exit
        // listener must not throw.
      }
    }
  });
}
