import { describe } from '@noemata/table/describe.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import { Table } from '@noemata/table/table.ts';
import { scaffoldColumns } from '../time/time_context.ts';

/**
 * Boundary helpers for compilers that emit `Observable<Table>` /
 * `Observable<Scalar>`. Errors thrown here surface through the
 * expression-graph layer as `ExpressionError`s with the offending
 * source node attached; no caller-supplied context is needed.
 */

/**
 * Assert that `value` is a {@link Table}. Pass-through on match;
 * throws on anything else. Producers of raw Arrow tables (ClickHouse
 * adapter, IPC consumers, tests) must wrap with
 * {@link Table.fromArrow} at their boundary — the expression graph
 * only carries our `Table`.
 */
export function expectTable(value: unknown): Table {
  if (value instanceof Table) {
    return value;
  }
  throw new TypeError(`Expected a Table, got ${describe(value)}`);
}

/**
 * Coerce `value` to a {@link Scalar}:
 *
 * - `Scalar` → passthrough.
 * - Primitive (number / string / boolean / null) → wrapped via
 *   {@link Scalar.fromPrimitive}.
 * - 1-row {@link Table} → the only cell of its first column that is not
 *   query scaffolding ({@link scaffoldColumns}), as a `Scalar` carrying
 *   that column's Arrow type.
 * - Anything else → throws.
 */
export function coerceScalar(value: unknown): Scalar {
  if (value instanceof Scalar) {
    return value;
  }
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return Scalar.fromPrimitive(value);
  }
  if (value instanceof Table) {
    if (value.numRows !== 1) {
      throw new TypeError(
        `Cannot extract a Scalar from a Table with ${value.numRows} rows (expected 1)`,
      );
    }
    const names = value.names;
    const scaffold = scaffoldColumns(value);
    const targetName = names.find((n) => !scaffold.has(n)) ?? names[0];
    if (!targetName) {
      throw new TypeError(`Cannot extract a Scalar from an empty Table`);
    }
    return value.getChild(targetName).at(0);
  }
  throw new TypeError(`Cannot coerce to Scalar: got ${describe(value)}`);
}
