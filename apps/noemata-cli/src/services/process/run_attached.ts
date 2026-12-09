import fsp from 'node:fs/promises';
import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import type { CollectSchemaOwner } from '@noemata/cwd/deployment/settings';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getProjectPaths, type ProjectPaths } from '../../project/project_paths.ts';
import {
  assertDeploymentReady,
  type DeploymentInitializationReport,
} from '../../project/deployment/report_initialization.ts';
import { buildServiceStart } from '../build_service_start.ts';
import { deploymentDependentService } from '../deployment_gate.ts';
import type { ServerBinding } from '../noemata/server_binding.ts';
import { announceUI } from '../noemata/server_url.ts';
import { logFile, pidFile, supervisorPidFile, type ServiceKind } from '../service_kind.ts';
import { isServiceUnsupportedError } from '../service_start.ts';
import { writeServiceOutput } from './service_output.ts';
import { Monitor } from './monitor.ts';
import { deletePidFile, writePidFile } from './pid_helpers.ts';
import { createReadyDetector, waitForReadyProbe, type ReadinessCheck } from './readiness.ts';
import {
  inStopStages,
  ownerShutdownWaitMs,
  ownerStopTimeoutMs,
  registerShutdown,
  stagedStopMs,
  workerStopTimeoutMs,
} from './shutdown_timing.ts';

const READINESS_TIMEOUT_MS = 60_000;

const SERVICE_COLORS: Record<ServiceKind, (s: string) => string> = {
  clickhouse: (s) => `\x1b[33m${s}\x1b[0m`,
  collector: (s) => `\x1b[36m${s}\x1b[0m`,
  noemata: (s) => `\x1b[32m${s}\x1b[0m`,
};

export interface RunServicesAttachedOptions {
  serviceOutput: 'terminal' | 'file';
  logger: Logger;
  /**
   * Development mode (`noemata compose up --dev`): serve the UI from source under
   * the file watcher (vs. the prebuilt bundle).
   */
  dev: boolean;
  /**
   * Managed services to start, already port-checked by the caller's
   * preflight (see `runServices`). The list is non-empty.
   */
  services: ServiceKind[];
  /**
   * Services this project already owns (a live worker PID), mapped to
   * that PID. Skipped — re-running `up` doesn't restart them — and only
   * reported as "already running".
   */
  alreadyRunning: Map<ServiceKind, number>;
  /** Open the UI in the browser once `noemata` is ready (`--open`). */
  open: boolean;
  /**
   * Where the UI server listens, resolved by the caller's preflight, or `null`
   * when this project manages none. What gets announced and opened.
   */
  server: ServerBinding | null;
  /**
   * Checks deployment readiness after the database starts. Initializes a
   * pending deployment only with operator consent. The services that
   * {@link deploymentDependentService} returns start only when this callback
   * reports `ready`. If this run starts none of them, the callback runs after
   * the other services start.
   */
  prepareDeployment: () => Promise<DeploymentInitializationReport>;
  /** The owner of the collector's tables, which determines whether a stopped collector waits for the deployment. */
  schemaOwner: CollectSchemaOwner;
}

export async function runServicesAttached(
  project: Project,
  options: RunServicesAttachedOptions,
): Promise<void> {
  const paths = getProjectPaths(project);
  const services = options.services;

  await fsp.mkdir(paths.runDir, { recursive: true });

  const monitors: StartedMonitor[] = [];

  // A single shutdown latch, armed before any service starts. SIGINT
  // (Ctrl-C) / SIGTERM (`noemata compose stop`) / SIGHUP (terminal closed) abort it,
  // which: (a) stops the startup loop, (b) cancels any in-flight readiness wait
  // so teardown isn't deferred for up to READINESS_TIMEOUT_MS, and (c) unblocks
  // the run-until-signal wait below. Teardown runs in `finally` on every path
  // — signal, throw, or normal completion.
  const shutdown = new AbortController();
  const onSignal = (): void => shutdown.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);

  // The signal path and the `finally` below share this, so a stop runs once
  // however it was reached, and both wait on the same completion. Each worker
  // leads its own process group, so the force-kill reaps its whole subtree.
  const workersStopMs = stagedStopMs(
    services.map((service) => ({
      service,
      stopTimeoutMs: workerStopTimeoutMs(service, project.config),
    })),
  );
  const stopEverything = registerShutdown(
    () => teardown(monitors),
    () => {
      for (const { monitor } of monitors) {
        monitor.forceKillSync();
      }
    },
    ownerShutdownWaitMs(workersStopMs),
  );

  try {
    for (const service of services) {
      if (shutdown.signal.aborted) {
        break;
      }
      const dependent = deploymentDependentService(service, {
        schemaOwner: options.schemaOwner,
        alreadyRunning: options.alreadyRunning.has(service),
      });
      if (dependent !== null) {
        assertDeploymentReady(await options.prepareDeployment(), dependent, 'noemata compose up');
      }
      await startService(
        service,
        project,
        paths,
        options,
        ownerStopTimeoutMs(workersStopMs),
        shutdown.signal,
        (started) => monitors.push(started),
      );
    }

    if (!shutdown.signal.aborted) {
      await options.prepareDeployment();
    }

    // Announce (and optionally open) the UI once it's serving — freshly ready
    // here, or already running from a prior `up`. Skipped if we're already
    // tearing down.
    const noemataUp =
      options.alreadyRunning.has('noemata') ||
      monitors.some((m) => m.service === 'noemata' && m.ready);
    if (noemataUp && !shutdown.signal.aborted) {
      await announceUI(
        { project, logger: options.logger, server: options.server, open: options.open },
        shutdown.signal,
      );
    }

    if (monitors.length === 0 || shutdown.signal.aborted) {
      return;
    }

    // Block until a shutdown signal arrives; the actual teardown of every
    // started monitor runs in `finally`, so it also covers an unexpected
    // throw above (e.g. a service build error after others have started).
    await waitForAbort(shutdown.signal);
  } finally {
    // Tear down with the handlers still attached, so a second Ctrl-C
    // while we're shutting down is absorbed (a no-op re-abort) rather
    // than hitting the default handler and force-quitting mid-teardown.
    await stopEverything();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    // Leave the `exit` backstop registered: by here teardown has stopped the
    // workers (so it no-ops), but it must still fire if a later exit path races
    // past this point.
  }
}

