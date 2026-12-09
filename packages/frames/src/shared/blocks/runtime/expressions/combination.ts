import { Subscription, type Observer, type Subscriber } from 'rxjs';
import { sourceStream, type SourceInput } from './expression_source.ts';
import type { UpdateOwner } from './switched_output.ts';
import {
  settleSource,
  type HeldComputation,
  type Settlement,
  type UpdateBatch,
} from './update_batch.ts';

/**
 * One subscription to the latest values of `sources`, which it emits as
 * `combineLatest` does, except that after its first value it holds the values
 * its sources deliver while `batch` is holding, and emits them once when the
 * batch settles it (see {@link UpdateBatch}).
 *
 * With `single`, the combination has one source and emits its values as they
 * are; otherwise it emits a new array of the latest values. Without sources,
 * it emits an empty array and completes.
 */
export class Combination implements HeldComputation {
  private readonly batch: UpdateBatch;
  private readonly owner: UpdateOwner | null;
  private readonly sources: readonly SourceInput<unknown>[];
  private readonly single: boolean;
  private readonly sink: Subscriber<unknown>;
  private readonly values: unknown[];
  private readonly seen: boolean[];
  private readonly subscription = new Subscription();
  /** The number of sources without a value. */
  private missing: number;
  /** The number of sources that have not completed. */
  private active: number;
  private emitted = false;
  /** Whether the combination holds values that it has not emitted. */
  private dirty = false;
  /** Whether every source completed while the combination held values. */
  private completing = false;
  private closed = false;
  /** The flush whose settle reached the sources of the combination. */
  private settled: Settlement | null = null;

  constructor(
    batch: UpdateBatch,
    owner: UpdateOwner | null,
    sources: readonly SourceInput<unknown>[],
    single: boolean,
    sink: Subscriber<unknown>,
  ) {
    this.batch = batch;
    this.owner = owner;
    this.sources = sources;
    this.single = single;
    this.sink = sink;
    this.values = new Array<unknown>(sources.length);
    this.seen = new Array<boolean>(sources.length).fill(false);
    this.missing = sources.length;
    this.active = sources.length;
  }

  /** Subscribes the sources, and returns the teardown of the subscription. */
  start(): () => void {
    const sources = this.sources;
    if (sources.length === 0) {
      // Unlike `combineLatest([])`, which completes without a value.
      this.emit();
      this.finish();
    }
    for (let index = 0; index < sources.length && !this.closed; index++) {
      this.subscription.add(
        sourceStream(sources[index]).subscribe(new CombinationInput(this, index)),
      );
    }
    return () => this.close();
  }

  receive(index: number, value: unknown): void {
    this.values[index] = value;
    if (!this.seen[index]) {
      this.seen[index] = true;
      this.missing--;
    }
    if (this.missing > 0 || this.closed) {
      return;
    }
    if (this.emitted && this.batch.holding) {
      if (!this.dirty) {
        this.dirty = true;
        this.batch.hold(this);
      }
      return;
    }
    this.emit();
  }

  fail(error: unknown): void {
    if (this.closed) {
      return;
    }
    this.close();
    this.sink.error(error);
  }

  end(index: number): void {
    if (this.closed) {
      return;
    }
    this.active--;
    if (!this.seen[index]) {
      this.finish();
    } else if (this.active === 0) {
      if (this.dirty) {
        this.completing = true;
      } else {
        this.finish();
      }
    }
  }

  settleTree(settlement: Settlement): void {
    this.owner?.settleRoot(settlement);
    this.settleHeld(settlement);
  }

  /** Settles the sources once per flush, then emits the held values. */
  settleHeld(settlement: Settlement): void {
    if (this.closed) {
      return;
    }
    if (this.settled !== settlement) {
      this.settled = settlement;
      for (const source of this.sources) {
        settleSource(source, settlement);
      }
    }
    if (!this.dirty || this.closed) {
      return;
    }
    this.dirty = false;
    this.emit();
    if (this.completing && !this.closed) {
      this.finish();
    }
  }

  private emit(): void {
    this.emitted = true;
    this.sink.next(this.single ? this.values[0] : this.values.slice());
  }

  private finish(): void {
    this.close();
    this.sink.complete();
  }

  private close(): void {
    this.closed = true;
    this.subscription.unsubscribe();
  }
}

/** The observer of one source of a {@link Combination}. */
class CombinationInput implements Observer<unknown> {
  private readonly owner: Combination;
  private readonly index: number;

  constructor(owner: Combination, index: number) {
    this.owner = owner;
    this.index = index;
  }

  next(value: unknown): void {
    this.owner.receive(this.index, value);
  }

  error(error: unknown): void {
    this.owner.fail(error);
  }

  complete(): void {
    this.owner.end(this.index);
  }
}
