import type { Table } from '@noemata/table/table.ts';
import type { ArenaAcquisition, ArenaResultSpill } from '@noemata/table/arena_acquisition.ts';
import type { InMemoryLiteral } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';

/**
 * A table in the slot layout defined by `sql_worker_codec.ts`.
 */
export type SQLWireTable = readonly unknown[];

/** A bound plan, its input tables and its execution parameters. */
export interface SQLWorkerInput {
  plan: SharedInMemoryPlan;
  tables: ReadonlyMap<string, Table>;
  parameters: readonly InMemoryLiteral[];
  /** The stack that releases input table arena blocks; `null` leaves them until eviction. */
  lifetime: DisposableStack | null;
  /**
   * The arena publications of the plan's inputs, in input order, and the
   * task's result block, which the executor releases once every submission
   * of the run has settled; `null` for an executor without an arena and for
   * a run that started while the kind ran inline. A task without an
   * acquisition sends every input and its result in a packet.
   */
  acquisition: ArenaAcquisition | null;
}

/**
 * A SQL task in the slot layout defined by `sql_worker_codec.ts`. The message
 * contains the bound plan's handle, the parameter values, the result block,
 * and each input's name and table.
 * Immutable input storage is shared or cloned and remains attached.
 */
export type SQLWorkerMessage = readonly unknown[];

/**
 * Why a worker with an arena sent its result in a packet: the task named no
 * result block (`no_block`), the result needs more bytes than the block holds
 * (`overflow`), or the result's batches are not aligned (`unaligned`).
 */
export type SQLWorkerResultSpill = 'no_block' | 'overflow' | 'unaligned';

/**
 * Why a result travelled in a packet, as the main thread counts it: the
 * acquisition's reason for a task without a result block
 * (`ArenaResultSpill`), or the worker's `overflow` or `unaligned`.
 */
export type SQLResultSpill = ArenaResultSpill | 'overflow' | 'unaligned';

/**
 * A SQL task result in the slot layout defined by `sql_worker_codec.ts`: the
 * executor's refusal, or the result table, in the task's result block or in
 * a packet with its own storage. A packet from a worker with an arena is
 * followed by its {@link SQLWorkerResultSpill}, and a `no_block` or
 * `overflow` by the bytes the result needs in the arena; other results are
 * followed by `null`.
 */
export type SQLWorkerOutput = readonly unknown[];