interface StartedMonitor {
  service: ServiceKind;
  monitor: Monitor;
  pidPath: string;
  supervisorPidPath: string;
  /** The service reached its readiness check (vs. started-but-not-ready). */
  ready: boolean;
}

/**
 * Builds and starts the monitor of one service, and waits until the service
 * reports ready. The monitor is passed to `track` right after it starts, so
 * the caller can tear it down also when readiness fails. A skipped service
 * (already running, unsupported, or with a declined install) is reported and
 * gets no monitor.
 */
async function startService(
  service: ServiceKind,
  project: Project,
  paths: ProjectPaths,
  options: RunServicesAttachedOptions,
  /** Stop budget written to each supervisor PID file for this process. */
  ownerStopMs: number,
  signal: AbortSignal,
  track: (started: StartedMonitor) => void,
): Promise<void> {
  const runningPid = options.alreadyRunning.get(service);
  if (runningPid !== undefined) {
    clack.log.info(`${service} already running (pid ${runningPid}).`);
    return;
  }

  let start;
  try {
    start = await buildServiceStart(service, project, paths, { dev: options.dev });
  } catch (err) {
    if (isServiceUnsupportedError(err)) {
      clack.log.warn(`${service}: ${err.message}`);
      return;
    }
    throw err;
  }

  const killTimeoutMs = workerStopTimeoutMs(service, project.config);
  const monitor = new Monitor({
    command: start.command,
    cwd: start.cwd,
    // `start.env` already carries the managed-worker marker (stamped in
    // buildServiceStart), inherited by the worker's whole subtree.
    env: { ...process.env, ...start.env },
    maxRestarts: start.maxRestarts ?? -1,
    sleep: [1000, 2000, 5000, 10000, 30000],
    killTimeoutMs,
    // Each worker leads its own process group so teardown (and a later
    // `noemata compose kill`) can reap its whole subtree — notably the vite and
    // server grandchildren under the `noemata` service's `pnpm dev`,
    // which `pnpm` does not forward signals to.
    detached: true,
  });

  await fsp.mkdir(paths.logDir, { recursive: true });
  const outputFile = options.serviceOutput === 'file' ? logFile(paths, service) : null;
  const prefix = outputFile === null ? `[${SERVICE_COLORS[service](service)}] ` : `[${service}] `;
  const emit = (stream: NodeJS.WriteStream, text: string): void => {
    writeServiceOutput(outputFile, stream, text);
  };
  const pidPath = pidFile(paths, service);
  const supervisorPidPath = supervisorPidFile(paths, service);

  // In attached mode this `up` process is the supervisor: it owns the
  // monitor and is what `noemata compose stop` (from another terminal) must
  // signal. All services share our PID; the per-service file lets
  // `down`/`status` discover them uniformly with the detached path.
  await writePidFile(supervisorPidPath, {
    service,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    stopTimeoutMs: ownerStopMs,
    detached: false,
  });

  const watchSentinel = start.readiness && 'sentinel' in start.readiness;

  let resolveSentinel: () => void = () => {};
  let rejectSentinel: (err: Error) => void = () => {};
  const sentinelPromise = new Promise<void>((resolve, reject) => {
    resolveSentinel = resolve;
    rejectSentinel = reject;
  });
  // Only the sentinel readiness path awaits this promise; probe-based
  // services don't. The 'crash' handler rejects it regardless, so attach a
  // no-op catch to keep a rejection from going unhandled when nobody is
  // awaiting (the sentinel path still observes it via awaitInlineReadiness).
  void sentinelPromise.catch(() => {});
  const detectReady = watchSentinel ? createReadyDetector() : null;

  monitor.on('spawn', (child) => {
    void writePidFile(pidPath, {
      service,
      pid: child.pid ?? -1,
      startedAt: new Date().toISOString(),
      stopTimeoutMs: killTimeoutMs,
      // Spawned detached above, so this PID is a process-group leader:
      // an orphan sweep can group-kill it to take its subtree along.
      groupLeader: true,
    }).catch(() => {});
  });
  monitor.on('stdout', (chunk: Buffer) => {
    emit(process.stdout, reformat(chunk, prefix));
    if (detectReady?.(chunk)) {
      resolveSentinel();
    }
  });
  monitor.on('stderr', (chunk: Buffer) => {
    emit(process.stderr, reformat(chunk, prefix));
  });
  monitor.on('warn', (err: Error) => {
    emit(process.stderr, `${prefix}${err.message}\n`);
  });
  monitor.on('crash', () => {
    clack.log.error(
      `${service} crashed too many times; will not restart${outputFile === null ? '' : `; see ${logFile(paths, service)}`}`,
    );
    void deletePidFile(pidPath).catch(() => {});
    rejectSentinel(new Error(`${service} crashed before reporting ready`));
  });

  monitor.start();
  const started: StartedMonitor = { service, monitor, pidPath, supervisorPidPath, ready: false };
  // TODO(cli-lifecycle-test-harness): untested. Reproducing it needs a real
  // `up` interrupted while one service is inside its readiness wait, with the
  // others already started — a live multi-process stack.
  //
  // Tracked the moment it is spawned, not on return: teardown reads the list
  // when the shutdown hook fires, and `exit-hook` claims SIGINT before this
  // function's own abort handling, so a service still inside its readiness wait
  // would otherwise be pushed *after* teardown had already read the list — left
  // running, with the synchronous backstop skipped because the stop "succeeded".
  track(started);

  const readinessError = await awaitInlineReadiness(
    service,
    start.readiness,
    sentinelPromise,
    signal,
  );
  if (signal.aborted) {
    // Shutting down before this service reported ready: it is already tracked,
    // so skip only the spurious success/failure log.
    return;
  }
  if (readinessError) {
    clack.log.error(
      `${service}: ${readinessError.message}${outputFile === null ? '' : `; see ${logFile(paths, service)}`}`,
    );
  } else {
    started.ready = true;
    clack.log.success(`Started ${service}${outputFile === null ? '' : `; logs at ${outputFile}`}`);
  }
}

