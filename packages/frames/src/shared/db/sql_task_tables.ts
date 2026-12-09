import { ArenaAcquisition } from '@noemata/table/arena_acquisition.ts';
import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import type { Table } from '@noemata/table/table.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import type { SQLWorkerArena } from './sql_worker_arena.ts';
import {
  appendSQLArenaInput,
  appendSQLInput,
  appendSQLResultBlock,
  type SQLWireReader,
} from './sql_worker_codec.ts';

/** The table `name` of a task. Throws {@link WorkerPoolError} when `tables` lacks it. */
function sqlTaskTable(tables: ReadonlyMap<string, Table>, name: string): Table {
  const table = tables.get(name);
  if (table === undefined) {
    throw new WorkerPoolError(`Missing SQL input table: ${name}`);
  }
  return table;
}

/**
 * Runs `submit`, the submissions of one task run that sends the tables of
 * `run.names`, with the acquisition of their arena blocks and of the task's
 * result block (`SQLWorkerArena.acquire`), whose inputs follow the order of
 * `run.names`. A statement that has an owner across runs passes its own
 * `run.resultSize`; every other task passes `null` and uses the size that
 * the arena keeps for all of them. The run acquires before `submit` waits
 * for worker capacity, and releases the acquisition once the promise of
 * `submit` has settled, so that every submission of the run reads the same
 * blocks. The acquisition is `null` without an arena and when `run.worker`
 * is `false`, because a task on the calling thread reads its tables in place.
 * With a `run.lifetime`, each publication stays published until the lifetime
 * is disposed. A run that holds an acquisition must not call this again.
 */
export async function runWithSQLTaskTables<Result>(
  arena: SQLWorkerArena | null,
  run: {
    /** Whether the pool runs the task in a worker. */
    worker: boolean;
    names: readonly string[];
    tables: ReadonlyMap<string, Table>;
    /** The statement's own result size; `null` uses the size the arena keeps for every task without one. */
    resultSize: ArenaResultSize | null;
    lifetime: DisposableStack | null;
    signal: AbortSignal;
  },
  submit: (acquisition: ArenaAcquisition | null) => Promise<Result>,
): Promise<Result> {
  if (arena === null || !run.worker) {
    return submit(null);
  }
  const { names, tables, resultSize, lifetime, signal } = run;
  const inputs = names.map((name) => sqlTaskTable(tables, name));
  const acquired = arena.acquire(inputs, resultSize, lifetime, signal);
  const acquisition = acquired instanceof ArenaAcquisition ? acquired : await acquired;
  try {
    return await submit(acquisition);
  } finally {
    acquisition.release();
  }
}

/**
 * Appends the result block of `acquisition` to the task message `message`,
 * or `null` for a task without one, and returns the function that releases
 * the message's claim on the block (`ArenaAcquisition.claimResult`), or
 * `null`. Pass it as the `release` of the encoded task, which the pool calls
 * once the worker can no longer write into the block.
 */
export function appendSQLTaskResult(
  message: unknown[],
  acquisition: ArenaAcquisition | null,
): (() => void) | null {
  const result = acquisition?.result;
  if (result === undefined || 'spill' in result) {
    appendSQLResultBlock(message, null);
    return null;
  }
  appendSQLResultBlock(message, result.block);
  return acquisition!.claimResult();
}

/**
 * Appends the tables of `names` to the task message `message`, each as its
 * name and its table. A table whose publication `acquisition` pins travels
 * as a reference to its block; the others travel in packets. `acquisition`
 * holds one input per name, in the same order, or is `null` to send every
 * table in a packet.
 */
export function appendSQLTaskTables(
  message: unknown[],
  names: readonly string[],
  tables: ReadonlyMap<string, Table>,
  acquisition: ArenaAcquisition | null,
): void {
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    const table = sqlTaskTable(tables, name);
    message.push(name);
    const acquired = acquisition?.inputs[index];
    if (acquired !== undefined && 'publication' in acquired) {
      appendSQLArenaInput(message, table, acquired.publication.packet!);
    } else {
      appendSQLInput(message, table);
    }
  }
}

/**
 * The result table that `reader` is at, of a task that sent the tables of
 * `names` in that order and acquired `acquisition`. The result's metadata
 * derives from those tables. A table in the result block is copied out of
 * the block, or kept in it for `lifetime` (`SQLWorkerArena.receiveResult`).
 * A spilled result is counted (`SQLWorkerArena.recordResultSpill`). An
 * `overflow` records the bytes the result needs in the acquisition's size
 * (`ArenaResultSize.record`), and a `no_block` spill sets the size to them,
 * so that the next result block of that size holds the result.
 */
export function decodeSQLTaskTable(
  reader: SQLWireReader,
  names: readonly string[],
  tables: ReadonlyMap<string, Table>,
  arena: SQLWorkerArena | null,
  acquisition: ArenaAcquisition | null,
  lifetime: DisposableStack | null,
): Table {
  const inputs = (index: number) => tables.get(names[index]!)!;
  const packet = reader.arenaPacket();
  if (packet !== null) {
    // A worker writes into a result block only when the task's acquisition named one.
    return arena!.receiveResult(acquisition!, packet, lifetime, (bytes) =>
      reader.resultArenaTable(packet, bytes, inputs),
    );
  }
  const table = reader.resultPacketTable(inputs);
  const spill = reader.spill();
  if (spill === null) {
    return table;
  }
  // A worker spills a result only when its pool has an arena.
  const bytes = table.bufferByteLength();
  if (spill === 'unaligned') {
    arena!.recordResultSpill(spill, bytes);
    return table;
  }
  const needed = reader.needed();
  const size = acquisition?.size ?? null;
  if (spill === 'overflow') {
    size?.record(needed);
    arena!.recordResultSpill(spill, bytes);
    return table;
  }
  // The block of this size could not be allocated, so the size restarts at this result.
  if (size !== null && needed > 0) {
    size.bytes = needed;
  }
  // A run that started while the kind ran inline has no acquisition and counts no spill.
  const result = acquisition?.result;
  if (result !== undefined && 'spill' in result) {
    arena!.recordResultSpill(result.spill, bytes);
  }
  return table;
}
