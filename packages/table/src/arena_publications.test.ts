import { describe, expect, it } from 'vitest';
import {
  Column as ArrowColumn,
  columnFromArray,
  float64,
  int32,
  tableFromColumns,
} from '@uwdata/flechette';
import { ArenaAcquisition } from './arena_acquisition.ts';
import { type ArenaPublication, ArenaPublications } from './arena_publications.ts';
import { ArenaResultSize } from './arena_result_size.ts';
import { SharedArena } from './shared_arena.ts';
import { DeferredArrow } from './deferred_arrow.ts';
import { Table } from './table.ts';
import { arenaInputBlock, type ArrowArenaPacket } from './arrow_transport_types.ts';
import { encodeArrowIPC } from './arrow_ipc.ts';

/** A one-column table of `rows` float64 values, about `rows * 8` bytes in the arena. */
function table(rows: number, start = 0): Table {
  return Table.fromArrays(
    { value: Array.from({ length: rows }, (_, index) => start + index) },
    { types: { value: float64() } },
  );
}

/** Tables whose arena blocks are 16 KiB, 32 KiB, and 64 KiB buddy blocks. */
const BLOCK_16K = 1_800;
const BLOCK_32K = 3_000;
const BLOCK_64K = 8_000;

function setup(segmentBytes = 64 * 1024) {
  return setupWith(segmentBytes, () => 0);
}

/** An arena whose budget also covers `outsideBytes` outside its one segment. */
function setupWith(segmentBytes: number, outsideBytes: () => number) {
  const arena = new SharedArena({
    budgetBytes: segmentBytes,
    segmentBytes,
    minBlockBytes: 64,
    outsideBytes,
  });
  return { arena, publications: new ArenaPublications(arena) };
}

const signal = new AbortController().signal;

/** A result size of `bytes`. */
function resultSize(bytes: number): ArenaResultSize {
  const size = new ArenaResultSize();
  size.bytes = bytes;
  return size;
}

/**
 * A result block larger than every segment of these tests, which the
 * acquisition skips as `oversized`, so that a test of the inputs takes no
 * result block.
 */
const NO_RESULT = resultSize(2 ** 30);

/** Acquires `tables` without a result block; the acquisition must not wait. */
function acquireNow(publications: ArenaPublications, ...tables: Table[]): ArenaAcquisition {
  return acquiredNow(publications.acquire(tables, NO_RESULT, signal));
}

/** `acquired`, which must be an acquisition that did not wait. */
function acquiredNow(acquired: ArenaAcquisition | Promise<ArenaAcquisition>): ArenaAcquisition {
  if (!(acquired instanceof ArenaAcquisition)) {
    throw new Error('Expected an acquisition without a wait');
  }
  return acquired;
}

/** The result block of `acquisition`, or why it has none. */
function resultOf(acquisition: ArenaAcquisition) {
  const { result } = acquisition;
  return 'spill' in result ? result.spill : { length: result.block.length };
}

/** The publication of the input at `index`. */
function publicationOf(acquisition: ArenaAcquisition, index = 0): ArenaPublication {
  const input = acquisition.inputs[index]!;
  if (!('publication' in input)) {
    throw new Error(`Expected a publication, got ${input.spill}`);
  }
  return input.publication;
}

/** Acquires `source` alone and returns its publication with the acquisition. */
function pin(publications: ArenaPublications, source: Table) {
  const acquisition = acquireNow(publications, source);
  return { acquisition, publication: publicationOf(acquisition) };
}

/** The spill reasons or `'published'` for each input of an acquisition. */
function outcomes(acquisition: ArenaAcquisition): string[] {
  return acquisition.inputs.map((input) => ('spill' in input ? input.spill : 'published'));
}

/** A promise of an acquisition that must wait. */
function waiting(
  acquired: ArenaAcquisition | Promise<ArenaAcquisition>,
): Promise<ArenaAcquisition> {
  if (acquired instanceof ArenaAcquisition) {
    throw new Error('Expected the acquisition to wait');
  }
  return acquired;
}

/**
 * Writes `source` into the result block of `acquisition` as a worker writes a
 * result, and returns the packet and the table that the main thread decodes
 * from a copy of the block.
 */
