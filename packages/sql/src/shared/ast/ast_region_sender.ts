import { onAbort } from '@noemata/std/abort.ts';
import { ASTRegionDisposedError } from './ast_errors.ts';
import { AST_REGIONS_FINGERPRINT } from './ast_format.ts';
import { AST_CHUNK_HEADER, type ASTChunk, type ASTRegion } from './ast_region.ts';
import {
  AST_DISPOSE_REGIONS,
  AST_FREE_CHUNKS,
  AST_FREED_CHUNK_VALUES,
  AST_REGION_KEPT,
  AST_REGION_SHARED,
  AST_SYNC_BUFFERS,
  AST_SYNC_NONE,
  AST_SYNC_REGIONS,
  AST_SYNC_WORDS,
} from './ast_region_sync.ts';
import { AST_CHUNK_SHIFT, AST_CHUNK_SPAN } from './ast_words.ts';

/**
 * One worker as the sender posts to it, which is the `WorkerChannel` that
 * the pool hands to a task's `dispatch`.
 */
export interface ASTRegionChannel {
  /** Aborted when the worker ends. */
  readonly signal: AbortSignal;
  /** Runs a control in the worker before every task that the pool starts there after the call. */
  post(name: string, value: unknown, transferList: readonly ArrayBuffer[]): void;
}

/**
 * The state of a worker's view of a kept region, as the sender's last
 * control brought it: the index count, free point and write point of the
 * owner at that control, the number of chunks, and the generation, the words
 * in use and the strings of each chunk of a plain copy. A shared view has
 * no chunks.
 */
type HeldState = readonly number[];

/** The values of a chunk in a {@link HeldState}. */
const HELD_CHUNK_VALUES = 3;

/** What one worker holds of the kept regions, and the removal of the sender's listener on its channel. */
interface WorkerRegions {
  /** The state of each kept region that the worker holds, by region ID. */
  readonly states: Map<number, HeldState>;
  /**
   * The chunks that kept regions the worker holds freed since the last
   * `freeChunks` control to the worker, {@link AST_FREED_CHUNK_VALUES}
   * values each and each chunk once. The next dispatch to the worker or the
   * flush in the microtask after the free, whichever runs first, posts them
   * in one `freeChunks` control.
   */
  readonly freed: number[];
  readonly stop: () => void;
}

/** The sender's subscriptions to the disposal and to the chunk frees of one kept region. */
class RegionSubscription implements Disposable {
  readonly #disposal: Disposable;
  readonly #frees: Disposable;

  constructor(disposal: Disposable, frees: Disposable) {
    this.#disposal = disposal;
    this.#frees = frees;
  }

  [Symbol.dispose](): void {
    this.#disposal[Symbol.dispose]();
    this.#frees[Symbol.dispose]();
  }
}

/**
 * The owner's side of the transport of AST regions to the workers of one
 * pool (`ast_region_sync.ts`). A pool has one sender, which every task that
 * carries regions encodes with and dispatches through.
 *
 * A task carries the states of its kept regions and every other region
 * whole ({@link append}). When the pool starts the task on a worker,
 * {@link dispatch} posts one `syncRegions` control to that worker that
 * brings each kept region of the task to the region's current state, unless
 * the worker holds every one in that state already. Controls run in the
 * worker in the order they were posted and before every later task, so the
 * state the sender records for a worker is the state of the worker's view.
 * At the disposal of a kept region the sender posts a `disposeRegions`
 * control to each worker that holds the region. A chunk that a kept region
 * frees is noted for each worker that holds the region, so the worker drops
 * what it keeps for the chunk. A dispatch to the worker posts the noted
 * chunks in one `freeChunks` control before its sync. A microtask flush posts
 * frees to workers that received no dispatch after the free. Each worker
 * receives all chunks freed in one synchronous pass in one control. When a
 * later dispatch syncs a reused chunk index, it posts the pending free first
 * so the worker drops the old values before reading the new generation.
 *
 * It keeps these values, all of them released by an event:
 *
 * - `#workers`: for each live worker that a dispatch reached, by its
 *   channel, the state of each kept region that the worker holds, by region
 *   ID. Bounded by the live workers of the pool and the live kept regions
 *   that their tasks named. A worker's entry is removed when its channel's
 *   signal is aborted, and a region's state when the region is disposed.
 *   The entry's freed chunks are bounded by the chunk indexes of the live
 *   kept regions the worker holds; the next dispatch to the worker or the
 *   flush after the free empties them, and the disposal of a region removes
 *   its chunks.
 * - `#subscriptions`: the sender's subscription to the disposal and to the
 *   chunk frees of each kept region that a dispatch sent
 *   (`ASTRegion.onDispose`, `ASTRegion.onFree`), by region ID.
 *   Bounded by the live kept regions that dispatches sent; removed at the
 *   disposal of the region.
 *
 * The owner of the sender disposes it when the pool ends, which removes its
 * subscriptions and its listeners on the channels, so neither a region nor
 * a channel that outlives the pool holds the sender.
 */
