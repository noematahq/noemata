import type { Table as ArrowTable } from '@uwdata/flechette';
import { abortError, onAbort } from '@noemata/std/abort.ts';
import { DeferredArrow } from './deferred_arrow.ts';
import { ArenaResultSize } from './arena_result_size.ts';
import type { ArenaLease, SharedArena } from './shared_arena.ts';
import {
  ArenaAcquisition,
  type ArenaAcquiredInput,
  type ArenaInputSpill,
  type ArenaResultHold,
  type ArenaResultSpill,
} from './arena_acquisition.ts';
import {
  arenaInputBlock,
  type ArrowArenaInput,
  type ArrowArenaPacket,
} from './arrow_transport_types.ts';
import type { Table } from './table.ts';

/** Counters of an {@link ArenaPublications}, read with {@link ArenaPublications.stats}. */
export interface ArenaPublicationsStats {
  /** Publications that hold an arena block. */
  publications: number;
  /** Bytes requested for the blocks of those publications. */
  publishedBytes: number;
  /** Pins that unreleased acquisitions hold. */
  pinned: number;
  /** Bytes requested for the blocks of the publications with a pin. */
  pinnedBytes: number;
  /** Result blocks of tasks that an acquisition or a claim holds and that no caller took. */
  results: number;
  /** Acquisitions that wait in the queue. */
  waiting: number;
  /** Publications evicted since creation. */
  evictions: number;
  /** Publications freed by {@link ArenaPublications.release} since creation. */
  releases: number;
  /** Publications that took a block from {@link ArenaPublications.adopt}, since creation. */
  adopted: number;
  /** Pins that acquisitions took, since creation. */
  pins: number;
  /** Tables that acquisitions spilled, by reason, since creation. */
  spills: Readonly<Record<ArenaInputSpill, number>>;
  /** Acquisitions without a result block, by reason, since creation. */
  resultSpills: Readonly<Record<ArenaResultSpill, number>>;
}

/**
 * The arena block that holds one table storage's Arrow bytes, shared by every
 * table over that storage (`Table.storage`). It references neither the
 * storage nor a table, so it does not keep them alive. An evicted or released
 * publication holds no block and is published again by its next acquisition.
 */
export class ArenaPublication {
  /** The instance whose LRU list holds this publication. */
  readonly owner: ArenaPublications;
  /** The block's lease; `null` before publication and after release or eviction. */
  lease: ArenaLease | null = null;
  /** The packet over {@link lease}; `null` while `lease` is `null`. */
  packet: ArrowArenaInput | null = null;
  /** Pins of the acquisitions that read the block; a pinned publication is not evicted. */
  pins = 0;
  /** The stack that owns this publication's release; `null` when no block is held. */
  lifetime: DisposableStack | null = null;
  /** Whether the last unpin frees the block. */
  releaseOnUnpin = false;
  /** Neighbours in the owner's LRU list while {@link lease} is set. */
  older: ArenaPublication | null = null;
  newer: ArenaPublication | null = null;

  constructor(owner: ArenaPublications) {
    this.owner = owner;
  }
}

/** An acquisition in the queue of {@link ArenaPublications.acquire}. */
interface ArenaWaiter {
  readonly tables: readonly Table[];
  readonly size: ArenaResultSize;
  /** Bytes of the block the last attempt could not allocate; 0 before an attempt. */
  need: number;
  readonly resolve: (acquisition: ArenaAcquisition) => void;
  readonly reject: (error: unknown) => void;
  /** Removes the abort listener. */
  stop: () => void;
}

/** What an attempt to publish one table returned: a spill, a block size to wait for, or `null` when published. */
type PublishOutcome = ArenaInputSpill | { wait: number } | null;

/** What an attempt to allocate a result block returned: the lease, a skip, or a block size to wait for. */
type ResultOutcome = ArenaLease | ArenaResultSpill | { wait: number };

