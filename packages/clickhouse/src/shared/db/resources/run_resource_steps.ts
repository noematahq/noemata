import { isAbortError, sleep } from '@noemata/std/abort.ts';
import {
  summarizeStep,
  type ResourceBackfill,
  type ResourceCutover,
  type ResourceStep,
} from './resource_steps.ts';
import { databaseOf, ledgerRollups, type LedgerChange } from './resource_ledger.ts';
import type { ResourceLedgerStore } from './resource_ledger_store.ts';
import {
  ResourceCutoverError,
  ResourceDrainError,
  ResourceMutationError,
  ResourceProbeError,
  ResourceStepError,
} from './resource_install_errors.ts';
import type { ResourceSQL } from './resource_sql.ts';

/** Clock used for installer timestamps and step delays. */
export interface ResourceClock {
  /** The current time, in epoch milliseconds. */
  now(signal: AbortSignal): Promise<number>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

/**
 * Creates a clock that reads server time and waits in the current process.
 */
export function serverClock(sql: ResourceSQL): ResourceClock {
  return {
    now: (signal) => serverTime(sql, signal),
    sleep: (ms, signal) => sleep(ms, signal),
  };
}

/** The ClickHouse server's current time, in epoch milliseconds. */
async function serverTime(sql: ResourceSQL, signal: AbortSignal): Promise<number> {
  const [row] = await sql.query<{ now_ms: string | number }>(
    'SELECT toUnixTimestamp64Milli(now64(3)) AS now_ms',
    {},
    signal,
  );
  return Number(row!.now_ms);
}

/** Progress events emitted while resource steps run. */
export type ResourceProgress =
  | { step: { table: string; resource: string; description: string } }
  | { mutation: { table: string; resource: string; pending: number; partsToDo: number } }
  | { waiting: { table: string; resource: string; untilMs: number } }
  | {
      chunk: { table: string; resource: string; fromMs: number; toMs: number; oldestMs: number };
    };

/**
 * Delay after a backfill boundary to allow late source rows.
 */
export const BACKFILL_SETTLE_MS = 30_000;

/** Interval between checks of `system.mutations`. */
export const MUTATION_POLL_MS = 1_000;

/** Interval between checks of `system.processes` while a drain step waits. */
export const DRAIN_POLL_MS = 1_000;

/** How long a drain step waits for running inserts before it fails. */
export const DRAIN_TIMEOUT_MS = 60_000;

/**
 * Maximum attempts when view creation passes its cutover.
 */
export const CUTOVER_ATTEMPTS = 3;

export interface RunResourceStepsOptions {
  sql: ResourceSQL;
  /** The ledger the `ledger`, `cutover` and `backfill` steps read and change. */
  ledger: ResourceLedgerStore;
  /** The physical table the steps were planned for. */
  table: string;
  steps: readonly ResourceStep[];
  clock: ResourceClock;
  onProgress(progress: ResourceProgress): void;
  signal: AbortSignal;
}

/**
 * Runs a table's resource steps in order. Wraps non-abort failures in
 * {@link ResourceStepError} and stops the plan.
 */
export async function runResourceSteps(options: RunResourceStepsOptions): Promise<void> {
  const { table, steps } = options;
  for (const step of steps) {
    const { description } = summarizeStep(step);
    options.onProgress({ step: { table, resource: step.resource, description } });
    try {
      if ('backfill' in step) {
        await runBackfill(options, step.resource, step.backfill);
      } else if ('cutover' in step) {
        await runCutover(options, step.cutover);
      } else if ('mutation' in step) {
        await runMutation(options, step.resource, step.mutation.sql);
      } else if ('ledger' in step) {
        await changeLedger(options, step.ledger.changes);
      } else if ('drain' in step) {
        await runDrain(options);
      } else {
        const statement = 'metadata' in step ? step.metadata : step.swap;
        await options.sql.command(statement.sql, options.signal);
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new ResourceStepError(table, step.resource, description, { cause: error });
    }
  }
}

interface MutationRow {
  mutation_id: string;
  parts_to_do: string | number;
  latest_fail_reason: string;
}

async function runMutation(
  options: RunResourceStepsOptions,
  resource: string,
  sql: string,
): Promise<void> {
  const { table, signal } = options;
  const startSeconds = Math.floor((await serverNow(options)) / 1000);
  await options.sql.command(sql, signal);
  const database = databaseOf(table);
  const name = database === null ? table : table.slice(database.length + 1);
  const scope = database === null ? 'database = currentDatabase()' : 'database = {database:String}';
  for (;;) {
    const pending = await options.sql.query<MutationRow>(
      `SELECT mutation_id, parts_to_do, latest_fail_reason FROM system.mutations
WHERE ${scope} AND table = {table:String} AND is_done = 0 AND create_time >= toDateTime({since:UInt32})`,
      { table: name, since: startSeconds, ...(database === null ? {} : { database }) },
      signal,
    );
    if (pending.length === 0) {
      return;
    }
    const failed = pending.find((row) => row.latest_fail_reason !== '');
    if (failed !== undefined) {
      throw new ResourceMutationError(failed.mutation_id, failed.latest_fail_reason);
    }
    options.onProgress({
      mutation: {
        table,
        resource,
        pending: pending.length,
        partsToDo: pending.reduce((sum, row) => sum + Number(row.parts_to_do), 0),
      },
    });
    await options.clock.sleep(MUTATION_POLL_MS, signal);
  }
}

/** The inserts and async insert flushes running on the connected server. */
const RUNNING_INSERTS_SQL = `SELECT query_id FROM system.processes
WHERE query_kind IN ('Insert', 'AsyncInsertFlush') AND query_id IN {ids:Array(String)}`;

/**
 * Waits until the inserts and flushes running when the step starts have
 * finished, or throws {@link ResourceDrainError} after {@link DRAIN_TIMEOUT_MS}.
 */
async function runDrain(options: RunResourceStepsOptions): Promise<void> {
  const { sql, clock, signal } = options;
  const running = await sql.query<{ query_id: string }>(
    `SELECT query_id FROM system.processes WHERE query_kind IN ('Insert', 'AsyncInsertFlush')`,
    {},
    signal,
  );
  let ids = running.map((row) => row.query_id);
  if (ids.length === 0) {
    return;
  }
  const startMs = await serverNow(options);
  while (ids.length > 0) {
    const nowMs = await serverNow(options);
    if (nowMs - startMs >= DRAIN_TIMEOUT_MS) {
      throw new ResourceDrainError(ids, nowMs - startMs);
    }
    await clock.sleep(DRAIN_POLL_MS, signal);
    const rows = await sql.query<{ query_id: string }>(RUNNING_INSERTS_SQL, { ids }, signal);
    ids = rows.map((row) => row.query_id);
  }
}

/** Returns the current ClickHouse server time in epoch milliseconds. */
function serverNow(options: RunResourceStepsOptions): Promise<number> {
  return serverTime(options.sql, options.signal);
}

/**
 * Probes the query and creates the view with an aligned cutover after server
 * time. Retries when creation finishes after the cutover.
 */
async function runCutover(
  options: RunResourceStepsOptions,
  cutover: ResourceCutover,
): Promise<void> {
  const { sql, signal } = options;
  if (cutover.probe !== null) {
    try {
      await sql.command(cutover.probe.sql, signal);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new ResourceProbeError(cutover.probe.description, { cause: error });
    }
  }
  for (let attempt = 1; ; attempt++) {
    const startMs = await serverNow(options);
    const cutoverMs = Math.ceil((startMs + cutover.leadMs) / cutover.alignMs) * cutover.alignMs;
    await sql.command(cutover.create.sql(cutoverMs), signal);
    const createdMs = await serverNow(options);
    if (createdMs < cutoverMs) {
      await options.ledger.change(options.table, [cutover.record(cutoverMs)], createdMs, signal);
      return;
    }
    await sql.command(cutover.discard.view.sql, signal);
    await runDrain(options);
    for (const statement of cutover.discard.target) {
      await sql.command(statement.sql, signal);
    }
    if (attempt === CUTOVER_ATTEMPTS) {
      throw new ResourceCutoverError(createdMs - startMs, cutover.leadMs);
    }
  }
}

async function runBackfill(
  options: RunResourceStepsOptions,
  resource: string,
  backfill: ResourceBackfill,
): Promise<void> {
  const { clock, signal, table } = options;
  const [ledger] = await options.ledger.read([table], signal);
  const entry = ledgerRollups(ledger!).find((rollup) => rollup.name === backfill.object);
  if (entry === undefined || entry.covered === null) {
    throw new Error(
      `The ledger of ${table} records no cutover of ${backfill.object} to backfill below`,
    );
  }
  const untilMs = entry.covered.fromMs;
  const startAt = untilMs + BACKFILL_SETTLE_MS;
  let nowMs = await serverNow(options);
  if (nowMs < startAt) {
    options.onProgress({ waiting: { table, resource, untilMs: startAt } });
    await clock.sleep(startAt - nowMs, signal);
    nowMs = startAt;
  }
  const rows = await options.sql.query<{ from_ms: string | number }>(
    backfill.chunks.sql({ toMs: untilMs, nowMs }),
    {},
    signal,
  );
  const starts = [...new Set(rows.map((row) => Number(row.from_ms)))]
    .filter((fromMs) => fromMs < untilMs)
    .sort((a, b) => b - a);
  const oldestMs = starts.at(-1);
  if (oldestMs === undefined) {
    await changeLedger(options, [backfill.progress({ fromMs: untilMs, complete: true })]);
    return;
  }
  let filledFromMs = untilMs;
  for (const fromMs of starts) {
    // End at the next chunk boundary or the filled-range boundary, whichever comes first.
    const chunkEndMs = (Math.floor(fromMs / backfill.chunkMs) + 1) * backfill.chunkMs;
    const toMs = Math.min(filledFromMs, chunkEndMs);
    await options.sql.command(backfill.chunk.sql({ fromMs, toMs }), signal);
    await changeLedger(options, [backfill.progress({ fromMs, complete: fromMs === oldestMs })]);
    options.onProgress({ chunk: { table, resource, fromMs, toMs, oldestMs } });
    filledFromMs = fromMs;
  }
}

/** Applies `changes` to the ledger of the steps' table at the server's clock. */
async function changeLedger(
  options: RunResourceStepsOptions,
  changes: readonly LedgerChange[],
): Promise<void> {
  await options.ledger.change(options.table, changes, await serverNow(options), options.signal);
}
