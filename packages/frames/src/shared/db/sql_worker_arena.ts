import {
  getMeter,
  METER_SCOPE_SHARED_MEMORY,
  METRIC_SHARED_MEMORY_BLOCKS,
  METRIC_SHARED_MEMORY_BYTES,
  METRIC_SHARED_MEMORY_COPIED,
  METRIC_SHARED_MEMORY_EVICTIONS,
  METRIC_SHARED_MEMORY_SPILLED,
  METRIC_SHARED_MEMORY_WAIT_DURATION,
  METRIC_SHARED_MEMORY_WAITS,
  SECONDS_BUCKET_BOUNDARIES,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_SHARED_MEMORY_REASON,
  ATTR_NOEMATA_SHARED_MEMORY_SIDE,
  ATTR_NOEMATA_SHARED_MEMORY_STATE,
} from '@noemata/telemetry/semconv';
import type { WorkerResources } from '@noemata/workers/worker_pool_backend.ts';
import { ArenaAcquisition, type ArenaInputSpill } from '@noemata/table/arena_acquisition.ts';
import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import type { ArrowArenaPacket } from '@noemata/table/arrow_transport_types.ts';
import type { Table } from '@noemata/table/table.ts';
import { ArenaPublications } from '@noemata/table/arena_publications.ts';
import type { SharedArena } from '@noemata/table/shared_arena.ts';
import { sqlArenaOutsideParts } from './sql_arena_outside_bytes.ts';
import type { SQLResultSpill } from './sql_worker_types.ts';
import type { SQLWorkerArenaResources } from './sql_worker_arena_resources.ts';

/** Counters of a {@link SQLWorkerArena} beside its arena's and publications' counters. */
export interface SQLWorkerArenaStats {
  /** Tasks whose acquisition waited, including waits that were cancelled. */
  waits: number;
  /** Total milliseconds of the waits that acquired. */
  waitMs: number;
  /** Longest of those waits in milliseconds. */
  maxWaitMs: number;
  /** Bytes of the tables that travelled in packets outside the arena, by side and reason. */
  spilledBytes: {
    input: Readonly<Record<ArenaInputSpill, number>>;
    result: Readonly<Record<SQLResultSpill, number>>;
  };
  /** Result bytes copied out of the arena. */
  copiedBytes: number;
}

const INPUT_SPILLS: readonly ArenaInputSpill[] = [
  'oversized',
  'exhausted',
  'fragmented',
  'unaligned',
];
const RESULT_SPILLS: readonly SQLResultSpill[] = [
  'oversized',
  'exhausted',
  'fragmented',
  'overflow',
  'unaligned',
];

const waitDuration = getMeter(METER_SCOPE_SHARED_MEMORY).histogram(
  METRIC_SHARED_MEMORY_WAIT_DURATION,
  { unit: 's', advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES } },
);

/**
 * The SQL task's use of a server arena on the main thread: the published input
 * tables, the result block of each task, and the copy of each result out of
 * its block. A result of an execution with a lifetime keeps its block as the
 * result table's publication until the lifetime is disposed. Reports the
 * arena through `@noemata/table` metrics until {@link dispose}.
 */
