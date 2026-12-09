import { ASTSyncError } from './ast_errors.ts';
import { AST_CHUNK_HEADER, ASTRegion } from './ast_region.ts';
import {
  AST_ABSENT_CHUNK_GENERATION,
  AST_REGION_KEPT,
  AST_REGION_SHARED,
  AST_REGION_STATE_VALUES,
  AST_SYNC_BUFFERS,
  AST_SYNC_CHUNK_VALUES,
  AST_SYNC_NONE,
  AST_SYNC_WORDS,
} from './ast_region_sync.ts';
import { AST_CHUNK_SHIFT } from './ast_words.ts';

/** A kept region that a holder has, with the owner's free point and write point at the last sync of a plain copy. */
class HeldRegion {
  readonly region: ASTRegion;
  freePoint = 0;
  writePoint = 0;

  constructor(region: ASTRegion) {
    this.region = region;
  }
}

/**
 * One worker's view of the AST regions of the calling thread, which owns
 * them (`ast_region_sync.ts`). A shared region is adopted with the owner's
 * buffers, and its chunk generations are read in place. A plain region is a
 * copy that the holder brings to the owner's state from the words each sync
 * carries. A sync adds chunks and words to the view the holder has, so the
 * strings a chunk has decoded stay with it. The holder creates no region of
 * its own: every view has the ID that the owner gave its region.
 *
 * The holder keeps each kept region from the `syncRegions` control that
 * first carries it ({@link applySync}) until the `disposeRegions` control of
 * the region ({@link applyDisposals}), for as long as the holder lives. A
 * region that is not kept is adopted for one task and returned to
 * {@link release} when the task ends; its plain copy takes the bytes of the
 * words and the strings in use, and the copy of a kept region takes the
 * bytes of the owner's chunks.
 */
export class ASTRegionHolder {
  /** The kept regions that the holder has, by region ID; a disposal control removes one. */
  readonly #held = new Map<number, HeldRegion>();
  /** The index after the regions that the last {@link receive} read. */
  end = 0;

  /**
   * Applies the syncs of the regions run at `at` of `values`, which the
   * sender made for the state of this holder's views.
   *
   * @throws ASTSyncError when the values do not have the layout of a
   * regions run, when a region of the run is not kept, or when a sync is
   * made for another state than the holder's. The holder then changed
   * nothing, except for a sync whose chunk does not fit its copy: the
   * holder then dropped its view of that region.
   */
  applySync(values: readonly unknown[], at: number): void {
    const end = check(values, at);
    const count = values[at] as number;
    let cursor = at + 1;
    const syncs: [HeldRegion | null, number][] = [];
    for (let index = 0; index < count; index++) {
      const id = values[cursor] as number;
      const flags = values[cursor + 1] as number;
      if ((flags & AST_REGION_KEPT) === 0 || values[cursor + 5] === AST_SYNC_NONE) {
        throw new ASTSyncError(`region ${id} of a region sync is not a kept region with a sync`);
      }
      const shared = (flags & AST_REGION_SHARED) !== 0;
      const held = this.#held.get(id) ?? null;
      const sync = cursor + AST_REGION_STATE_VALUES;
      const fromIndexes = values[sync] as number;
      const fromFreePoint = shared ? 0 : (values[sync + 1] as number);
      const fromWritePoint = shared ? 0 : (values[sync + 2] as number);
      const state =
        held === null
          ? [0, 0, 0]
          : [held.region.indexCount, shared ? 0 : held.freePoint, shared ? 0 : held.writePoint];
      if (state[0] !== fromIndexes || state[1] !== fromFreePoint || state[2] !== fromWritePoint) {
        throw new ASTSyncError(
          `the sync of region ${id} is made for the state ${fromIndexes}, ${fromFreePoint}, ${fromWritePoint} of a view in the state ${state.join(', ')}`,
        );
      }
      syncs.push([held, cursor]);
      cursor = regionEnd(values, cursor);
    }
    for (const [found, start] of syncs) {
      const id = values[start] as number;
      const shared = ((values[start + 1] as number) & AST_REGION_SHARED) !== 0;
      const next = regionEnd(values, start);
      const items = start + AST_REGION_STATE_VALUES + (shared ? 2 : 4);
      let held = found;
      if (held === null) {
        held = new HeldRegion(ASTRegion.adoptEmpty(id, shared, true));
        this.#held.set(id, held);
      }
      if (shared) {
        for (let item = items; item < next; item++) {
          held.region.adoptChunk(values[item] as ArrayBufferLike);
        }
        continue;
      }
      try {
        applyWords(held.region, values, items, next, values[start + 2] as number);
      } catch (error) {
        // The copy holds a part of the sync, so the holder drops it.
        held.region[Symbol.dispose]();
        this.#held.delete(id);
        throw error;
      }
      held.freePoint = values[start + 3] as number;
      held.writePoint = values[start + 4] as number;
    }
    if (cursor !== end) {
      throw new ASTSyncError('a region sync ends before its message');
    }
  }

