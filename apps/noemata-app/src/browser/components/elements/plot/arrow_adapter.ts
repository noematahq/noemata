export interface ArrowColumnLike {
  readonly type: unknown;
  readonly length: number;
  readonly nullCount: number;
  toArray(): unknown;
  [Symbol.iterator](): Iterator<unknown>;
}

export interface ArrowTableLike {
  readonly schema: { fields: unknown[] };
  readonly numRows: number;
  getChild(name: string): ArrowColumnLike | null;
  toArray(): unknown;
  [Symbol.iterator](): Iterator<unknown>;
}

/**
 * Wrap a Flechette `Column` so it satisfies Observable Plot's expectations
 * for an Arrow vector. Plot calls `toJSON()` when `nullCount > 0`, but
 * Flechette only exposes `toArray()` (which already preserves nulls).
 */
export function adaptArrowColumn(column: ArrowColumnLike): unknown {
  return {
    type: column.type,
    length: column.length,
    nullCount: column.nullCount,
    toArray: () => column.toArray(),
    toJSON: () => column.toArray(),
    [Symbol.iterator]: () => column[Symbol.iterator](),
  };
}

/**
 * Wrap a Flechette `Table` to provide the surface area Plot expects from
 * an Apache Arrow JS table (`schema.fields`, `getChild`, `numRows`).
 */
export function adaptArrowTable(table: ArrowTableLike): unknown {
  return {
    schema: table.schema,
    numRows: table.numRows,
    getChild: (name: string) => {
      const column = table.getChild(name);
      return column ? adaptArrowColumn(column) : column;
    },
    toArray: () => table.toArray(),
    [Symbol.iterator]: () => table[Symbol.iterator](),
  };
}
