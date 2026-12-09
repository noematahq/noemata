import { SourceStream, sourceStream, type SourceInput } from './expression_source.ts';

/**
 * One flush of an {@link UpdateBatch}. A node that settled in a flush records
 * the flush's settlement, so the flush settles the node's sources once.
 */
export class Settlement {}

/** A computation that an {@link UpdateBatch} holds until its inputs have settled. */
export interface HeldComputation {
  /**
   * Settles the root of the computation's ownership tree, then the
   * computation itself (see {@link UpdateBatch}).
   */
  settleTree(settlement: Settlement): void;
}

/**
 * Applies the inputs that one update changes before the computations that
 * depend on them run.
 *
 * - {@link run} runs a change, such as `ExpressionSlot.set` running an
 *   instance's `next` or a row refresh setting its bindings. A `run` inside
 *   another `run` of the same batch, or inside its flush, joins it.
 * - While a change or the flush runs, a computation that has emitted and
 *   receives a new input value keeps the value and calls {@link hold} instead
 *   of computing. Computations are stage streams and the combinations of row
 *   scopes. Sources such as slots, context bindings, and subjects still deliver
 *   their values immediately.
 * - When the outermost `run` returns, the batch flushes: for each held
 *   computation, it settles the root output of the computation's ownership
 *   tree, then the computation. Settling a node settles its known sources
 *   first: a stage settles each source, a `SwitchedOutput` the source it
 *   follows, and a context value its current source. A held computation then
 *   computes once from its latest input values. A switching stage settles the
 *   source it selected after selecting it, so a branch that the switch leaves
 *   is not computed.
 * - A computation whose input is an observable without a known source, such
 *   as an rxjs `pipe` over a stage, is ordered only by its own settle.
 *
 * Every environment derived from the same root shares one batch. The hooks
 * scopes of every block in an engine share the engine's batch.
 */
export class UpdateBatch {
  private depth = 0;
  private settlement: Settlement | null = null;
  private held: HeldComputation[] = [];

  /** Whether a change or the flush is running, during which computations hold new values. */
  get holding(): boolean {
    return this.depth > 0 || this.settlement !== null;
  }

  /** Runs `change`, and flushes the batch when no other `run` or flush is running. */
  run(change: () => void): void {
    this.depth++;
    try {
      change();
    } finally {
      this.depth--;
      if (this.depth === 0 && this.settlement === null && this.held.length > 0) {
        this.flush();
      }
    }
  }

  /** Records `computation` as holding a value until the flush. */
  hold(computation: HeldComputation): void {
    this.held.push(computation);
  }

  private flush(): void {
    const settlement = new Settlement();
    this.settlement = settlement;
    const held = this.held;
    try {
      // Computations held during the flush are appended and settled in turn.
      for (let index = 0; index < held.length; index++) {
        held[index].settleTree(settlement);
      }
    } finally {
      this.held = [];
      this.settlement = null;
    }
  }
}

/** Settles `input` when it is a {@link SourceStream} or an `ExpressionSource` whose `output$` is one. */
export function settleSource(input: SourceInput<unknown>, settlement: Settlement): void {
  const stream = sourceStream(input);
  if (stream instanceof SourceStream) {
    stream.settleHeld(settlement);
  }
}