/**
 * The main thread's published input tables and the result blocks of tasks.
 * {@link acquire} pins the inputs of one task and allocates its result
 * block; a table is copied into one arena block on its first acquisition and
 * reuses that block for later ones. When a new block does not fit, unpinned
 * publications are evicted in least-recently-pinned order until it fits or
 * none remain. When it still does not fit while other tasks hold pins or
 * result blocks, the acquisition waits in a first-in, first-out queue holding
 * nothing. {@link release} also frees a block. A publication remains until
 * eviction or release even after its tables are gone. {@link adopt} registers
 * a block that already holds a table, such as a task's result block, without
 * copying the table. Every arena block of the SQL tasks is allocated and freed
 * here, so each free serves the queue.
 */
export class ArenaPublications {
  readonly #arena: SharedArena;
  /**
   * Publications of storages that are Flechette tables, which have no field to
   * hold one. An entry lives as long as its table. An entry with its
   * {@link ArenaPublication} measured 157 to 177 bytes of heap on Node 24.
   */
  readonly #flechetteTables = new WeakMap<ArrowTable, ArenaPublication>();
  /** Least recently pinned publication that holds a block. */
  #oldest: ArenaPublication | null = null;
  #newest: ArenaPublication | null = null;
  readonly #waiters: ArenaWaiter[] = [];
  /** Whether an attempt runs, so that releases during it do not serve the queue. */
  #attempting = false;
  #publications = 0;
  #publishedBytes = 0;
  #pinned = 0;
  #pinnedBytes = 0;
  /** Result blocks that an acquisition or a claim holds and that no caller took. */
  #results = 0;
  /**
   * The result size of every task whose caller passes no size of its own to
   * {@link acquire}: the largest recent result among those tasks
   * (`ArenaResultSize.record`).
   *
   * - Owner: this instance.
   * - Bound: one number.
   */
  readonly #unowned = new ArenaResultSize();
  #evictions = 0;
  #releases = 0;
  #pins = 0;
  #adopted = 0;
  readonly #spills: Record<ArenaInputSpill, number> = {
    unaligned: 0,
    oversized: 0,
    exhausted: 0,
    fragmented: 0,
  };
  readonly #resultSpills: Record<ArenaResultSpill, number> = {
    oversized: 0,
    exhausted: 0,
    fragmented: 0,
  };

  constructor(arena: SharedArena) {
    this.#arena = arena;
  }

  /**
   * Pins the publications of `tables` for one task, publishing those that hold
   * no block, and then allocates the task's result block. A table that cannot
   * be published spills (see {@link ArenaInputSpill}); a result block that can
   * never fit is skipped (see {@link ArenaResultSpill}). The result block holds
   * `size.bytes` rounded up to a power of two of minimum blocks. A task whose
   * statement has an owner across runs passes the statement's own size; every
   * other task passes `null` and uses the size that this instance keeps for all
   * of them. While the size holds 0 bytes, no result was measured, and the
   * block holds the block bytes of the pinned inputs, rounded up the same way. Returns the
   * acquisition at once when no acquisition waits and every block fits.
   * Otherwise returns a promise that resolves once earlier waiters are served
   * and other tasks' releases make room; until then the task holds nothing.
   * The promise rejects with an `AbortError` when `signal` aborts first. A
   * task that holds an acquisition must not acquire again before releasing it.
   */
  acquire(
    tables: readonly Table[],
    size: ArenaResultSize | null,
    signal: AbortSignal,
  ): ArenaAcquisition | Promise<ArenaAcquisition> {
    if (signal.aborted) {
      return Promise.reject(abortError());
    }
    let need = 0;
    const resultSize = size ?? this.#unowned;
    if (this.#waiters.length === 0) {
      const attempt = this.#attempt(tables, resultSize);
      if (attempt instanceof ArenaAcquisition) {
        return attempt;
      }
      need = attempt;
    }
    return new Promise((resolve, reject) => {
      const waiter: ArenaWaiter = {
        tables,
        size: resultSize,
        need,
        resolve,
        reject,
        stop: () => {},
      };
      this.#waiters.push(waiter);
      waiter.stop = onAbort(signal, () => this.#cancel(waiter));
    });
  }

  /**
   * Makes `lease` the publication of `table`. The block already holds the
   * Arrow bytes of `table` as `packet` describes them, so later acquisitions
   * of `table` read the block without copying the table. `table` must hold no
   * block. Pair with {@link release} or {@link releaseWith}.
   */
  adopt(table: Table, lease: ArenaLease, packet: ArrowArenaPacket): ArenaPublication {
    const publication = this.#publicationOf(table);
    publication.lease = lease;
    publication.packet = packet;
    this.#publications++;
    this.#publishedBytes += packet.arena.block.length;
    this.#adopted++;
    this.#link(publication);
    return publication;
  }

  /**
   * Frees the block of `publication` when no task pins it, and otherwise at
   * its last unpin. A publication without a block is left as it is.
   */
  release(publication: ArenaPublication): void {
    if (publication.lease === null) {
      return;
    }
    if (publication.pins > 0) {
      publication.releaseOnUnpin = true;
      return;
    }
    this.#free(publication);
    this.#releases++;
    this.#drain();
  }

  /**
   * Releases `publication` when `lifetime` is disposed. If `lifetime` is
   * already disposed, release occurs at the publication's last unpin.
   */
  releaseWith(publication: ArenaPublication, lifetime: DisposableStack): void {
    if (lifetime.disposed) {
      publication.releaseOnUnpin = true;
      return;
    }
    // One task can pin a publication that an earlier task of the same owner published.
    if (publication.lifetime !== lifetime) {
      publication.lifetime = lifetime;
      lifetime.defer(() => this.release(publication));
    }
  }

  /** Evicts every unpinned publication. Returns the number evicted. */
  evictUnpinned(): number {
    let evicted = 0;
    while (this.#evictOldest()) {
      evicted++;
    }
    return evicted;
  }

  stats(): ArenaPublicationsStats {
    return {
      publications: this.#publications,
      publishedBytes: this.#publishedBytes,
      pinned: this.#pinned,
      pinnedBytes: this.#pinnedBytes,
      results: this.#results,
      waiting: this.#waiters.length,
      evictions: this.#evictions,
      releases: this.#releases,
      adopted: this.#adopted,
      pins: this.#pins,
      spills: { ...this.#spills },
      resultSpills: { ...this.#resultSpills },
    };
  }

  /**
   * Serves the queue in order until its first waiter has to wait again. While
   * other tasks hold pins or result blocks, a waiter is not tried again until
   * the free bytes and the unpinned published bytes cover the block it could
   * not allocate.
   */
  #drain(): void {
    if (this.#attempting) {
      return;
    }
    while (this.#waiters.length > 0) {
      const waiter = this.#waiters[0]!;
      const arena = this.#arena;
      const available = arena.freeBytes + this.#publishedBytes - this.#pinnedBytes;
      if ((this.#pinned > 0 || this.#results > 0) && available < waiter.need) {
        return;
      }
      let attempt: ArenaAcquisition | number;
      try {
        attempt = this.#attempt(waiter.tables, waiter.size);
      } catch (error) {
        this.#dequeue(waiter);
        waiter.reject(error);
        continue;
      }
      if (!(attempt instanceof ArenaAcquisition)) {
        waiter.need = attempt;
        return;
      }
      this.#dequeue(waiter);
      waiter.resolve(attempt);
    }
  }

  #dequeue(waiter: ArenaWaiter): void {
    this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
    waiter.stop();
  }

  #cancel(waiter: ArenaWaiter): void {
    const index = this.#waiters.indexOf(waiter);
    if (index < 0) {
      return;
    }
    this.#dequeue(waiter);
    waiter.reject(abortError());
    if (index === 0) {
      this.#drain();
    }
  }

  /**
   * One attempt to acquire `tables` and a result block of `size`: pins the
   * published inputs, publishes the others in order, and allocates the result
   * block last. Returns the acquisition, or the bytes of the block that did
   * not fit after the attempt released what it took.
   */
  #attempt(tables: readonly Table[], size: ArenaResultSize): ArenaAcquisition | number {
    this.#attempting = true;
    const pinned: ArenaPublication[] = [];
    try {
      const publications = tables.map((table) => this.#publicationOf(table));
      const inputs = new Array<ArenaAcquiredInput | null>(tables.length).fill(null);
      let pinnedBytes = 0;
      const pin = (index: number, publication: ArenaPublication) => {
        this.#pin(publication);
        pinned.push(publication);
        pinnedBytes += this.#arena.blockBytes(arenaInputBlock(publication.packet!).length);
        inputs[index] = { publication };
      };
      for (let index = 0; index < tables.length; index++) {
        if (publications[index]!.lease !== null) {
          pin(index, publications[index]!);
        }
      }
      for (let index = 0; index < tables.length; index++) {
        if (inputs[index] !== null) {
          continue;
        }
        const publication = publications[index]!;
        // A table whose storage an earlier input of this attempt published.
        if (publication.lease !== null) {
          pin(index, publication);
          continue;
        }
        const outcome = this.#publish(publication, tables[index]!, pinned.length, pinnedBytes);
        if (outcome === null) {
          pin(index, publication);
        } else if (typeof outcome === 'string') {
          inputs[index] = { spill: outcome };
        } else {
          this.#unpinAll(pinned);
          return outcome.wait;
        }
      }
      // A whole power-of-two block, so that a result that grows spills once per doubling.
      const bytes = this.#arena.blockBytes(size.bytes === 0 ? pinnedBytes : size.bytes);
      const result = this.#allocateResult(bytes, pinned.length, pinnedBytes);
      if (typeof result === 'object' && 'wait' in result) {
        this.#unpinAll(pinned);
        return result.wait;
      }
      const acquired = inputs as ArenaAcquiredInput[];
      for (const input of acquired) {
        if ('spill' in input) {
          this.#spills[input.spill]++;
        }
      }
      this.#pins += pinned.length;
      if (typeof result === 'string') {
        this.#resultSpills[result]++;
        return new ArenaAcquisition(acquired, { spill: result }, size, () => {
          this.#unpinAll(pinned);
          this.#drain();
        });
      }
      const hold = this.#hold(result);
      return new ArenaAcquisition(acquired, { block: result.reference, hold }, size, () => {
        this.#unpinAll(pinned);
        hold.drop();
        // A claim of a task message can keep the block; the unpinned inputs still make room.
        this.#drain();
      });
    } catch (error) {
      this.#unpinAll(pinned);
      throw error;
    } finally {
      this.#attempting = false;
    }
  }

  #publicationOf(table: Table): ArenaPublication {
    const storage = table.storage;
    if (storage instanceof DeferredArrow) {
      if (storage.arenaPublication?.owner !== this) {
        storage.arenaPublication = new ArenaPublication(this);
      }
      return storage.arenaPublication;
    }
    let publication = this.#flechetteTables.get(storage);
    if (publication === undefined) {
      publication = new ArenaPublication(this);
      this.#flechetteTables.set(storage, publication);
    }
    return publication;
  }

  /**
   * Allocates a result block of `bytes`, evicting as needed, for the attempt
   * that holds `attemptPins` pins on blocks of `attemptBytes`. A block larger
   * than a segment, or than the bytes that blocks can take beside those
   * blocks (`SharedArena.blockBudgetBytes`), is skipped at once. A block that
   * does not fit after eviction waits while other tasks hold pins or result
   * blocks and is skipped otherwise.
   */
  #allocateResult(bytes: number, attemptPins: number, attemptBytes: number): ResultOutcome {
    const arena = this.#arena;
    if (bytes > arena.handle.segmentBytes) {
      return 'oversized';
    }
    const block = arena.blockBytes(bytes);
    if (block + attemptBytes > arena.blockBudgetBytes) {
      return 'exhausted';
    }
    let lease = arena.allocate(bytes);
    while (lease === null && this.#evictOldest()) {
      lease = arena.allocate(bytes);
    }
    if (lease !== null) {
      return lease;
    }
    return this.#pinned > attemptPins || this.#results > 0 ? { wait: block } : 'fragmented';
  }

  /**
   * The hold of a new result block on `lease`: the acquisition's claim, which
   * `drop` releases, and the claims of task messages. The last released claim
   * frees the block and serves the queue.
   */
  #hold(lease: ArenaLease): ArenaResultHold & { drop(): void } {
    this.#results++;
    let claims = 1;
    let held = true;
    const unhold = () => {
      if (held) {
        held = false;
        this.#results--;
      }
    };
    const drop = () => {
      if (--claims > 0) {
        return;
      }
      unhold();
      lease.release();
      this.#drain();
    };
    return {
      claim: () => {
        claims++;
        let released = false;
        return () => {
          if (!released) {
            released = true;
            drop();
          }
        };
      },
      take: () => {
        unhold();
        return lease.retain();
      },
      drop,
    };
  }

  /**
   * Copies `table` into a block for `publication`, evicting as needed, when
   * the attempt that holds `attemptPins` pins on blocks of `attemptBytes` can
   * take it. A block that cannot fit in the bytes that blocks can take beside
   * those blocks (`SharedArena.blockBudgetBytes`) spills at once. A block that
   * does not fit after eviction waits while other tasks hold pins or result
   * blocks and spills otherwise.
   */
  #publish(
    publication: ArenaPublication,
    table: Table,
    attemptPins: number,
    attemptBytes: number,
  ): PublishOutcome {
    const arena = this.#arena;
    let lease: ArenaLease | null = null;
    let outcome: PublishOutcome = null;
    let packet: ReturnType<Table['toArenaInput']>;
    try {
      packet = table.toArenaInput((bytes) => {
        if (bytes > arena.handle.segmentBytes) {
          outcome = 'oversized';
          return null;
        }
        const block = arena.blockBytes(bytes);
        if (block + attemptBytes > arena.blockBudgetBytes) {
          outcome = 'exhausted';
          return null;
        }
        lease = arena.allocate(bytes);
        while (lease === null && this.#evictOldest()) {
          lease = arena.allocate(bytes);
        }
        if (lease === null) {
          outcome =
            this.#pinned > attemptPins || this.#results > 0 ? { wait: block } : 'fragmented';
          return null;
        }
        return { reference: lease.reference, bytes: lease.bytes() };
      });
    } catch (error) {
      (lease as ArenaLease | null)?.release();
      throw error;
    }
    if (packet === 'unaligned') {
      return 'unaligned';
    }
    if (packet === null) {
      return outcome;
    }
    publication.lease = lease;
    publication.packet = packet;
    this.#publications++;
    this.#publishedBytes += arenaInputBlock(packet).length;
    this.#link(publication);
    return null;
  }

  /** Pins `publication`, which holds a block, and makes it the most recently pinned. */
  #pin(publication: ArenaPublication): void {
    this.#unlink(publication);
    this.#link(publication);
    if (publication.pins++ === 0) {
      this.#pinnedBytes += arenaInputBlock(publication.packet!).length;
    }
    this.#pinned++;
  }

  /** Unpins each of `pinned` once, freeing a block whose release waits for its last unpin. */
  #unpinAll(pinned: readonly ArenaPublication[]): void {
    for (const publication of pinned) {
      this.#pinned--;
      if (--publication.pins > 0) {
        continue;
      }
      this.#pinnedBytes -= arenaInputBlock(publication.packet!).length;
      if (publication.releaseOnUnpin) {
        this.#free(publication);
        this.#releases++;
      }
    }
  }

  /** Evicts the least recently pinned unpinned publication. Returns whether one was evicted. */
  #evictOldest(): boolean {
    let publication = this.#oldest;
    while (publication !== null && publication.pins > 0) {
      publication = publication.newer;
    }
    if (publication === null) {
      return false;
    }
    this.#free(publication);
    this.#evictions++;
    return true;
  }

  /** Frees the block of an unpinned `publication` that holds one. */
  #free(publication: ArenaPublication): void {
    this.#unlink(publication);
    this.#publications--;
    this.#publishedBytes -= arenaInputBlock(publication.packet!).length;
    publication.lease!.release();
    publication.lease = null;
    publication.packet = null;
    publication.lifetime = null;
    publication.releaseOnUnpin = false;
  }

  #link(publication: ArenaPublication): void {
    publication.older = this.#newest;
    publication.newer = null;
    if (this.#newest === null) {
      this.#oldest = publication;
    } else {
      this.#newest.newer = publication;
    }
    this.#newest = publication;
  }

  #unlink(publication: ArenaPublication): void {
    const { older, newer } = publication;
    if (older === null) {
      this.#oldest = newer;
    } else {
      older.newer = newer;
    }
    if (newer === null) {
      this.#newest = older;
    } else {
      newer.older = older;
    }
    publication.older = null;
    publication.newer = null;
  }
}