function writeResult(arena: SharedArena, acquisition: ArenaAcquisition, source: Table) {
  const { result } = acquisition;
  if ('spill' in result) {
    throw new Error(`Expected a result block, got ${result.spill}`);
  }
  const packet = source.toArenaPacket((bytes) => {
    const reference = { ...result.block, length: bytes };
    return { reference, bytes: arena.reader.bytes(reference) };
  });
  if (packet === null || packet === 'unaligned') {
    throw new Error('Expected the result in its block');
  }
  const bytes = arena.reader.bytes(packet.arena.block).slice();
  return { packet, table: Table.fromArenaBytes(packet.arena, bytes, {}, {}) };
}

/** Settles pending promise reactions. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The packet of a publication in the transport layout. */
function arenaPacket(publication: ArenaPublication): ArrowArenaPacket {
  const packet = publication.packet!;
  if (!('arena' in packet)) {
    throw new Error('Expected a packet in the transport layout');
  }
  return packet;
}

/** The rows of a publication's block, read from an ordinary copy. */
function rows(arena: SharedArena, publication: ArenaPublication) {
  const packet = publication.packet!;
  const bytes = arena.reader.bytes(arenaInputBlock(packet)).slice();
  return (
    'ipc' in packet
      ? Table.fromArenaIPC(bytes, {}, {})
      : Table.fromArenaBytes(packet.arena, bytes, {}, {})
  ).toRecords();
}

const NO_SPILLS = { unaligned: 0, oversized: 0, exhausted: 0, fragmented: 0 };
const NO_RESULT_SPILLS = { oversized: 0, exhausted: 0, fragmented: 0 };

