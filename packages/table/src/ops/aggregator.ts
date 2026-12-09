import type { DataType } from '@uwdata/flechette';

/**
 * Per-group accumulator for a {@link rollupTable} aggregation.
 *
 * `inputType` is the Arrow type the `step` expects; the rollup
 * pipeline coerces dynamic inputs (`dyn` / Variant) to this type
 * automatically, and rejects statically-incompatible inputs at
 * check time.
 */
export interface Aggregator<TInput = unknown, TState = unknown, TOutput = unknown> {
  readonly inputType: DataType;
  readonly outputType: DataType;
  init(): TState;
  step(state: TState, value: TInput | null): TState;
  finalize(state: TState): TOutput | null;
}
