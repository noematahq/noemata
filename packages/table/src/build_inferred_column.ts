import type { Column as ArrowColumn, DataType } from '@uwdata/flechette';
import {
  bool,
  columnFromArray,
  dateMillisecond,
  field,
  float64,
  int64,
  list,
  struct,
  Type,
  utf8,
} from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { describe } from '@noemata/table/describe.ts';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Raised when the values destined for a single Arrow column don't
 * share a common type. Today the contract is "homogeneous result
 * or error" — variant (Arrow Union) columns are the planned
 * follow-up, at which point this error becomes the signal to emit
 * a variant instead of throwing.
 */
export class HeterogeneousColumnError extends Error {
  readonly index: number;
  readonly kinds: readonly string[];
  constructor(index: number, kinds: readonly string[]) {
    super(
      `Cannot build a homogeneous Arrow column: incompatible value types ` +
        `[${kinds.join(', ')}] at index ${index}. Coerce inputs to a common type.`,
    );
    this.name = 'HeterogeneousColumnError';
    this.index = index;
    this.kinds = kinds;
  }

  static is(err: unknown): err is HeterogeneousColumnError {
    return err instanceof this;
  }
}

/**
 * Build an Arrow column from a uniform-primitive value array.
 * Inspects the values, picks a concrete homogeneous Arrow type, and
 * delegates to `columnFromArray` with that type bound.
 *
 * Normalizes the common `bigint`/`number` mix in-place: safe-range
 * bigints downcast to number, and a mixed array of bigint+number
 * resolves to `float64`-shaped cells.
 *
 * Homogeneous structured values build native nested Arrow columns: all
 * arrays → a `List`, all objects → a `Struct`. Genuinely mixed kinds
 * (e.g. string + number, or object + scalar) — and structures whose
 * element/field types vary, which would require an Arrow `Union` —
 * throw {@link HeterogeneousColumnError} (the variant case, deferred).
 */
export function buildInferredColumn(values: unknown[]): ArrowColumn<unknown> {
  let kind: ValueKind | undefined;
  let seenBigint = false;
  let seenNumber = false;

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    const k = kindOf(v);
    if (!k) {
      throw new HeterogeneousColumnError(i, [describe(v)]);
    }
    if (k === 'bigint') seenBigint = true;
    if (k === 'number') seenNumber = true;
    if (kind === undefined) {
      kind = k;
      continue;
    }
    if (kind === k) continue;
    // Numeric mixing: int + double → double.
    if ((kind === 'bigint' || kind === 'number') && (k === 'bigint' || k === 'number')) {
      kind = 'number';
      continue;
    }
    throw new HeterogeneousColumnError(i, [kind, k]);
  }

  // All-null or empty: defer to Flechette's inferType (a null-typed
  // column, which is correct here).
  if (kind === undefined) return columnFromArray(values);

  // Structured results build native nested Arrow columns.
  if (kind === 'array') return buildListColumn(values);
  if (kind === 'object') return buildStructColumn(values);

  // Bigint downcast: if we saw any plain numbers alongside bigints,
  // normalize bigints to numbers so the final column is uniformly
  // `number`-cell-backed. Pure-bigint columns stay bigint.
  if (seenBigint && seenNumber) {
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (typeof v === 'bigint' && v >= -MAX_SAFE_BIGINT && v <= MAX_SAFE_BIGINT) {
        values[i] = Number(v);
      }
    }
    kind = 'number';
  }

  return columnFromArrayWithBigIntExtraction(values, arrowTypeFor(kind));
}

type ScalarKind = 'bigint' | 'number' | 'string' | 'boolean' | 'date';
type ValueKind = ScalarKind | 'array' | 'object';

function kindOf(v: unknown): ValueKind | undefined {
  if (typeof v === 'bigint') return 'bigint';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'boolean';
  if (v instanceof Date) return 'date';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'object') return 'object';
  return undefined;
}

function arrowTypeFor(kind: ScalarKind): DataType {
  switch (kind) {
    case 'bigint':
      return int64();
    case 'number':
      return float64();
    case 'string':
      return utf8();
    case 'boolean':
      return bool();
    case 'date':
      return dateMillisecond();
  }
}

/**
 * Build a native Arrow `List` column from rows that are all arrays.
 *
 * The element type — and any `bigint`→`number` / nested normalization —
 * comes from {@link buildInferredColumn} over the flattened elements, so
 * element typing follows the same rules as top-level scalars (strings →
 * `Utf8`, mixed int/float → `Float64`) and a list whose elements mix
 * incompatible kinds surfaces the recursion's own
 * {@link HeterogeneousColumnError}. The *normalized* elements are then
 * re-chunked into rows so the List is built from cells that match the
 * inferred element type — the scalar path normalizes its values array in
 * place, but a List's cells are nested, so they must be rebuilt.
 *
 * A variable `list` is used (not the `FixedSizeList` Flechette infers for
 * equal-length rows) so the column type is stable regardless of row
 * length. A numeric element type still materializes cells as typed-array
 * views — that is Arrow's native List representation, not avoidable here.
 */
function buildListColumn(values: unknown[]): ArrowColumn<unknown> {
  const lengths: Array<number | null> = [];
  const elements: unknown[] = [];
  for (const value of values) {
    if (value == null) {
      lengths.push(null);
      continue;
    }
    const row = value as unknown[];
    lengths.push(row.length);
    for (const element of row) {
      elements.push(element);
    }
  }
  const elementColumn = buildInferredColumn(elements);
  // All-empty / all-null element sets have no inferable type; Arrow can't
  // build a `List` of `Null`, so use a harmless placeholder — no element
  // is ever stored, so the choice is invisible.
  const elementType = elementColumn.type.typeId === Type.Null ? utf8() : elementColumn.type;
  const normalized = [...elementColumn.toArray()];
  let offset = 0;
  const rows = lengths.map((length) => {
    if (length === null) {
      return null;
    }
    const row = normalized.slice(offset, offset + length);
    offset += length;
    return row;
  });
  return columnFromArrayWithBigIntExtraction(rows, list(elementType));
}

/**
 * Build a native Arrow `Struct` column from rows that are all plain
 * objects. Each field is inferred and normalized independently via
 * {@link buildInferredColumn} — so an int/float-mixed field promotes to
 * `Float64`, a field that is null or empty in every row gets a placeholder
 * type (rather than the unbuildable Arrow `Null`), and a field whose
 * values genuinely mix incompatible kinds surfaces a
 * {@link HeterogeneousColumnError}. Fields are unioned across rows in
 * first-seen order; a missing key reads as null.
 */
function buildStructColumn(values: unknown[]): ArrowColumn<unknown> {
  const fieldNames: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (value == null) {
      continue;
    }
    for (const name of Object.keys(value as object)) {
      if (!seen.has(name)) {
        seen.add(name);
        fieldNames.push(name);
      }
    }
  }
  const fields: Array<ReturnType<typeof field>> = [];
  const fieldValues: Record<string, unknown[]> = {};
  for (const name of fieldNames) {
    const column = buildInferredColumn(
      values.map((value) =>
        value == null ? null : ((value as Record<string, unknown>)[name] ?? null),
      ),
    );
    const fieldType = column.type.typeId === Type.Null ? utf8() : column.type;
    fields.push(field(name, fieldType));
    fieldValues[name] = [...column.toArray()];
  }
  const rows = values.map((value, index) =>
    value == null
      ? null
      : Object.fromEntries(fieldNames.map((name) => [name, fieldValues[name][index]])),
  );
  return columnFromArrayWithBigIntExtraction(rows, struct(fields));
}