describe('ArenaPublications', () => {
  it('publishes a table decoded from Arrow IPC as a copy of its IPC bytes', () => {
    const { arena, publications } = setup();
    const source = Table.fromArrowIPC(encodeArrowIPC(table(100).toArrow()));
    const { acquisition, publication } = pin(publications, source);
    const block = arenaInputBlock(publication.packet!);
    expect({
      ipc: 'ipc' in publication.packet!,
      bytes: [...arena.reader.bytes(block)].slice(0, source.encodedArrow()!.byteLength),
      rows: rows(arena, publication),
      published: publications.stats().publishedBytes,
    }).toEqual({
      ipc: true,
      bytes: [...source.encodedArrow()!],
      rows: source.toRecords(),
      published: block.length,
    });
    acquisition.release();
  });

  it('publishes a table once and shares the block with metadata-only copies', () => {
    const { arena, publications } = setup();
    const source = table(100);
    const first = pin(publications, source);
    const second = pin(publications, source.withMeta({ title: 'copy' }));
    expect(second.publication).toBe(first.publication);
    expect(rows(arena, first.publication)).toEqual(source.toRecords());
    const whilePinned = publications.stats();
    first.acquisition.release();
    first.acquisition.release();
    second.acquisition[Symbol.dispose]();
    const length = arenaPacket(first.publication).arena.block.length;
    expect({
      whilePinned: { pinned: whilePinned.pinned, pinnedBytes: whilePinned.pinnedBytes },
      pins: first.publication.pins,
      stats: publications.stats(),
      liveBlocks: arena.stats().liveBlocks,
    }).toEqual({
      whilePinned: { pinned: 2, pinnedBytes: length },
      pins: 0,
      stats: {
        publications: 1,
        publishedBytes: length,
        pinned: 0,
        pinnedBytes: 0,
        results: 0,
        waiting: 0,
        evictions: 0,
        releases: 0,
        adopted: 0,
        pins: 2,
        spills: NO_SPILLS,
        resultSpills: { ...NO_RESULT_SPILLS, oversized: 2 },
      },
      liveBlocks: 1,
    });
  });

  it('pins an input that appears twice once per appearance', () => {
    const { publications } = setup();
    const source = table(100);
    const acquisition = acquireNow(publications, source, source.withMeta({ title: 'copy' }));
    const publication = publicationOf(acquisition, 0);
    const pins = publication.pins;
    acquisition.release();
    expect({
      same: publicationOf(acquisition, 1) === publication,
      pins,
      after: publication.pins,
      stats: publications.stats(),
    }).toMatchObject({
      same: true,
      pins: 2,
      after: 0,
      stats: { publications: 1, pinned: 0, pins: 2 },
    });
  });

  it('releases an unpinned block at once and a pinned block at its last unpin', () => {
    const { arena, publications } = setup();
    const source = table(100);
    const unpinned = pin(publications, table(100, 1_000));
    unpinned.acquisition.release();
    publications.release(unpinned.publication);
    publications.release(unpinned.publication);
    const first = pin(publications, source);
    const second = pin(publications, source);
    publications.release(first.publication);
    first.acquisition.release();
    const whilePinned = {
      lease: first.publication.lease !== null,
      liveBlocks: arena.stats().liveBlocks,
    };
    second.acquisition.release();
    expect({
      whilePinned,
      leases: [unpinned.publication.lease, first.publication.lease],
      stats: publications.stats(),
      liveBlocks: arena.stats().liveBlocks,
    }).toEqual({
      whilePinned: { lease: true, liveBlocks: 1 },
      leases: [null, null],
      stats: {
        publications: 0,
        publishedBytes: 0,
        pinned: 0,
        pinnedBytes: 0,
        results: 0,
        waiting: 0,
        evictions: 0,
        releases: 2,
        adopted: 0,
        pins: 3,
        spills: NO_SPILLS,
        resultSpills: { ...NO_RESULT_SPILLS, oversized: 3 },
      },
      liveBlocks: 0,
    });
    // A released publication is published again by its next acquisition.
    const republished = pin(publications, source);
    expect(republished.publication).toBe(first.publication);
    expect(rows(arena, republished.publication)).toEqual(source.toRecords());
    expect(publications.stats()).toMatchObject({ pins: 4, publications: 1, releases: 2 });
  });

  it('releases the publications of a lifetime when it is disposed', () => {
    const { arena, publications } = setup();
    const lifetime = new DisposableStack();
    const other = new DisposableStack();
    const [a, b, kept] = [0, 1, 2].map((index) => table(100, index * 1_000));
    const first = pin(publications, a!);
    publications.releaseWith(first.publication, lifetime);
    first.acquisition.release();
    // A second task of the same lifetime reads the block it already holds.
    const again = pin(publications, a!);
    expect(again.publication).toBe(first.publication);
    publications.releaseWith(again.publication, lifetime);
    again.acquisition.release();
    const running = pin(publications, b!);
    publications.releaseWith(running.publication, lifetime);
    const unowned = pin(publications, kept!);
    publications.releaseWith(unowned.publication, other);
    unowned.acquisition.release();
    lifetime.dispose();
    const held = [first, running, unowned].map(({ publication }) => publication.lease !== null);
    running.acquisition.release();
    // A task that starts after the lifetime ended frees its block when it finishes.
    const late = pin(publications, a!);
    publications.releaseWith(late.publication, lifetime);
    const lateWhilePinned = late.publication.lease !== null;
    late.acquisition.release();
    expect({
      held,
      lateWhilePinned,
      leases: [first, running, unowned].map(({ publication }) => publication.lease !== null),
      stats: publications.stats(),
      liveBlocks: arena.stats().liveBlocks,
    }).toMatchObject({
      held: [false, true, true],
      lateWhilePinned: true,
      leases: [false, false, true],
      stats: { publications: 1, evictions: 0, releases: 3 },
      liveBlocks: 1,
    });
  });

  it('publishes received and constructed storages the same way', () => {
    const { arena, publications } = setup();
    const source = table(10);
    const received = Table.fromArrowPacket(
      source.toArrowPacket(true),
      source.meta,
      source.columnMeta,
    );
    const fromPacket = pin(publications, received).publication;
    expect(rows(arena, fromPacket)).toEqual(source.toRecords());
    expect(pin(publications, received.withMeta({ title: 'copy' })).publication).toBe(fromPacket);
  });

  it('evicts the least recently pinned unpinned publication and republishes it on demand', () => {
    const { arena, publications } = setup();
    // Each table fits a 16 KiB buddy block, a quarter of the segment.
    const [a, b, c, d, e] = [0, 1, 2, 3, 4].map((index) => table(BLOCK_16K, index * 10_000));
    const pinnedA = pin(publications, a!);
    const unpinnedB = pin(publications, b!);
    unpinnedB.acquisition.release();
    const unpinnedC = pin(publications, c!);
    unpinnedC.acquisition.release();
    const pinnedD = pin(publications, d!);
    pin(publications, c!).acquisition.release();
    // A and D are pinned and C was pinned after B, so B makes room for E.
    const pinnedE = pin(publications, e!);
    const all = [pinnedA, unpinnedB, unpinnedC, pinnedD, pinnedE];
    expect({
      leases: all.map(({ publication }) => publication.lease !== null),
      evictions: publications.stats().evictions,
    }).toEqual({ leases: [true, false, true, true, true], evictions: 1 });
    // B is published again in place of C, the only unpinned publication.
    const republished = pin(publications, b!);
    expect(republished.publication).toBe(unpinnedB.publication);
    expect(rows(arena, republished.publication)).toEqual(b!.toRecords());
    expect({
      leases: [pinnedA, unpinnedC, pinnedD, pinnedE].map(
        ({ publication }) => publication.lease !== null,
      ),
      stats: publications.stats(),
    }).toMatchObject({
      leases: [true, false, true, true],
      stats: { publications: 4, evictions: 2 },
    });
  });

  it('moves a result block to the publication of the result table, shrunk to the bytes the result uses', () => {
    const { arena, publications } = setup();
    const acquisition = acquiredNow(publications.acquire([], resultSize(16 * 1024), signal));
    const source = table(100);
    const { packet, table: result } = writeResult(arena, acquisition, source);
    const whileHeld = { results: publications.stats().results, allocated: arena.stats() };
    const lease = acquisition.takeResult();
    lease.shrink(packet.arena.block.length);
    const adopted = publications.adopt(result, lease, packet);
    acquisition.release();
    const kept = { ...publications.stats(), allocated: arena.stats().allocatedBytes };
    // A later task reads the block without a copy, and eviction frees it.
    const again = pin(publications, result.withMeta({ title: 'copy' }));
    const read = rows(arena, adopted);
    again.acquisition.release();
    const evicted = publications.evictUnpinned();
    expect({
      read,
      whileHeld: { results: whileHeld.results, allocated: whileHeld.allocated.allocatedBytes },
      kept: {
        results: kept.results,
        adopted: kept.adopted,
        publications: kept.publications,
        allocated: kept.allocated,
      },
      taken: (() => {
        try {
          acquisition.takeResult();
          return 'taken again';
        } catch (error) {
          return (error as Error).name;
        }
      })(),
      same: again.publication === adopted,
      evicted,
      end: { held: adopted.lease !== null, ...arena.stats() },
    }).toMatchObject({
      read: source.toRecords(),
      whileHeld: { results: 1, allocated: 16 * 1024 },
      kept: {
        results: 0,
        adopted: 1,
        publications: 1,
        allocated: Math.ceil(packet.arena.block.length / 64) * 64,
      },
      taken: 'SharedArenaError',
      same: true,
      evicted: 1,
      end: { held: false, liveBlocks: 0, allocatedBytes: 0 },
    });
  });

  it('spills oversized, unaligned, and blocks that cannot fit in the budget beside the task inputs without evicting or waiting', () => {
    const { arena, publications } = setup();
    // Two unpinned 16 KiB publications fill half of the segment.
    const published = table(BLOCK_16K);
    pin(publications, published).acquisition.release();
    const evictable = pin(publications, table(BLOCK_16K, 50_000));
    evictable.acquisition.release();
    const columns = tableFromColumns({
      a: columnFromArray([1, 2], int32()),
      b: new ArrowColumn(
        [...columnFromArray([3], int32()).data, ...columnFromArray([4], int32()).data],
        int32(),
      ),
    });
    const unaligned = Table.fromDeferredArrow(
      new DeferredArrow({
        schema: columns.schema,
        numRows: columns.numRows,
        ipc: null,
        load: () => columns,
      }),
      {},
      {},
    );
    // The 32 KiB block fits in the free half; beside it and the pinned 16 KiB
    // block, a 64 KiB block cannot fit in the 64 KiB budget.
    const acquisition = acquireNow(
      publications,
      table(10_000),
      published,
      table(BLOCK_32K, 90_000),
      table(BLOCK_64K, 110_000),
      unaligned,
    );
    expect({
      outcomes: outcomes(acquisition),
      stats: publications.stats(),
      evictableHeld: evictable.publication.lease !== null,
    }).toMatchObject({
      outcomes: ['oversized', 'published', 'published', 'exhausted', 'unaligned'],
      stats: {
        evictions: 0,
        waiting: 0,
        pinned: 2,
        spills: { unaligned: 1, oversized: 1, exhausted: 1, fragmented: 0 },
      },
      evictableHeld: true,
    });
    acquisition.release();
    expect(publications.evictUnpinned()).toBe(3);
    expect(arena.stats()).toMatchObject({ liveBlocks: 0, allocatedBytes: 0 });
  });

  it('returns an acquisition without a promise when nothing waits and every input fits', () => {
    const { publications } = setup();
    const acquired = publications.acquire([table(100)], null, signal);
    expect(acquired).toBeInstanceOf(ArenaAcquisition);
    (acquired as ArenaAcquisition).release();
  });

  it('serves waiters in arrival order once the pinned block is released', async () => {
    const { publications } = setup();
    const full = pin(publications, table(BLOCK_64K));
    const order: string[] = [];
    const acquisitions = ['first', 'second', 'third'].map((label, index) =>
      waiting(publications.acquire([table(BLOCK_16K, index * 10_000)], NO_RESULT, signal)).then(
        (acquisition) => {
          order.push(label);
          return acquisition;
        },
      ),
    );
    await settle();
    const before = { order: [...order], waiting: publications.stats().waiting };
    full.acquisition.release();
    const acquired = await Promise.all(acquisitions);
    expect({
      before,
      order,
      outcomes: acquired.map(outcomes),
      stats: publications.stats(),
    }).toMatchObject({
      before: { order: [], waiting: 3 },
      order: ['first', 'second', 'third'],
      outcomes: [['published'], ['published'], ['published']],
      stats: { waiting: 0, pinned: 3, evictions: 1, spills: NO_SPILLS },
    });
    acquired.forEach((acquisition) => acquisition.release());
  });

  it('queues an acquisition that needs no allocation behind a waiting head', async () => {
    const { publications } = setup();
    const big = table(BLOCK_64K);
    const full = pin(publications, big);
    const order: string[] = [];
    const head = waiting(publications.acquire([table(BLOCK_16K)], NO_RESULT, signal)).then(
      (acquisition) => {
        order.push('head');
        return acquisition;
      },
    );
    // `big` is published and needs no block, yet it waits behind the head.
    const behind = waiting(publications.acquire([big], NO_RESULT, signal)).then((acquisition) => {
      order.push('behind');
      return acquisition;
    });
    full.acquisition.release();
    // The head evicted `big`, which now waits for the head's block.
    const served = await head;
    await settle();
    const whileHeld = { order: [...order], waiting: publications.stats().waiting };
    served.release();
    const last = await behind;
    expect({ whileHeld, order, outcomes: outcomes(last) }).toEqual({
      whileHeld: { order: ['head'], waiting: 1 },
      order: ['head', 'behind'],
      outcomes: ['published'],
    });
    last.release();
  });

  it('cancels a waiter on abort and serves the next one', async () => {
    const { publications } = setup();
    const full = pin(publications, table(BLOCK_64K));
    const cancel = new AbortController();
    const cancelled = waiting(publications.acquire([table(BLOCK_16K)], NO_RESULT, cancel.signal));
    const next = waiting(publications.acquire([table(BLOCK_16K, 10_000)], NO_RESULT, signal));
    cancel.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const afterAbort = publications.stats().waiting;
    full.acquisition.release();
    const served = await next;
    expect({
      afterAbort,
      outcomes: outcomes(served),
      waiting: publications.stats().waiting,
      aborted: await waiting(
        publications.acquire([table(1)], NO_RESULT, AbortSignal.abort()),
      ).catch((error: unknown) => (error as Error).name),
    }).toEqual({ afterAbort: 1, outcomes: ['published'], waiting: 0, aborted: 'AbortError' });
    served.release();
  });

  it('acquires all inputs or none, and waits holding no pins', async () => {
    const { publications } = setup();
    const held = pin(publications, table(BLOCK_32K));
    // The 16 KiB block fits; the 32 KiB block does not while `held` is pinned.
    const fits = table(BLOCK_16K, 50_000);
    const pending = waiting(
      publications.acquire([fits, table(BLOCK_32K, 90_000)], NO_RESULT, signal),
    );
    const whileWaiting = publications.stats();
    held.acquisition.release();
    const acquired = await pending;
    expect({
      whileWaiting: {
        pinned: whileWaiting.pinned,
        publications: whileWaiting.publications,
        waiting: whileWaiting.waiting,
      },
      outcomes: outcomes(acquired),
      stats: publications.stats(),
    }).toEqual({
      // Only `held` is pinned; the 16 KiB block stays published and unpinned.
      whileWaiting: { pinned: 1, publications: 2, waiting: 1 },
      outcomes: ['published', 'published'],
      stats: expect.objectContaining({ pinned: 2, publications: 2, evictions: 1, pins: 3 }),
    });
    acquired.release();
  });

  it('spills a fragmented input once no other task holds a pin', async () => {
    const { arena, publications } = setup();
    // Two 16 KiB leases and a pinned 16 KiB block leave no free 32 KiB block.
    const first = arena.allocate(16 * 1024)!;
    const held = pin(publications, table(BLOCK_16K));
    const lease = arena.allocate(16 * 1024)!;
    const pending = waiting(publications.acquire([table(BLOCK_32K, 90_000)], NO_RESULT, signal));
    await settle();
    const whileWaiting = publications.stats().waiting;
    held.acquisition.release();
    const acquired = await pending;
    expect({
      whileWaiting,
      outcomes: outcomes(acquired),
      stats: publications.stats(),
    }).toMatchObject({
      whileWaiting: 1,
      outcomes: ['fragmented'],
      stats: { waiting: 0, evictions: 1, spills: { ...NO_SPILLS, fragmented: 1 } },
    });
    acquired.release();
    lease.release();
    first.release();
  });

  it('serves a waiter when a lifetime frees a pinned block at its last unpin', async () => {
    const { publications } = setup();
    const lifetime = new DisposableStack();
    const held = pin(publications, table(BLOCK_64K));
    publications.releaseWith(held.publication, lifetime);
    const pending = waiting(publications.acquire([table(BLOCK_16K, 90_000)], NO_RESULT, signal));
    lifetime.dispose();
    await settle();
    const afterDispose = publications.stats().waiting;
    held.acquisition.release();
    const acquired = await pending;
    expect({
      afterDispose,
      outcomes: outcomes(acquired),
      freed: held.publication.lease === null,
      stats: publications.stats(),
    }).toMatchObject({
      afterDispose: 1,
      outcomes: ['published'],
      freed: true,
      stats: { waiting: 0, releases: 1, evictions: 0 },
    });
    acquired.release();
  });

  it('takes the result block with the pins, sized by the result size or by the inputs', () => {
    const { arena, publications } = setup();
    const input = table(BLOCK_16K);
    const sized = acquiredNow(publications.acquire([input], resultSize(1_000), signal));
    const fromInputs = acquiredNow(publications.acquire([input], null, signal));
    const unmeasured = acquiredNow(publications.acquire([], resultSize(0), signal));
    const held = { ...publications.stats(), allocated: arena.stats().allocatedBytes };
    // The input's block occupies its bytes in whole minimum blocks.
    const inputBytes = Math.ceil(held.publishedBytes / 64) * 64;
    sized.release();
    fromInputs.release();
    unmeasured.release();
    expect({
      results: [sized, fromInputs, unmeasured].map(resultOf),
      held: {
        pinned: held.pinned,
        results: held.results,
        allocated: held.allocated,
      },
      released: { ...publications.stats(), allocated: arena.stats().allocatedBytes },
    }).toMatchObject({
      // A measured size is rounded up to a power of two of minimum blocks. Without one, the
      // block holds the input's 16 KiB buddy block, or one minimum block.
      results: [{ length: 1_024 }, { length: 16 * 1024 }, { length: 64 }],
      held: { pinned: 2, results: 3, allocated: inputBytes + 1_024 + 16 * 1024 + 64 },
      released: { pinned: 0, results: 0, publications: 1, allocated: inputBytes },
    });
  });

  it('shares one result size among the tasks without a size of their own', () => {
    const { publications } = setup();
    const input = table(100);
    const first = acquiredNow(publications.acquire([input], null, signal));
    const firstResult = resultOf(first);
    // The first task's result needed 8 KiB.
    first.size.record(8 * 1024);
    first.release();
    const second = acquiredNow(publications.acquire([input], null, signal));
    const own = resultSize(0);
    const third = acquiredNow(publications.acquire([input], own, signal));
    expect({
      shared: second.size === first.size,
      own: third.size === own,
      results: [firstResult, resultOf(second), resultOf(third)],
    }).toEqual({
      shared: true,
      own: true,
      // A task with its own unmeasured size takes a block of its inputs' size, as the first did.
      results: [firstResult, { length: 8 * 1024 }, firstResult],
    });
    second.release();
    third.release();
  });

  it('keeps a result block that a task message claims until the claim is released', () => {
    const { arena, publications } = setup();
    const acquisition = acquiredNow(publications.acquire([], resultSize(4_096), signal));
    const claim = acquisition.claimResult()!;
    acquisition.release();
    const claimed = { ...publications.stats(), allocated: arena.stats().allocatedBytes };
    claim();
    claim();
    expect({
      claimed: { results: claimed.results, allocated: claimed.allocated },
      released: { results: publications.stats().results, ...arena.stats() },
      skipped: acquiredNow(publications.acquire([], NO_RESULT, signal)).claimResult(),
    }).toMatchObject({
      claimed: { results: 1, allocated: 4_096 },
      released: { results: 0, allocatedBytes: 0, liveBlocks: 0 },
      skipped: null,
    });
  });

  it('skips a result block that can never fit', () => {
    const { arena, publications } = setup();
    const oversized = acquiredNow(publications.acquire([], resultSize(64 * 1024 + 1), signal));
    // A 64 KiB result block cannot fit beside the task's pinned 32 KiB input.
    const exhausted = acquiredNow(
      publications.acquire([table(BLOCK_32K)], resultSize(48 * 1024), signal),
    );
    exhausted.release();
    publications.evictUnpinned();
    // Leases at 0, 32 KiB and 48 KiB leave the free 16 KiB at 16 KiB, so no 32 KiB block is free.
    const leases = [0, 1, 2, 3].map(() => arena.allocate(16 * 1024)!);
    leases[1]!.release();
    const fragmented = acquiredNow(publications.acquire([], resultSize(32 * 1024), signal));
    expect({
      results: [oversized, exhausted, fragmented].map(resultOf),
      stats: publications.stats(),
    }).toMatchObject({
      results: ['oversized', 'exhausted', 'fragmented'],
      stats: {
        results: 0,
        waiting: 0,
        resultSpills: { oversized: 1, exhausted: 1, fragmented: 1 },
      },
    });
    [oversized, fragmented].forEach((acquisition) => acquisition.release());
    leases.forEach((lease) => lease.release());
  });

  it('waits holding nothing while another task holds only a result block, and serves waiters in order', async () => {
    const { arena, publications } = setup();
    // A 32 KiB result block takes half of the segment.
    const holder = acquiredNow(publications.acquire([], resultSize(32 * 1024), signal));
    const order: string[] = [];
    const input = table(BLOCK_16K);
    // The input fits in the free half; its 32 KiB result block does not fit beside it.
    const first = waiting(publications.acquire([input], resultSize(32 * 1024), signal)).then(
      (acquisition) => {
        order.push('first');
        return acquisition;
      },
    );
    // A result of one minimum block would fit, but it queues behind the first waiter.
    const second = waiting(publications.acquire([], resultSize(64), signal)).then((acquisition) => {
      order.push('second');
      return acquisition;
    });
    await settle();
    const whileWaiting = { ...publications.stats(), order: [...order] };
    holder.release();
    const served = await Promise.all([first, second]);
    expect({
      whileWaiting: {
        order: whileWaiting.order,
        waiting: whileWaiting.waiting,
        pinned: whileWaiting.pinned,
        results: whileWaiting.results,
        publications: whileWaiting.publications,
      },
      order,
      results: served.map(resultOf),
      inputs: served.map(outcomes),
      stats: publications.stats(),
    }).toMatchObject({
      // The first waiter published its input and released its pin.
      whileWaiting: { order: [], waiting: 2, pinned: 0, results: 1, publications: 1 },
      order: ['first', 'second'],
      results: [{ length: 32 * 1024 }, { length: 64 }],
      inputs: [['published'], []],
      stats: { waiting: 0, pinned: 1, results: 2 },
    });
    served.forEach((acquisition) => acquisition.release());
    publications.evictUnpinned();
    expect(arena.stats()).toMatchObject({ allocatedBytes: 0, liveBlocks: 0 });
  });

  it('cancels a task that waits for a result block and leaves the holder untouched', async () => {
    const { arena, publications } = setup();
    const holder = acquiredNow(publications.acquire([], resultSize(48 * 1024), signal));
    const cancel = new AbortController();
    const pending = waiting(publications.acquire([], resultSize(32 * 1024), cancel.signal));
    cancel.abort();
    const outcome = await pending.catch((error: unknown) => (error as Error).name);
    const afterAbort = publications.stats();
    holder.release();
    expect({
      outcome,
      afterAbort: { waiting: afterAbort.waiting, results: afterAbort.results },
      end: { results: publications.stats().results, allocated: arena.stats().allocatedBytes },
    }).toEqual({
      outcome: 'AbortError',
      afterAbort: { waiting: 0, results: 1 },
      end: { results: 0, allocated: 0 },
    });
  });

  it('spills a table at once when the bytes outside the segments leave no room for its block', () => {
    const { arena, publications } = setupWith(64 * 1024, () => 48 * 1024);
    const acquisition = acquireNow(publications, table(BLOCK_32K));
    expect({
      outcomes: outcomes(acquisition),
      blocks: arena.blockBudgetBytes,
      stats: publications.stats(),
    }).toMatchObject({
      outcomes: ['exhausted'],
      blocks: 16 * 1024,
      stats: { waiting: 0, evictions: 0, spills: { ...NO_SPILLS, exhausted: 1 } },
    });
    acquisition.release();
  });

  it('evicts unpinned publications when the bytes outside the segments grew', () => {
    let outside = 0;
    const { arena, publications } = setupWith(64 * 1024, () => outside);
    const kept = [0, 1].map((index) => pin(publications, table(BLOCK_16K, index * 10_000)));
    kept.forEach(({ acquisition }) => acquisition.release());
    outside = 32 * 1024;
    const acquisition = acquireNow(publications, table(BLOCK_16K, 90_000));
    expect({
      outcomes: outcomes(acquisition),
      leases: kept.map(({ publication }) => publication.lease !== null),
      free: arena.freeBytes >= 0,
      evictions: publications.stats().evictions,
    }).toEqual({ outcomes: ['published'], leases: [false, true], free: true, evictions: 1 });
    acquisition.release();
  });

  it('serves a waiter after a release while bytes outside the segments are present', async () => {
    const { publications } = setupWith(64 * 1024, () => 24 * 1024);
    const held = pin(publications, table(BLOCK_32K));
    const pending = waiting(publications.acquire([table(BLOCK_32K, 90_000)], NO_RESULT, signal));
    await settle();
    const whileHeld = publications.stats().waiting;
    held.acquisition.release();
    const served = await pending;
    expect({ whileHeld, outcomes: outcomes(served), stats: publications.stats() }).toMatchObject({
      whileHeld: 1,
      outcomes: ['published'],
      stats: { waiting: 0, evictions: 1 },
    });
    served.release();
  });
});
