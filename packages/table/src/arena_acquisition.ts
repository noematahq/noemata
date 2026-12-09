import type { ArenaPublication } from './arena_publications.ts';
import type { ArenaReference } from './arena_reader.ts';
import type { ArenaResultSize } from './arena_result_size.ts';
import type { ArenaLease } from './shared_arena.ts';
import { SharedArenaError } from './shared_arena_errors.ts';

/**
 * Why an input table travels outside the arena: its columns' batches have
 * different boundaries (`unaligned`), it is larger than one segment
 * (`oversized`), its block and the task's other inputs exceed the bytes
 * available for blocks (`SharedArena.blockBudgetBytes`; `exhausted`), or no
 * free block was large enough while no other task held arena memory
 * (`fragmented`).
 */
export type ArenaInputSpill = 'unaligned' | 'oversized' | 'exhausted' | 'fragmented';

/**
 * Why a task has no result block: the block is larger than one segment
 * (`oversized`), it and the task's inputs exceed the bytes available for
 * blocks (`SharedArena.blockBudgetBytes`; `exhausted`), or no free block was
 * large enough while no other task held arena memory (`fragmented`).
 */
export type ArenaResultSpill = 'oversized' | 'exhausted' | 'fragmented';

/** One input of an {@link ArenaAcquisition}: its pinned publication, or why it was spilled. */
export type ArenaAcquiredInput = { publication: ArenaPublication } | { spill: ArenaInputSpill };

/** The result block of an {@link ArenaAcquisition}, or why the task has none. */
export type ArenaAcquiredResult = { block: ArenaReference } | { spill: ArenaResultSpill };

/** How `ArenaPublications` holds the result block of one acquisition. */
export interface ArenaResultHold {
  /** Keeps the block allocated until the returned function is called; repeated calls of it are ignored. */
  claim(): () => void;
  /** A lease of the caller's on the block; the block no longer counts as held by the task. */
  take(): ArenaLease;
}

/**
 * The inputs and the result block of one task, acquired together with
 * `ArenaPublications.acquire`. Each publication stays pinned, so its block
 * is neither evicted nor freed, and the result block stays allocated, until
 * {@link release} and the release of every claim ({@link claimResult}).
 */
export class ArenaAcquisition {
  /** One entry per table passed to `acquire`, in the same order. */
  readonly inputs: readonly ArenaAcquiredInput[];
  /** The block that the task writes its result into, or why there is none. */
  readonly result: ArenaAcquiredResult;
  /**
   * The size that sized {@link result}, which the task's decoding updates:
   * the statement's own, or the one that `ArenaPublications` keeps for every
   * task without one.
   */
  readonly size: ArenaResultSize;
  readonly #hold: ArenaResultHold | null;
  #taken = false;
  #release: (() => void) | null;

  constructor(
    inputs: readonly ArenaAcquiredInput[],
    result: { block: ArenaReference; hold: ArenaResultHold } | { spill: ArenaResultSpill },
    size: ArenaResultSize,
    release: () => void,
  ) {
    this.inputs = inputs;
    this.result = 'spill' in result ? result : { block: result.block };
    this.#hold = 'spill' in result ? null : result.hold;
    this.size = size;
    this.#release = release;
  }

  /**
   * Keeps the result block allocated until the returned function is called,
   * also after {@link release}. A task message that names the block holds a
   * claim until the worker can no longer write into it. Returns `null` when
   * the task has no result block.
   */
  claimResult(): (() => void) | null {
    return this.#hold?.claim() ?? null;
  }

  /**
   * Moves the result block to a lease of the caller, such as the publication
   * of the result table. Throws {@link SharedArenaError} when the task has no
   * result block or it was taken.
   */
  takeResult(): ArenaLease {
    if (this.#hold === null || this.#taken) {
      throw new SharedArenaError('The acquisition holds no result block');
    }
    this.#taken = true;
    return this.#hold.take();
  }

  /**
   * Unpins every publication of {@link inputs} and releases the
   * acquisition's claim on the result block. Repeated calls are ignored.
   */
  release(): void {
    const release = this.#release;
    if (release === null) {
      return;
    }
    this.#release = null;
    release();
  }

  /** Calls {@link release}. */
  [Symbol.dispose](): void {
    this.release();
  }
}
