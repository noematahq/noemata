import once from 'lodash-es/once.js';
import {
  SHUTDOWN_EXIT_HEADROOM_MS,
  shutdownGracePeriodMs,
  type ShutdownConfig,
} from '@noemata/app-config/config/app/shutdown_config.ts';
import { onShutdown } from '@noemata/telemetry/server/on_shutdown.ts';
import type { ServiceKind } from '../service_kind.ts';

/**
 * The one place the shutdown budgets are set, because they are only correct
 * relative to each other: each layer has to outlast the one it is waiting on,
 * or it force-exits (or escalates to SIGKILL) part-way through a stop that was
 * about to succeed.
 *
 * The chain, innermost first:
 *
 * 1. A worker gets {@link workerStopTimeoutMs} between SIGTERM and SIGKILL. The
 *    server's budget follows its `shutdown.grace_period`; every other worker
 *    gets {@link WORKER_KILL_TIMEOUT_MS}.
 * 2. Its owner — an attached `up`, or a detached supervisor — stops its
 *    workers stage by stage ({@link inStopStages}): the server before the
 *    ClickHouse and collector it uses. It then clears PID files, so it needs
 *    {@link ownerShutdownWaitMs} of the workers' {@link stagedStopMs}, which is
 *    also what `exit-hook` is told to wait before force-exiting.
 * 3. `noemata compose stop` signals the owner and waits {@link ownerStopTimeoutMs}
 *    for it to exit. This budget must exceed step 2 so `down` does not SIGKILL
 *    an owner while it is stopping its services.
 *
 * Owners record the budgets in their PID files and in the worker env marker,
 * so a later `stop` or `kill` waits as long as the running process needs.
 * `compose kill` and worktree removal find owners in the process table and
 * compute each owner's budget from its workers' markers.
 * {@link registerShutdown} is here for the same reason: the budget and the
 * mechanism that spends it are one decision.
 */

/**
 * SIGTERM-to-SIGKILL budget for a supervised non-server worker or a worker
 * whose configured budget was not recorded.
 */
export const WORKER_KILL_TIMEOUT_MS = 30_000;

/** Headroom for PID-file removal and log flushing after the workers are down. */
const CLEANUP_HEADROOM_MS = 5_000;

/**
 * SIGTERM→SIGKILL escalation for the server: its grace period, the time it
 * takes after that to exit, and cleanup headroom. At least
 * {@link WORKER_KILL_TIMEOUT_MS}.
 */
export function serverStopTimeoutMs(project: { shutdown?: ShutdownConfig }): number {
  return Math.max(
    WORKER_KILL_TIMEOUT_MS,
    shutdownGracePeriodMs(project.shutdown ?? {}) + SHUTDOWN_EXIT_HEADROOM_MS + CLEANUP_HEADROOM_MS,
  );
}

/** SIGTERM→SIGKILL escalation for the worker of `service` in a project with `project` config. */
export function workerStopTimeoutMs(
  service: ServiceKind,
  project: { shutdown?: ShutdownConfig },
): number {
  return service === 'noemata' ? serverStopTimeoutMs(project) : WORKER_KILL_TIMEOUT_MS;
}

/**
 * How long `exit-hook` waits for an owner's stop before force-exiting, on both
 * the attached `up` and the detached supervisor, given the {@link stagedStopMs}
 * of its workers.
 */
export function ownerShutdownWaitMs(workerTimeoutMs: number): number {
  return workerTimeoutMs + CLEANUP_HEADROOM_MS;
}

/**
 * How long `noemata compose stop` waits for a signalled owner before sending
 * SIGKILL. This exceeds {@link ownerShutdownWaitMs} so the owner can finish
 * stopping its workers and clearing PID files.
 */
export function ownerStopTimeoutMs(workerTimeoutMs: number): number {
  return ownerShutdownWaitMs(workerTimeoutMs) + CLEANUP_HEADROOM_MS;
}

/** {@link ownerStopTimeoutMs} for an owner whose budget was not recorded. */
export const OWNER_STOP_TIMEOUT_MS = ownerStopTimeoutMs(WORKER_KILL_TIMEOUT_MS);

