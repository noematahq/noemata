import { flatten } from '../stream/flatten.ts';

/** Produces telemetry for a tick. The result can be an item, array, or sync or async iterable. */
type GeneratorFn<T> = (
  timestamp: number,
) =>
  | T
  | readonly T[]
  | Iterable<T>
  | AsyncIterable<T>
  | Promise<T | readonly T[] | Iterable<T> | AsyncIterable<T>>;

/** A timestamp stream with a generation rate. */
export class TickStream {
  private readonly _ticks: () => AsyncIterable<number>;
  private readonly _rate: number;

  constructor(ticks: () => AsyncIterable<number>, rate = 1) {
    this._ticks = ticks;
    this._rate = rate;
  }

  /** Returns the underlying tick sequence. */
  ticks(): AsyncIterable<number> {
    return this._ticks();
  }

  /** Sets the number of generator calls per tick. The default is 1. */
  rate(n: number): TickStream {
    return new TickStream(this._ticks, n);
  }

  /** Calls the generator `rate` times per tick and flattens the results into an async stream. */
  generator<T>(fn: GeneratorFn<T>): AsyncIterable<T> {
    const ticks = this._ticks;
    const rate = this._rate;
    return (async function* () {
      for await (const t of ticks()) {
        for (let i = 0; i < rate; i++) {
          const result = await fn(t);
          yield* flatten(result);
        }
      }
    })();
  }
}
