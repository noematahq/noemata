import { bool, float64, int64 } from '@uwdata/flechette';
import type { Aggregator } from '@noemata/table/ops/aggregator.ts';

/**
 * Bundled aggregators. Numeric aggregators expect `Float64`; the
 * rollup pipeline inserts implicit coercion when the input is
 * dynamically typed (`dyn` / `Variant`), and rejects statically
 * incompatible inputs at check time.
 *
 * Null handling is SQL-aligned: nulls are skipped (they don't
 * contribute to count, sum, mean, min, max, first, last, any, all).
 */

export const sum: Aggregator<number, number, number> = {
  inputType: float64(),
  outputType: float64(),
  init: () => 0,
  step: (s, v) => (v == null ? s : s + (v as number)),
  finalize: (s) => s,
};

export const count: Aggregator<unknown, number, bigint> = {
  inputType: float64(), // input type ignored — count counts non-null cells of anything
  outputType: int64(),
  init: () => 0,
  step: (s, v) => (v == null ? s : s + 1),
  finalize: (s) => BigInt(s),
};

export const mean: Aggregator<number, { sum: number; n: number }, number | null> = {
  inputType: float64(),
  outputType: float64(),
  init: () => ({ sum: 0, n: 0 }),
  step: (s, v) => (v == null ? s : { sum: s.sum + (v as number), n: s.n + 1 }),
  finalize: (s) => (s.n === 0 ? null : s.sum / s.n),
};

export const min: Aggregator<number, number | null, number | null> = {
  inputType: float64(),
  outputType: float64(),
  init: () => null,
  step: (s, v) => {
    if (v == null) return s;
    const n = v as number;
    return s === null || n < s ? n : s;
  },
  finalize: (s) => s,
};

export const max: Aggregator<number, number | null, number | null> = {
  inputType: float64(),
  outputType: float64(),
  init: () => null,
  step: (s, v) => {
    if (v == null) return s;
    const n = v as number;
    return s === null || n > s ? n : s;
  },
  finalize: (s) => s,
};

export function first<T = unknown>(
  inputType: Aggregator['inputType'] = float64(),
): Aggregator<T, { v: T | null; set: boolean }, T | null> {
  return {
    inputType,
    outputType: inputType,
    init: () => ({ v: null, set: false }),
    step: (s, v) => (s.set || v == null ? s : { v, set: true }),
    finalize: (s) => s.v,
  };
}

export function last<T = unknown>(
  inputType: Aggregator['inputType'] = float64(),
): Aggregator<T, T | null, T | null> {
  return {
    inputType,
    outputType: inputType,
    init: () => null,
    step: (s, v) => (v == null ? s : v),
    finalize: (s) => s,
  };
}

export const any: Aggregator<boolean, boolean, boolean> = {
  inputType: bool(),
  outputType: bool(),
  init: () => false,
  step: (s, v) => s || v === true,
  finalize: (s) => s,
};

export const all: Aggregator<boolean, boolean | null, boolean> = {
  inputType: bool(),
  outputType: bool(),
  init: () => null,
  step: (s, v) => {
    if (v == null) return s;
    if (s === null) return v === true;
    return s && v === true;
  },
  finalize: (s) => (s === null ? true : s),
};

/**
 * `countIf` counts cells where the (pre-coerced) value is truthy.
 * For non-boolean inputs, the rollup pipeline applies a `bool()`
 * coercion upstream — this aggregator just counts the `true`s.
 */
export const countIf: Aggregator<boolean, number, bigint> = {
  inputType: bool(),
  outputType: int64(),
  init: () => 0,
  step: (s, v) => (v === true ? s + 1 : s),
  finalize: (s) => BigInt(s),
};