/**
 * The order in which an owner stops its services, one stage after another:
 * the server first, so its drain can still reach the ClickHouse and collector
 * it uses, then those two together.
 */
const SERVICE_STOP_STAGES: readonly (readonly ServiceKind[])[] = [
  ['noemata'],
  ['clickhouse', 'collector'],
];

/**
 * `items` grouped by the stop stage of their service, in stop order, without
 * empty stages. An item whose service is `null` stops in the last stage.
 */
export function inStopStages<T>(
  items: readonly T[],
  serviceOf: (item: T) => ServiceKind | null,
): T[][] {
  const stages = SERVICE_STOP_STAGES.map((): T[] => []);
  for (const item of items) {
    const service = serviceOf(item);
    const index = SERVICE_STOP_STAGES.findIndex(
      (stage) => service !== null && stage.includes(service),
    );
    stages[index === -1 ? stages.length - 1 : index]!.push(item);
  }
  return stages.filter((stage) => stage.length > 0);
}

/**
 * The first service of `services` in stop order, or `null` when none is a
 * known service. An owner of several services stops in the stage of this one.
 */
export function firstToStop(services: readonly string[]): ServiceKind | null {
  return SERVICE_STOP_STAGES.flat().find((service) => services.includes(service)) ?? null;
}

/**
 * How long an owner takes to stop `workers` stage by stage: the sum of the
 * slowest worker's budget in each stage. The owner's
 * {@link ownerShutdownWaitMs} and {@link ownerStopTimeoutMs} take this value.
 */
export function stagedStopMs(
  workers: ReadonlyArray<{ service: ServiceKind | null; stopTimeoutMs: number }>,
): number {
  return inStopStages(workers, ({ service }) => service).reduce(
    (sum, stage) => sum + Math.max(...stage.map(({ stopTimeoutMs }) => stopTimeoutMs)),
    0,
  );
}

/**
 * Install the shutdown path for a process that owns running services: the
 * signal-driven stop, and the synchronous backstop for an exit that outruns it.
 * `waitMs` is the owner's {@link ownerShutdownWaitMs}. Returns the memoised
 * stop, for the caller's own `finally`.
 *
 * `exit-hook` claims SIGINT/SIGTERM as soon as anything registers a hook — the
 * `run` harness does, for the telemetry flush — and exits once its hooks settle.
 * A plain `process.on('SIGTERM')` handler is therefore never awaited: it starts
 * a stop the process does not stay alive for. {@link stop} is registered as one
 * of exit-hook's own hooks, which is what makes it waited on.
 *
 * {@link forceKill} covers the exits that reach neither — an uncaught throw, an
 * explicit `process.exit` — where only synchronous work runs and the services
 * would otherwise outlive us. It is gated on the stop having *completed*, not
 * having *started*: the signal path sets "started" before it awaits anything, so
 * gating on that disables the backstop in precisely the case it exists for.
 * Owning both halves here is what keeps the two from being paired wrongly.
 */
export function registerShutdown(
  stop: () => Promise<void>,
  forceKill: () => void,
  waitMs: number,
): () => Promise<void> {
  let stopped = false;
  const stopOnce = once(async () => {
    try {
      await stop();
      stopped = true;
    } catch (error) {
      // TODO(cli-lifecycle-test-harness): untested. Needs a teardown made to
      // reject (a closed stdout pipe, a failing watcher stop) and an assertion
      // that exit-hook still exits inside its window.
      //
      // Swallowed deliberately, because neither caller can act on it. `once`
      // memoises the promise, so a rejection would be replayed to every later
      // caller — including exit-hook, which awaits its hooks in one
      // `Promise.all` with no catch and would then skip its own timer cleanup
      // and hang the exit; and the owner's `finally`, where it would replace
      // whatever error was already unwinding. Reported here, with `stopped`
      // left false so the synchronous backstop still reaps the services.
      process.stderr.write(`Shutdown failed: ${String(error)}\n`);
    }
  });

  onShutdown(stopOnce, { wait: waitMs });
  process.on('exit', () => {
    if (!stopped) {
      forceKill();
    }
  });

  return stopOnce;
}