export class ASTRegionSender implements Disposable {
  readonly #workers = new Map<ASTRegionChannel, WorkerRegions>();
  readonly #subscriptions = new Map<number, RegionSubscription>();
  /** Whether a flush of the noted chunk frees is queued as a microtask. */
  #flushScheduled = false;
  readonly #flush = (): void => {
    this.#flushScheduled = false;
    for (const [channel, worker] of this.#workers) {
      if (worker.freed.length > 0) {
        channel.post(AST_FREE_CHUNKS, worker.freed.splice(0), []);
      }
    }
  };

  /**
   * Appends the regions run of a task with `listed` to `message`: the state
   * of each kept region and every chunk of each other region, and to
   * `transferList` the buffers of the copies that `message` owns. A region
   * that `listed` names more than once is appended once.
   *
   * @throws ASTRegionDisposedError when a region of `listed` is disposed.
   */
  append(message: unknown[], transferList: ArrayBuffer[], listed: readonly ASTRegion[]): void {
    const regions = distinct(listed);
    refuseDisposed(regions);
    message.push(regions.length);
    for (const region of regions) {
      appendState(message, region);
      if (region.kept) {
        message.push(AST_SYNC_NONE);
      } else {
        appendSync(message, transferList, region, null);
      }
    }
  }

  /**
   * Brings the worker of `channel` to the current state of each kept region
   * of `listed`: posts one `syncRegions` control with what the worker lacks
   * of each region that it does not hold in that state, or nothing when it
   * holds every one. Before the sync it posts the chunks that kept regions
   * of the worker freed and that no earlier control named, in one
   * `freeChunks` control. The pool calls it synchronously before it sends a task with
   * `listed` to that worker.
   *
   * @throws ASTRegionDisposedError when a region of `listed` was disposed
   * since the task was encoded.
   */
  dispatch(listed: readonly ASTRegion[], channel: ASTRegionChannel): void {
    const regions = distinct(listed);
    refuseDisposed(regions);
    if (channel.signal.aborted) {
      return;
    }
    const worker = this.#workers.get(channel);
    if (worker !== undefined && worker.freed.length > 0) {
      channel.post(AST_FREE_CHUNKS, worker.freed.splice(0), []);
    }
    const message: unknown[] = [AST_REGIONS_FINGERPRINT, 0];
    const transferList: ArrayBuffer[] = [];
    const synced: ASTRegion[] = [];
    for (const region of regions) {
      if (!region.kept) {
        continue;
      }
      const held = worker?.states.get(region.id);
      if (held !== undefined && inState(held, region)) {
        continue;
      }
      appendState(message, region);
      appendSync(message, transferList, region, held ?? null);
      synced.push(region);
    }
    if (synced.length === 0) {
      return;
    }
    message[1] = synced.length;
    channel.post(AST_SYNC_REGIONS, message, transferList);
    const states = worker?.states ?? this.#watch(channel);
    for (const region of synced) {
      states.set(region.id, heldState(region));
      this.#subscribe(region);
    }
  }

  /** Adds the entry of the worker of `channel`, which the abort of the channel's signal removes. */
  #watch(channel: ASTRegionChannel): Map<number, HeldState> {
    const states = new Map<number, HeldState>();
    const stop = onAbort(channel.signal, () => this.#workers.delete(channel));
    this.#workers.set(channel, { states, freed: [], stop });
    return states;
  }

  /**
   * Subscribes to the disposal of `region`, which posts the disposal to each
   * worker that holds it, and to its chunk frees, which it notes for each
   * worker that holds it and posts in a flush that it queues as a
   * microtask.
   */
  #subscribe(region: ASTRegion): void {
    const { id } = region;
    if (this.#subscriptions.has(id)) {
      return;
    }
    const disposal = region.onDispose(() => {
      this.#subscriptions.delete(id);
      for (const [channel, worker] of this.#workers) {
        if (worker.states.delete(id)) {
          removeFreed(worker.freed, id);
          channel.post(AST_DISPOSE_REGIONS, [id], []);
        }
      }
    });
    const frees = region.onFree((chunk, indexes) => {
      let noted = false;
      for (const worker of this.#workers.values()) {
        if (worker.states.has(id)) {
          noteFreed(worker.freed, id, chunk, indexes);
          noted = true;
        }
      }
      if (noted && !this.#flushScheduled) {
        this.#flushScheduled = true;
        queueMicrotask(this.#flush);
      }
    });
    this.#subscriptions.set(id, new RegionSubscription(disposal, frees));
  }

  /**
   * Removes the sender's subscriptions to the regions it sent and its
   * listeners on the channels of the workers. The owner calls it when the
   * pool ended, and sends nothing with the sender afterwards. A flush that
   * is queued at the disposal finds no worker and posts nothing.
   */
  [Symbol.dispose](): void {
    for (const subscription of this.#subscriptions.values()) {
      subscription[Symbol.dispose]();
    }
    this.#subscriptions.clear();
    for (const { stop } of this.#workers.values()) {
      stop();
    }
    this.#workers.clear();
  }
}