  /**
   * Drops the views of the kept regions `ids` and returns the IDs of those
   * that the holder had. A reader drops what it keeps for them.
   */
  applyDisposals(ids: readonly number[]): number[] {
    const dropped: number[] = [];
    for (const id of ids) {
      const held = this.#held.get(id);
      if (held !== undefined) {
        held.region[Symbol.dispose]();
        this.#held.delete(id);
        dropped.push(id);
      }
    }
    return dropped;
  }

  /**
   * Reads the regions run of a task at `at` of `values` and returns the
   * regions in the task's order: the held view of each kept region, and a
   * view of each other region, which the task carries whole.
   *
   * @throws ASTSyncError when the values do not have the layout of a
   * regions run, or when the holder lacks a kept region of the task or
   * holds it in a state before the task's. The holder then changed nothing.
   */
  receive(values: readonly unknown[], at: number): ASTRegion[] {
    this.end = check(values, at);
    const count = values[at] as number;
    const regions = new Array<ASTRegion>(count);
    let cursor = at + 1;
    for (let index = 0; index < count; index++) {
      const id = values[cursor] as number;
      const flags = values[cursor + 1] as number;
      const kept = (flags & AST_REGION_KEPT) !== 0;
      const shared = (flags & AST_REGION_SHARED) !== 0;
      const next = regionEnd(values, cursor);
      if (kept) {
        const held = this.#held.get(id);
        if (
          held === undefined ||
          !atOrAfter(
            held,
            shared,
            values[cursor + 2] as number,
            values[cursor + 3] as number,
            values[cursor + 4] as number,
          )
        ) {
          this.release(regions);
          throw new ASTSyncError(`the view of region ${id} is not in the state its task names`);
        }
        regions[index] = held.region;
      } else {
        regions[index] = this.#adopt(values, cursor, next, id, shared);
      }
      cursor = next;
    }
    return regions;
  }

  /** A view of the region at `at` of `values` that is not kept, from the sync that carries it whole. */
  #adopt(
    values: readonly unknown[],
    at: number,
    next: number,
    id: number,
    shared: boolean,
  ): ASTRegion {
    const region = ASTRegion.adoptEmpty(id, shared, false);
    const items = at + AST_REGION_STATE_VALUES + (shared ? 2 : 4);
    if (shared) {
      for (let item = items; item < next; item++) {
        region.adoptChunk(values[item] as ArrayBufferLike);
      }
      return region;
    }
    applyWords(region, values, items, next, values[at + 2] as number);
    return region;
  }

  /** Drops the views of the regions of `regions` that are not kept, when their task ends. */
  release(regions: readonly (ASTRegion | undefined)[]): void {
    for (const region of regions) {
      if (region !== undefined && !region.kept) {
        region[Symbol.dispose]();
      }
    }
  }
}

/**
 * Whether the view `held` is in the state of the owner's `indexCount`,
 * `freePoint` and `writePoint` or in a later one. The index count and the
 * free point of a region only grow, and the write point grows while both
 * stay. A shared view reads words in place, so its index count decides.
 */
function atOrAfter(
  held: HeldRegion,
  shared: boolean,
  indexCount: number,
  freePoint: number,
  writePoint: number,
): boolean {
  const heldIndexes = held.region.indexCount;
  if (shared) {
    return heldIndexes >= indexCount;
  }
  if (heldIndexes < indexCount || held.freePoint < freePoint) {
    return false;
  }
  return heldIndexes > indexCount || held.freePoint > freePoint || held.writePoint >= writePoint;
}

