import type { ASTRegion } from './ast_region.ts';

/** The chunks of one {@link ASTChunkRelease.release} call that wait for open statements. */
interface PendingChunks {
  /** The epoch that the call ended. */
  readonly epoch: number;
  readonly region: ASTRegion;
  readonly chunks: readonly number[];
}

/**
 * Decides when the chunks that a release emptied are freed. This is the
 * provisional rule of decision A9 (`dev-docs/node-asts.md`): a chunk is
 * freed when every statement AST that was open at the release has been
 * closed. A statement that an execution composed can reference a fragment
 * of such a chunk until the execution has its result.
 *
 * The unit counts open statements per epoch. A release ends the current
 * epoch, so a statement opened after it does not delay it. Opening and
 * closing a statement each change one counter.
 */
export class ASTChunkRelease {
  /** The epoch that a statement opened now belongs to. */
  #epoch = 0;
  /** The epoch of the first entry of {@link #open}. */
  #first = 0;
  /**
   * The number of open statements of each epoch from {@link #first} to
   * {@link #epoch}. It holds one entry for the current epoch and one for
   * each earlier epoch that is not older than an epoch with an open statement.
   */
  readonly #open: number[] = [0];
  /**
   * The emptied chunks of each release whose statements are still open, in
   * release order. An entry leaves when the chunks are freed.
   */
  readonly #pending: PendingChunks[] = [];

  /** Counts one statement AST as open and returns the token that {@link close} takes. */
  open(): number {
    this.#open[this.#epoch - this.#first]!++;
    return this.#epoch;
  }

  /** Counts the statement AST that {@link open} returned `token` for as closed. */
  close(token: number): void {
    this.#open[token - this.#first]!--;
    this.#drain();
  }

  /**
   * Frees `chunks`, chunk indexes of `region` that hold no live fragment,
   * once every statement AST that is open now has been closed: at once when
   * none is open.
   */
  release(region: ASTRegion, chunks: readonly number[]): void {
    if (chunks.length === 0) {
      return;
    }
    this.#pending.push({ epoch: this.#epoch, region, chunks });
    this.#epoch++;
    this.#open.push(0);
    this.#drain();
  }

  /**
   * The statement ASTs that are open now. A statement that its composer
   * never closes stays counted, and holds every chunk that a release listed
   * since the statement opened.
   */
  get openStatements(): number {
    let count = 0;
    for (const open of this.#open) {
      count += open;
    }
    return count;
  }

  #drain(): void {
    const open = this.#open;
    while (open.length > 1 && open[0] === 0) {
      open.shift();
      this.#first++;
    }
    const pending = this.#pending;
    while (pending.length > 0 && pending[0]!.epoch < this.#first) {
      const { region, chunks } = pending.shift()!;
      if (region.disposed) {
        continue;
      }
      for (const chunk of chunks) {
        // The region can write new fragments into a chunk that waits here
        // while it is the chunk the region writes into. Such a chunk is freed
        // by the later release that drops those fragments.
        if (region.live(chunk) === 0 && !this.#waits(region, chunk)) {
          region.free(chunk);
        }
      }
    }
  }

  /** Whether a release that still waits lists the chunk at index `chunk` of `region`. */
  #waits(region: ASTRegion, chunk: number): boolean {
    for (const pending of this.#pending) {
      if (pending.region === region && pending.chunks.includes(chunk)) {
        return true;
      }
    }
    return false;
  }
}