/** Resolve when {@link signal} aborts (or immediately if already aborted). */
function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

/**
 * Stop every started monitor (each a detached group leader, so this
 * reaps its grandchildren too) and remove their PID files, stage by stage:
 * the server before the ClickHouse and collector its drain uses. Safe to call
 * with nothing started.
 */
async function teardown(monitors: StartedMonitor[]): Promise<void> {
  if (monitors.length === 0) {
    return;
  }
  process.stderr.write('\nShutting down…\n');
  for (const stage of inStopStages(monitors, ({ service }) => service)) {
    await Promise.all(
      stage.map(async ({ monitor, pidPath, supervisorPidPath }) => {
        await monitor.stop();
        await Promise.all([
          deletePidFile(pidPath).catch(() => {}),
          deletePidFile(supervisorPidPath).catch(() => {}),
        ]);
      }),
    );
  }
}

function reformat(chunk: Buffer, prefix: string): string {
  const text = chunk.toString('utf-8');
  if (text.length === 0) {
    return '';
  }
  const hasTrailingNewline = text.endsWith('\n');
  const body = hasTrailingNewline ? text.slice(0, -1) : text;
  const prefixed = body
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n');
  return hasTrailingNewline ? `${prefixed}\n` : prefixed;
}

/**
 * Block until {@link readiness} reports the service is up — or return
 * an `Error` if the wait fails (timeout, crash). Sentinel-based waits
 * race the inline sentinel promise against a timeout; probe-based
 * waits poll the probe directly. A {@link signal} abort short-circuits
 * either wait (and clears its timers); the caller checks `signal.aborted`
 * to distinguish "ready" from "shutting down".
 */
async function awaitInlineReadiness(
  service: ServiceKind,
  readiness: ReadinessCheck | undefined,
  sentinelPromise: Promise<void>,
  signal: AbortSignal,
): Promise<Error | null> {
  if (!readiness) {
    return null;
  }
  if ('sentinel' in readiness) {
    try {
      await withTimeout(sentinelPromise, READINESS_TIMEOUT_MS, service, signal);
      return null;
    } catch (err) {
      return err as Error;
    }
  }
  const ok = await waitForReadyProbe(readiness.probe, READINESS_TIMEOUT_MS, signal);
  if (!ok) {
    return new Error(`did not report ready within ${READINESS_TIMEOUT_MS}ms`);
  }
  return null;
}

/**
 * Resolve when {@link promise} settles, reject on timeout, or resolve
 * early (and quietly) when {@link signal} aborts — clearing the timer and
 * abort listener in every case so neither keeps the event loop alive.
 */
function withTimeout(
  promise: Promise<void>,
  ms: number,
  service: ServiceKind,
  signal: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`${service} did not report ready within ${ms}ms`));
    }, ms);
    const cleanup = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        cleanup();
        resolve();
      },
      (err: unknown) => {
        cleanup();
        reject(err as Error);
      },
    );
  });
}