/** Adds the chunk at index `chunk` of region `region` to `freed`, unless `freed` names it already. */
function noteFreed(freed: number[], region: number, chunk: number, indexes: number): void {
  for (let at = 0; at < freed.length; at += AST_FREED_CHUNK_VALUES) {
    if (freed[at] === region && freed[at + 1] === chunk) {
      return;
    }
  }
  freed.push(region, chunk, indexes);
}

/** Removes the chunks of region `region` from `freed`. */
function removeFreed(freed: number[], region: number): void {
  let kept = 0;
  for (let at = 0; at < freed.length; at += AST_FREED_CHUNK_VALUES) {
    if (freed[at] !== region) {
      freed[kept++] = freed[at]!;
      freed[kept++] = freed[at + 1]!;
      freed[kept++] = freed[at + 2]!;
    }
  }
  freed.length = kept;
}

/** `regions` without the later entries of a region that it lists more than once. */
function distinct(regions: readonly ASTRegion[]): readonly ASTRegion[] {
  for (let index = 1; index < regions.length; index++) {
    if (regions.indexOf(regions[index]!) !== index) {
      return [...new Set(regions)];
    }
  }
  return regions;
}

function refuseDisposed(regions: readonly ASTRegion[]): void {
  for (const region of regions) {
    if (region.disposed) {
      throw new ASTRegionDisposedError(region.id);
    }
  }
}

/** Appends the ID, the flags and the three points of `region`. */
function appendState(message: unknown[], region: ASTRegion): void {
  message.push(
    region.id,
    (region.kept ? AST_REGION_KEPT : 0) | (region.shared ? AST_REGION_SHARED : 0),
    region.indexCount,
    region.freePoint,
    region.writePoint,
  );
}

/**
 * Whether a view in the state `held` reads `region` as it is. A view of a
 * shared region reads the words in place, so it lacks only chunks.
 */
function inState(held: HeldState, region: ASTRegion): boolean {
  return (
    held[0] === region.indexCount &&
    (region.shared || (held[1] === region.freePoint && held[2] === region.writePoint))
  );
}

/** The state of a view that a sync of `region` in its current state brings the view to. */
function heldState(region: ASTRegion): HeldState {
  const state = [region.indexCount, region.freePoint, region.writePoint, 0];
  if (region.shared) {
    return state;
  }
  for (let index = 0; index < region.indexCount; index++) {
    const chunk = region.chunkAt(index << AST_CHUNK_SHIFT);
    if (chunk.index === index) {
      state.push(chunk.generation, chunk.used, chunk.strings);
      state[3]!++;
    }
  }
  return state;
}

/** The number of chunk indexes that `chunk` takes. */
function indexesOf(chunk: ASTChunk): number {
  return Math.ceil(chunk.words.length / AST_CHUNK_SPAN);
}

/**
 * Appends what a view in the state `held` lacks of `region`; `held` is
 * `null` for a worker without the region, which receives every chunk.
 */
function appendSync(
  message: unknown[],
  transferList: ArrayBuffer[],
  region: ASTRegion,
  held: HeldState | null,
): void {
  const heldIndexes = held === null ? 0 : held[0]!;
  const indexCount = region.indexCount;
  if (region.shared) {
    message.push(AST_SYNC_BUFFERS, heldIndexes);
    const count = message.push(0) - 1;
    for (let index = heldIndexes; index < indexCount; index++) {
      const chunk = region.chunkAt(index << AST_CHUNK_SHIFT);
      if (chunk.index === index) {
        message.push(chunk.buffer);
      }
    }
    message[count] = message.length - count - 1;
    return;
  }
  message.push(
    AST_SYNC_WORDS,
    heldIndexes,
    held === null ? 0 : held[1]!,
    held === null ? 0 : held[2]!,
  );
  const count = message.push(0) - 1;
  const empty = AST_CHUNK_HEADER.words;
  let chunks = 0;
  let at = 4;
  for (let index = 0; index < indexCount; index++) {
    const chunk = region.chunkAt(index << AST_CHUNK_SHIFT);
    if (chunk.index !== index) {
      continue;
    }
    // The copy of a run or a render lasts one task, and a chunk without a word in use holds nothing the task reads.
    if (!region.kept && chunk.used === empty) {
      continue;
    }
    // The view's copy is empty when it lacks the chunk or the region freed the chunk since.
    let used: number = empty;
    let strings = 0;
    if (index < heldIndexes) {
      const current = held![at] === chunk.generation;
      if (current) {
        used = held![at + 1]!;
        strings = held![at + 2]!;
      }
      at += HELD_CHUNK_VALUES;
      if (current && used === chunk.used) {
        continue;
      }
    }
    const words = chunk.since(used, strings);
    transferList.push(words.buffer);
    message.push(
      index,
      indexesOf(chunk),
      region.kept ? chunk.buffer.byteLength : (empty + words.length) * 4,
      chunk.generation,
      used,
      strings,
      chunk.strings,
      words,
    );
    chunks++;
  }
  message[count] = chunks;
}
