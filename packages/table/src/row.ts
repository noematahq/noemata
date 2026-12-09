import type { Scalar } from '@noemata/table/scalar.ts';
import type { Table } from '@noemata/table/table.ts';
import { EMPTY_META, mergeMeta, type ValueMeta } from '@noemata/table/value_meta.ts';

/**
 * A positional, heterogeneous view onto one row of a {@link Table}.
 *
 * Lazy: cells are read on demand via {@link Row.at}/{@link Row.get}
 * and resolve through {@link Table.getChild}, so each {@link Scalar}
 * inherits its column's metadata. Holding a `Row` pins the source
 * `Table`; consumers iterating large result sets should not retain
 * `Row` instances across batches.
 */
export class Row {
  readonly index: number;
  readonly meta: ValueMeta;
  readonly #table: Table;

  constructor(table: Table, index: number, meta: ValueMeta = EMPTY_META) {
    if (index < 0 || index >= table.numRows) {
      throw new RangeError(`Row index ${index} out of bounds (0..${table.numRows - 1})`);
    }
    this.#table = table;
    this.index = index;
    this.meta = meta;
  }

  /** Backing table this row was projected from. */
  get table(): Table {
    return this.#table;
  }

  get names(): readonly string[] {
    return this.#table.names;
  }

  get length(): number {
    return this.#table.numCols;
  }

  /**
   * Return the cell at the positional `index` as a {@link Scalar}.
   * Carries the column's metadata.
   */
  at(index: number): Scalar {
    return this.#table.getChildAt(index).at(this.index);
  }

  /**
   * Return the cell named `name` as a {@link Scalar}. Carries the
   * column's metadata.
   */
  get(name: string): Scalar {
    return this.#table.getChild(name).at(this.index);
  }

  /**
   * Raw value of the cell named `name`, or `undefined` if the column is
   * absent — the safe, unwrapped counterpart to {@link Row.get}. Mirrors
   * {@link Table.tryGetChild} so callers walking a path don't reach past the
   * `Row` into its backing table.
   */
  tryGet(name: string): unknown {
    const column = this.#table.tryGetChild(name);
    return column ? column.raw(this.index) : undefined;
  }

  toObject(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const name of this.#table.names) {
      out[name] = this.#table.getChild(name).raw(this.index);
    }
    return out;
  }

  withMeta(meta: Partial<ValueMeta>): Row {
    return new Row(this.#table, this.index, mergeMeta(this.meta, meta));
  }
}
