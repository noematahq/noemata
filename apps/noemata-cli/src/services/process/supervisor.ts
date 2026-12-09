import fsp from 'node:fs/promises';
import { createWriteStream, type WriteStream } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { gracefulExit } from 'exit-hook';
import { resolveProject } from '../../project/resolve_project.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { buildServiceStart } from '../build_service_start.ts';
import { loadProjectEnv } from '../project_env.ts';
import {
  type ServiceKind,
  logFile as logFilePath,
  pidFile as pidFilePath,
  supervisorPidFile as supervisorPidFilePath,
} from '../service_kind.ts';
import { Monitor } from './monitor.ts';
import {
  ownerShutdownWaitMs,
  ownerStopTimeoutMs,
  registerShutdown,
  workerStopTimeoutMs,
} from './shutdown_timing.ts';
import { deletePidFile, writePidFile } from './pid_helpers.ts';
import {
  createReadyDetector,
  deleteReadyFile,
  readyFile as readyFilePath,
  writeReadyFile,
} from './readiness.ts';

interface RunSupervisorOptions {
  service: ServiceKind;
  projectDir: string;
  /** Rebuild the service in dev launch mode (see {@link buildServiceStart}). */
  dev: boolean;
}

/**
 * Detached supervisor entrypoint invoked by
 * `noemata __supervise <service> --project <dir>`. Owns the service
 * binary via {@link Monitor}, tracks PID via `pid_helpers`; exits on
 * SIGTERM / SIGINT.
 */
export async function runSupervisor(options: RunSupervisorOptions): Promise<void> {
  const project = await resolveProject({
    cwd: options.projectDir,
    interactive: false,
    projectDir: options.projectDir,
  });
  const paths = getProjectPaths(project);

  await Promise.all([
    fsp.mkdir(paths.runDir, { recursive: true }),
    fsp.mkdir(paths.logDir, { recursive: true }),
    loadProjectEnv(paths),
  ]);

  // Detached: the parent `up` normally auto-installs any managed binary
  // before forking us, so this is a cache hit; if the binary is somehow
  // missing it is re-provisioned unattended here.
  const killTimeoutMs = workerStopTimeoutMs(options.service, project.config);
  const start = await buildServiceStart(options.service, project, paths, {
    dev: options.dev,
  });

  const logFile = logFilePath(paths, options.service);
  const pidPath = pidFilePath(paths, options.service);
  const supervisorPidPath = supervisorPidFilePath(paths, options.service);
  const readyPath = readyFilePath(paths, options.service);

  // Record our own PID first thing: this is the process `noemata compose stop`
  // signals to stop the whole supervised tree. SIGTERM here runs the
  // shutdown handler below, which tears the worker down and removes
  // both PID files.
  await writePidFile(supervisorPidPath, {
    service: options.service,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    stopTimeoutMs: ownerStopTimeoutMs(killTimeoutMs),
    detached: true,
  });

  // The .ready marker is owned by this supervisor instance — drop any
  // stale file from a previous run before we start watching for the
  // sentinel.
  await deleteReadyFile(readyPath).catch(() => {});

  const logStream = createWriteStream(logFile, { flags: 'a' });
  await once(logStream, 'open');

  // Probe-based readiness needs no stdio handling here — the parent
  // polls the probe directly. We only scan stdout when the service
  // signals readiness via the sentinel.
  const watchSentinel = start.readiness && 'sentinel' in start.readiness;

  // Pipe stdio so we can tee to the log file and (when applicable)
  // scan stdout for the readiness sentinel. The Monitor emits
  // `stdout` / `stderr` events for every chunk when stdio is piped.
  const monitor = new Monitor({
    command: start.command,
    cwd: start.cwd,
    // `start.env` carries the managed-worker marker (stamped in
    // buildServiceStart) so `noemata compose kill` can rediscover this worker.
    env: { ...process.env, ...start.env },
    maxRestarts: start.maxRestarts ?? -1,
    sleep: [1000, 2000, 5000, 10000, 30000],
    killTimeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Each worker leads its own process group, exactly as in attached mode, so
    // `monitor.stop()` SIGTERMs the whole subtree. Sharing this supervisor's
    // group instead would signal only the direct child, and `pnpm dev` does not
    // forward signals — its vite grandchild would survive holding the port.
    detached: true,
  });

  const detectReady = watchSentinel ? createReadyDetector() : null;

  monitor.on('stdout', (chunk: Buffer) => {
    logStream.write(chunk);
    if (detectReady?.(chunk)) {
      void writeReadyFile(readyPath).catch(() => {});
    }
  });
  monitor.on('stderr', (chunk: Buffer) => {
    logStream.write(chunk);
  });

  // Shared with the crash path below, so a stop runs once however it was
  // reached. The force-kill signals the *worker's* group: it leads its own (see
  // `detached` above), so killing ours would no longer reach it. SIGKILL is
  // uncatchable, so it cannot help if *we* are SIGKILLed — only `down`/`kill`
  // group-reaping covers that.
  const stopSupervisedService = registerShutdown(
    async () => {
      logStream.write('[supervisor] stopping\n');
      await monitor.stop();
      await Promise.all([
        deletePidFile(pidPath).catch(() => {}),
        deletePidFile(supervisorPidPath).catch(() => {}),
        deleteReadyFile(readyPath).catch(() => {}),
      ]);
      await new Promise<void>((resolve) => logStream.end(resolve));
    },
    () => monitor.forceKillSync(),
    ownerShutdownWaitMs(killTimeoutMs),
  );

  monitor.on('spawn', (child: ChildProcess) => {
    void writePidFile(pidPath, {
      service: options.service,
      pid: child.pid ?? -1,
      startedAt: new Date().toISOString(),
      stopTimeoutMs: killTimeoutMs,
      // Spawned detached above, so this PID leads its own group: an orphan
      // sweep (`down`, `kill`) can group-kill it and take its grandchildren.
      groupLeader: true,
    }).catch(() => {});
  });

  monitor.on('warn', (err: Error) => {
    logStream.write(`[supervisor] warn: ${String(err)}\n`);
  });

  monitor.on('crash', () => {
    logStream.write('[supervisor] child crashed too many times; exiting\n');
    // `.catch` is load-bearing: an unhandled rejection here would skip the
    // exit entirely, leaving a detached supervisor alive with no worker and its
    // PID files still on disk.
    void stopSupervisedService()
      .catch(() => {})
      .finally(() => gracefulExit(1));
  });

  monitor.start();
}

function once(stream: WriteStream, event: 'open'): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once(event, () => resolve());
    stream.once('error', reject);
  });
}
