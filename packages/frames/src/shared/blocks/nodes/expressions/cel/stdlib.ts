import { utf8 } from '@uwdata/flechette';
import { CodecDecodeError } from '@noemata/table/codec_errors.ts';
import { resolveValueCodec } from '@noemata/table/value_codec.ts';

/**
 * Curated CEL standard-library functions, used by our AST walker.
 * Keep this set small and purposeful — every entry shows up in
 * filter / derive expressions in frames and needs a clear
 * null-handling policy.
 *
 * Null handling within stdlib calls follows Policy A
 * (SQL-style propagation), with `is_null()` as the explicit
 * null-existence escape hatch.
 *
 * Why `is_null` and not `has`: CEL's native `has()` is a macro that
 * cel-js restricts to `obj.field` field-presence checks and rejects
 * on bare identifiers at parse time. `is_null(x)` mirrors SQL's
 * `IS NULL` directly and works on any expression — bare columns
 * included. Use `has(obj.field)` (CEL macro) for nested presence
 * checks; use `is_null(x)` / `!is_null(x)` for column-level null
 * checks.
 *
 * --- Aggregates ---
 *
 * Aggregates (`mean(x)`, …) are *not* stdlib functions — they fold a
 * whole column to a scalar rather than mapping one row's cells. They live
 * in their own registry (`cel/aggregates.ts`), are lifted out of the
 * per-row tree at compile time by `cel/extract_aggregates.ts` (rewritten
 * to synthetic ids), folded once in `cel/evaluate_column.ts`, and bound
 * back into the row context as a broadcast scalar — so this per-cell
 * stdlib stays non-aggregating. See
 * `packages/dev-docs/content/frames/cel-compute-architecture.md` §8.
 *
 * Step 1 ships global `mean`. Partitioned (`mean(x).over(g)`) and
 * ordered/framed window forms (rate, cumulative, lead/lag) are the next
 * increments and build on the same registry.
 */

/** A stdlib function. Receives evaluated argument values. */
export type StdlibFn = (...args: unknown[]) => unknown;

/** Shared `json` codec — single source of truth for JSON (de)serialization. */
const jsonCodec = resolveValueCodec('json');

export const STDLIB: Readonly<Record<string, StdlibFn>> = Object.freeze({
  /**
   * `is_null(x)` — true iff `x` is null/undefined. SQL-aligned
   * (`IS NULL`). Idiomatic null-fill pattern under Policy A:
   * `is_null(col) ? fill : col`.
   */
  is_null: (value: unknown): boolean => value === null || value === undefined,

  /**
   * `dyn(x)` — type-widening passthrough. CEL's strict checker
   * uses this to escape into `dyn` typing (e.g. for ternary
   * branches with mixed types like `int : null`). At evaluation
   * time it's identity.
   */
  dyn: (value: unknown): unknown => value,

  /**
   * `coalesce(a, b)` — SQL-style: return the first non-null value.
   * Idiomatic null-fill under Policy A:
   *
   *   coalesce(col, 0)         // 0 when col is null, col otherwise
   *
   * Permissive over input types — the static signature is
   * `(dyn, dyn): dyn` so CEL doesn't reject mixed types between
   * the column and the fill.
   */
  coalesce: (a: unknown, b: unknown): unknown => {
    if (a !== null && a !== undefined) return a;
    return b ?? null;
  },

  /**
   * `if_else(cond, then, else)` — typeless conditional. Equivalent
   * to a ternary but registered as `(dyn, dyn, dyn): dyn`, so the
   * branches can have different types (e.g. `int` and `null`)
   * without tripping CEL's strict ternary type-checker. Null `cond`
   * is treated as false (Policy A's filter-context rule).
   */
  if_else: (cond: unknown, thenValue: unknown, elseValue: unknown): unknown => {
    return cond ? thenValue : elseValue;
  },

  /**
   * `int(x)` — coerce to a JS bigint (CEL int). Strings parse as
   * decimal; numbers truncate toward zero; bool → 0/1; null → null
   * (Policy A propagation).
   */
  int: (value: unknown): bigint | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number') return BigInt(Math.trunc(value));
    if (typeof value === 'string') return BigInt(value);
    if (typeof value === 'boolean') return value ? 1n : 0n;
    throw new TypeError(`int(): cannot coerce ${typeof value}`);
  },

  /**
   * `double(x)` — coerce to a JS number. bigint → number (precision
   * loss outside ±2⁵³ accepted); string parses as float; bool → 0/1;
   * null → null.
   */
  double: (value: unknown): number | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'string') {
      const n = Number(value);
      if (Number.isNaN(n)) {
        throw new TypeError(`double(): cannot parse "${value}"`);
      }
      return n;
    }
    if (typeof value === 'boolean') return value ? 1 : 0;
    throw new TypeError(`double(): cannot coerce ${typeof value}`);
  },

  /** `string(x)` — JS String() with bigint suffix removed; null → null. */
  string: (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    return String(value);
  },

  /**
   * `bool(x)` — coercion to bool. Numbers: nonzero → true. Strings:
   * exactly `"true"` / `"false"` (case-sensitive, per CEL spec).
   * Anything else: error. Null → null.
   */
  bool: (value: unknown): boolean | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
    if (typeof value === 'bigint') return value !== 0n;
    if (typeof value === 'string') {
      if (value === 'true') return true;
      if (value === 'false') return false;
      throw new TypeError(`bool(): cannot parse "${value}"`);
    }
    throw new TypeError(`bool(): cannot coerce ${typeof value}`);
  },

  /** `size(x)` — length of a string, list, or map; null → null. */
  size: (value: unknown): bigint | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return BigInt([...value].length);
    if (Array.isArray(value)) return BigInt(value.length);
    if (typeof value === 'object') return BigInt(Object.keys(value).length);
    throw new TypeError(`size(): unsupported operand ${typeof value}`);
  },

  /**
   * `json(x)` — parse a JSON string into its decoded value (object,
   * array, or primitive), reusing the shared `json`
   * {@link import('../../../../values/value_codec.ts').ValueCodec} so
   * "what JSON means" stays single-sourced. `null` propagates (Policy
   * A); a non-string operand is a type error; malformed JSON throws a
   * {@link CodecDecodeError} (matching `@expr/json_parse`).
   *
   * A *whole* parsed object/array can't be a column's output today (the
   * builder has no struct type — see `build_inferred_column.ts`); pull a
   * scalar out of it, e.g. `json(body).status`. Repeated `json(x)` in
   * one expression is parsed once per row (see `extract_common.ts`).
   */
  json: (value: unknown): unknown => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') {
      throw new TypeError(`json(): expected a JSON string, got ${typeof value}`);
    }
    try {
      return jsonCodec.decode(value, utf8());
    } catch (cause) {
      // The per-row index isn't threaded into stdlib; the value sample
      // in the message locates the cell (as `@expr/json_parse` does).
      throw new CodecDecodeError({ codec: 'json', index: 0, physical: value, cause });
    }
  },
});