/**
 * Throws `ASTSyncError` when the values at `at` of `values` do not have the
 * layout of a regions run, and returns the index after the run.
 */
function check(values: readonly unknown[], at: number): number {
  let cursor = at + 1;
  const regions = count(values, at, 'number of regions');
  for (let index = 0; index < regions; index++) {
    for (let value = 0; value < AST_REGION_STATE_VALUES; value++) {
      count(values, cursor + value, 'state of a region');
    }
    const kind = values[cursor + 5] as number;
    if (kind > AST_SYNC_WORDS) {
      throw new ASTSyncError(`a region has a sync of the unknown kind ${kind}`);
    }
    const flags = values[cursor + 1] as number;
    const shared = (flags & AST_REGION_SHARED) !== 0;
    if (kind === AST_SYNC_NONE) {
      if ((flags & AST_REGION_KEPT) === 0) {
        throw new ASTSyncError('a region that is not kept has no sync');
      }
    } else {
      if ((kind === AST_SYNC_BUFFERS) !== shared) {
        throw new ASTSyncError('the sync of a region is not of the kind of its buffers');
      }
      const sync = cursor + AST_REGION_STATE_VALUES;
      for (let value = sync; value < sync + (shared ? 2 : 4); value++) {
        count(values, value, 'state of a sync');
      }
    }
    cursor = regionEnd(values, cursor);
  }
  if (cursor > values.length) {
    throw new ASTSyncError('a regions run ends after its message');
  }
  return cursor;
}

/** The value at `at` of `values`, which is a count: an integer that is not negative. */
function count(values: readonly unknown[], at: number, name: string): number {
  const value = values[at];
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new ASTSyncError(`the ${name} is ${String(value)}`);
  }
  return value as number;
}

/** The index after the region at `at` of `values`, with its sync. */
function regionEnd(values: readonly unknown[], at: number): number {
  const sync = at + AST_REGION_STATE_VALUES;
  if (values[at + 5] === AST_SYNC_NONE) {
    return sync;
  }
  const shared = ((values[at + 1] as number) & AST_REGION_SHARED) !== 0;
  const items = sync + (shared ? 2 : 4);
  return items + (values[items - 1] as number) * (shared ? 1 : AST_SYNC_CHUNK_VALUES);
}

/** The buffer of a chunk that holds no string and no fragment and that no fragment handle names. */
function absentChunk(): ArrayBuffer {
  const words = new Int32Array(AST_CHUNK_HEADER.words);
  words[AST_CHUNK_HEADER.generation] = AST_ABSENT_CHUNK_GENERATION;
  words[AST_CHUNK_HEADER.used] = AST_CHUNK_HEADER.words;
  return words.buffer;
}

/**
 * Writes the chunks of a words sync, at `values[from]` to `values[to]`,
 * into the copy `region` of a region with `indexCount` chunk indexes. A
 * chunk index that the sync leaves out and the copy lacks gets a
 * header-only chunk.
 */
function applyWords(
  region: ASTRegion,
  values: readonly unknown[],
  from: number,
  to: number,
  indexCount: number,
): void {
  for (let at = from; at < to; at += AST_SYNC_CHUNK_VALUES) {
    const index = values[at] as number;
    const generation = values[at + 3] as number;
    const used = values[at + 4] as number;
    const strings = values[at + 5] as number;
    const toStrings = values[at + 6] as number;
    const words = values[at + 7];
    if (!(words instanceof Int32Array)) {
      throw new ASTSyncError('a chunk of a sync carries no words');
    }
    let chunk;
    if (index < region.indexCount) {
      chunk = region.chunkAt(index << AST_CHUNK_SHIFT);
    } else {
      if (index > region.indexCount) {
        region.adoptChunk(absentChunk(), index - region.indexCount);
      }
      chunk = region.adoptChunk(
        new ArrayBuffer(count(values, at + 2, 'size of a chunk')),
        count(values, at + 1, 'number of indexes of a chunk'),
      );
    }
    if (used + words.length + strings > chunk.words.length) {
      throw new ASTSyncError(`chunk ${index} of a sync carries more words than its copy takes`);
    }
    chunk.receive(generation, used, strings, toStrings, words);
  }
  if (region.indexCount < indexCount) {
    region.adoptChunk(absentChunk(), indexCount - region.indexCount);
  }
}