export class SQLWorkerArena {
  readonly arena: SharedArena;
  readonly publications: ArenaPublications;
  #waits = 0;
  #waitMs = 0;
  #maxWaitMs = 0;
  readonly #inputSpills: Record<ArenaInputSpill, number> = {
    oversized: 0,
    exhausted: 0,
    fragmented: 0,
    unaligned: 0,
  };
  readonly #resultSpills: Record<SQLResultSpill, number> = {
    oversized: 0,
    exhausted: 0,
    fragmented: 0,
    overflow: 0,
    unaligned: 0,
  };
  #copiedBytes = 0;
  readonly #stopMetrics: () => void;

  /** Register the instance after telemetry initialization so that its metrics reach the exporter. */
  constructor(arena: SharedArena) {
    this.arena = arena;
    this.publications = new ArenaPublications(arena);
    this.#stopMetrics = this.#registerMetrics();
  }

  /** Sends the arena handle to each worker the SQL pool creates; a worker holds no arena memory. */
  readonly resources = (): WorkerResources => ({
    data: { handle: this.arena.handle } satisfies SQLWorkerArenaResources,
    dispose: () => {},
  });

  /**
   * Acquires the publications of one task's input tables, in plan input
   * order, and its result block of `size` (`ArenaPublications.acquire`), and
   * records the wait and the bytes of the spilled inputs. With a `lifetime`,
   * each publication is released when the lifetime is disposed. Release the
   * acquisition once every submission of the task has settled.
   */
  acquire(
    tables: readonly Table[],
    size: ArenaResultSize | null,
    lifetime: DisposableStack | null,
    signal: AbortSignal,
  ): ArenaAcquisition | Promise<ArenaAcquisition> {
    const acquired = this.publications.acquire(tables, size, signal);
    if (acquired instanceof ArenaAcquisition) {
      return this.#acquired(acquired, tables, lifetime);
    }
    this.#waits++;
    const started = performance.now();
    return acquired.then((acquisition) => {
      const waited = performance.now() - started;
      this.#waitMs += waited;
      this.#maxWaitMs = Math.max(this.#maxWaitMs, waited);
      waitDuration.record(waited / 1000);
      return this.#acquired(acquisition, tables, lifetime);
    });
  }

  #acquired(
    acquisition: ArenaAcquisition,
    tables: readonly Table[],
    lifetime: DisposableStack | null,
  ): ArenaAcquisition {
    const { inputs } = acquisition;
    for (let index = 0; index < inputs.length; index++) {
      const input = inputs[index]!;
      if ('spill' in input) {
        this.#inputSpills[input.spill] += tables[index]!.bufferByteLength();
      } else if (lifetime !== null) {
        this.publications.releaseWith(input.publication, lifetime);
      }
    }
    return acquisition;
  }

  /**
   * Returns the table that `decode` reads from an ordinary copy of the result
   * that a worker wrote into the result block of `acquisition`, and records
   * the bytes it used in the acquisition's size. `packet` describes the part
   * of the block that the result uses. With a `lifetime` that is not
   * disposed, the block, shrunk to that part, becomes the table's publication
   * until the lifetime is disposed, so a later task that takes the table as an
   * input reads the block. Otherwise the acquisition's release frees the
   * block.
   */
  receiveResult(
    acquisition: ArenaAcquisition,
    packet: ArrowArenaPacket,
    lifetime: DisposableStack | null,
    decode: (bytes: Uint8Array<ArrayBuffer>) => Table,
  ): Table {
    const { block } = packet.arena;
    acquisition.size.record(block.length);
    const copy = this.arena.reader.bytes(block).slice();
    this.#copiedBytes += copy.byteLength;
    const table = decode(copy);
    if (lifetime !== null && !lifetime.disposed) {
      const lease = acquisition.takeResult();
      lease.shrink(block.length);
      this.publications.releaseWith(this.publications.adopt(table, lease, packet), lifetime);
    }
    return table;
  }

  /** Counts the bytes of a result that a worker spilled into a packet. */
  recordResultSpill(reason: SQLResultSpill, bytes: number): void {
    this.#resultSpills[reason] += bytes;
  }

  stats(): SQLWorkerArenaStats {
    return {
      waits: this.#waits,
      waitMs: this.#waitMs,
      maxWaitMs: this.#maxWaitMs,
      spilledBytes: { input: { ...this.#inputSpills }, result: { ...this.#resultSpills } },
      copiedBytes: this.#copiedBytes,
    };
  }

  /** Stops reporting metrics and evicts every unpinned publication. */
  dispose(): void {
    this.#stopMetrics();
    this.publications.evictUnpinned();
  }

  #registerMetrics(): () => void {
    const bytes = (state: string) => ({ [ATTR_NOEMATA_SHARED_MEMORY_STATE]: state });
    const spill = (side: string, reason: string) => ({
      [ATTR_NOEMATA_SHARED_MEMORY_SIDE]: side,
      [ATTR_NOEMATA_SHARED_MEMORY_REASON]: reason,
    });
    const attributes = {
      budget: bytes('budget'),
      allocated: bytes('allocated'),
      touched: bytes('touched'),
      published: bytes('published'),
      astRegions: bytes('ast_regions'),
      boundPlans: bytes('bound_plans'),
      inputs: INPUT_SPILLS.map((reason) => [reason, spill('input', reason)] as const),
      results: RESULT_SPILLS.map((reason) => [reason, spill('result', reason)] as const),
    };
    return getMeter(METER_SCOPE_SHARED_MEMORY).batchObservable(
      {
        bytes: { kind: 'gauge', name: METRIC_SHARED_MEMORY_BYTES, options: { unit: 'By' } },
        blocks: { kind: 'gauge', name: METRIC_SHARED_MEMORY_BLOCKS, options: { unit: '{block}' } },
        evictions: {
          kind: 'counter',
          name: METRIC_SHARED_MEMORY_EVICTIONS,
          options: { unit: '{table}' },
        },
        waits: { kind: 'counter', name: METRIC_SHARED_MEMORY_WAITS, options: { unit: '{task}' } },
        spilled: { kind: 'counter', name: METRIC_SHARED_MEMORY_SPILLED, options: { unit: 'By' } },
        copied: { kind: 'counter', name: METRIC_SHARED_MEMORY_COPIED, options: { unit: 'By' } },
      },
      (observe) => {
        const arena = this.arena.stats();
        const publications = this.publications.stats();
        observe('bytes', arena.budgetBytes, attributes.budget);
        observe('bytes', arena.allocatedBytes, attributes.allocated);
        observe('bytes', arena.touchedBytes, attributes.touched);
        observe('bytes', publications.publishedBytes, attributes.published);
        const outside = sqlArenaOutsideParts();
        observe('bytes', outside.astRegions, attributes.astRegions);
        observe('bytes', outside.boundPlans, attributes.boundPlans);
        observe('blocks', arena.liveBlocks);
        observe('evictions', publications.evictions);
        observe('waits', this.#waits);
        for (const [reason, set] of attributes.inputs) {
          observe('spilled', this.#inputSpills[reason], set);
        }
        for (const [reason, set] of attributes.results) {
          observe('spilled', this.#resultSpills[reason], set);
        }
        observe('copied', this.#copiedBytes);
      },
    );
  }
}
